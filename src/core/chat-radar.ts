import type { AgentSnapshot, ChatSettings, ChatSnapshot, ChatStatus, ShellOutput, ShellSnapshot, TranscriptItem, TurnProgress } from '../shared/types';
import { ChatSettingsReader } from './chat-settings/chat-settings-reader';
import { DeviceReferenceReader } from './devices/device-reader';
import type { DeviceReferences } from './devices/device-references';
import { NO_DEVICE_REFERENCES } from './devices/device-references';
import { PermissionRecordReader } from './chat-settings/permission-reader';
import type { PermissionMode } from '../shared/permission-modes';
import { readApproval } from './approvals/approval-reader';
import { readAsk } from './asks/ask-file';
import { findChatCi } from './ci/chat-ci-finder';
import { AGENT_READ_BYTES, TRANSCRIPT_ITEM_LIMIT } from './config';
import { FileMemo } from './file-memo';
import { readTail } from './file-reader';
import { isConversationLine, parseRecords } from './jsonl';
import { asksPermission, normalizeStatus } from './chat-status';
import { LastReplyTracker } from './last-reply-tracker';
import { ColorTracker } from './color-tracker';
import { RepositoryResolver } from './repository-resolver';
import { listLiveSessions } from './session-registry';
import type { SessionRecord } from './session-registry';
import { readAgentMeta } from './agent-meta';
import type { ShellRecord } from './shells/background-shells';
import { ChatShells } from './shells/chat-shells';
import { SubagentReader, subagentMetaPath, subagentTranscriptPath } from './subagent-reader';
import type { ChatNameResolver, ImageBlob, StoredImage } from './transcript-extractor';
import { readReplyImage } from './reply-image-file';
import { TranscriptLocator } from './transcript-locator';
import { TranscriptReader } from './transcript-reader';
import { QueuedPromptReader, queuedMessages } from './queue/queued-prompt-reader';
import type { QueuedPrompt } from './queue/prompt-queue';
import { extractTurnProgress } from './turn-progress';
import type { WindowLocator } from './window-locator';
import { readTypingRequest } from './typing/typing-file';
import { correctedStatus, needsTitleCheck } from './frozen-status';

export interface LiveShell {
  readonly chatPid: number;
  readonly shell: ShellRecord;
}

const NO_TITLES: ReadonlyMap<number, string> = new Map();

interface LiveTranscript {
  readonly session: SessionRecord;
  readonly transcript: string;
}

export interface LiveQueue {
  readonly chatPid: number;
  readonly transcript: string;
  readonly prompts: readonly QueuedPrompt[];
}

// Facade that turns the files Claude Code writes under ~/.claude into chat snapshots.
export class ChatRadar {
  private readonly locator: TranscriptLocator = new TranscriptLocator();
  private readonly colors: ColorTracker = new ColorTracker();
  private readonly replies: LastReplyTracker = new LastReplyTracker();
  private readonly subagents: SubagentReader = new SubagentReader();
  private readonly shells: ChatShells = new ChatShells();
  private readonly transcriptReader: TranscriptReader = new TranscriptReader();
  private readonly queueReader: QueuedPromptReader = new QueuedPromptReader();
  private readonly repositories: RepositoryResolver = new RepositoryResolver();
  // A chat's window never changes while its process lives, so the lookup is done once per pid.
  private readonly windows: Map<number, Promise<number | null>> = new Map();
  private readonly progress: FileMemo<TurnProgress | null> = new FileMemo();
  private readonly settingsReader: ChatSettingsReader = new ChatSettingsReader();
  private readonly permissionReader: PermissionRecordReader = new PermissionRecordReader();
  private readonly deviceReader: DeviceReferenceReader = new DeviceReferenceReader();

  constructor(private readonly windowLocator: WindowLocator | null = null) {}

  async chats(): Promise<ChatSnapshot[]> {
    const now: number = Date.now();
    const sessions: SessionRecord[] = await listLiveSessions();
    const activeWindow: number | null = (await this.windowLocator?.activeWindowPid()) ?? null;
    const titles: ReadonlyMap<number, string> = await this.titlesToCheck(sessions, now);
    return Promise.all(sessions.map((session: SessionRecord) => this.toChat(session, now, activeWindow, titles)));
  }

  // Read only while some chat's busy has gone stale, so a normal poll costs no extra Hyprland call.
  private async titlesToCheck(sessions: readonly SessionRecord[], now: number): Promise<ReadonlyMap<number, string>> {
    const isStale = (session: SessionRecord): boolean => needsTitleCheck(normalizeStatus(session.status), session.statusUpdatedAt, now);
    if (this.windowLocator === null || !sessions.some(isStale)) return NO_TITLES;
    return this.windowLocator.windowTitles().catch((): ReadonlyMap<number, string> => NO_TITLES);
  }

  private async statusOf(session: SessionRecord, now: number, titles: ReadonlyMap<number, string>): Promise<ChatStatus> {
    const status: ChatStatus = normalizeStatus(session.status);
    if (!needsTitleCheck(status, session.statusUpdatedAt, now)) return status;
    const windowPid: number | null = await this.windowOf(session.pid);
    return correctedStatus(status, session.statusUpdatedAt, now, windowPid === null ? null : (titles.get(windowPid) ?? null));
  }

  // The last `limit` items, ending with the prompts still queued in a live chat; fewer than asked means the chat has
  // nothing older.
  async transcript(sessionId: string, limit: number = TRANSCRIPT_ITEM_LIMIT): Promise<TranscriptItem[]> {
    const transcript: string | null = await this.locator.locate(sessionId);
    if (transcript === null) return [];
    const items: TranscriptItem[] = await this.transcriptReader.read(transcript, liveChatNames, 'chat', limit);
    const live: LiveTranscript | null = await this.liveTranscript(sessionId);
    const queued: TranscriptItem[] = live === null ? [] : queuedMessages(await this.queueReader.read(live.transcript, live.session.startedAt));
    return queued.length === 0 ? items : [...items, ...queued].slice(-limit);
  }

  // An open chat's queue of prompts sent while it worked, with the transcript that logs it.
  async liveQueue(sessionId: string): Promise<LiveQueue | null> {
    const live: LiveTranscript | null = await this.liveTranscript(sessionId);
    if (live === null) return null;
    return { chatPid: live.session.pid, transcript: live.transcript, prompts: await this.queueReader.read(live.transcript, live.session.startedAt) };
  }

  // The end of a background shell's output, read from the file its own transcript names.
  async shellOutput(sessionId: string, taskId: unknown): Promise<ShellOutput | null> {
    const live: LiveTranscript | null = await this.liveTranscript(sessionId);
    return live === null ? null : this.shells.output(live.transcript, live.session.startedAt, sessionId, taskId);
  }

  // A shell of an open chat, with the chat's pid: what interrupting it needs.
  async liveShell(sessionId: string, taskId: unknown): Promise<LiveShell | null> {
    const live: LiveTranscript | null = await this.liveTranscript(sessionId);
    const shell: ShellRecord | null = live === null ? null : await this.shells.find(live.transcript, live.session.startedAt, taskId);
    return live === null || shell === null ? null : { chatPid: live.session.pid, shell };
  }

  markShellInterrupted(taskId: string): void {
    this.shells.markInterrupted(taskId);
  }

  // Claude Code marks an agent stopped in its meta file, which is how a stop sent from Orbit is confirmed.
  async isAgentStopped(sessionId: string, agentId: string): Promise<boolean> {
    const transcript: string | null = await this.locator.locate(sessionId);
    const metaPath: string | null = transcript === null ? null : subagentMetaPath(transcript, agentId);
    return metaPath !== null && (await readAgentMeta(metaPath)).stoppedByUser === true;
  }

  // What one of the chat's agents has done, read from its own transcript next to the chat's.
  async agentTranscript(sessionId: string, agentId: string, limit: number = TRANSCRIPT_ITEM_LIMIT): Promise<TranscriptItem[]> {
    const transcript: string | null = await this.locator.locate(sessionId);
    const agentPath: string | null = transcript === null ? null : subagentTranscriptPath(transcript, agentId);
    return agentPath === null ? [] : this.transcriptReader.read(agentPath, liveChatNames, 'agent', limit);
  }

  // An image from the chat's transcript as a data URL, for the image viewer.
  async image(sessionId: string, key: string): Promise<string | null> {
    const transcript: string | null = await this.locator.locate(sessionId);
    if (transcript === null) return null;
    const stored: StoredImage | null = await this.transcriptReader.image(transcript, key, liveChatNames);
    const blob: ImageBlob | null = stored === null ? null : 'path' in stored ? await readReplyImage(stored.path) : stored;
    return blob === null ? null : `data:${blob.mediaType};base64,${blob.data}`;
  }

  // The /color a chat last had, read from its transcript; also works for a closed chat about to be resumed.
  async colorOf(sessionId: string): Promise<string | null> {
    const transcript: string | null = await this.locator.locate(sessionId);
    return transcript === null ? null : this.colors.colorOf(transcript);
  }

  // Reads the end of the transcript; a turn longer than this window just reports from the window's start.
  async turnProgress(sessionId: string): Promise<TurnProgress | null> {
    const transcript: string | null = await this.locator.locate(sessionId);
    if (transcript === null) return null;
    return this.progress.get(transcript, async (): Promise<TurnProgress | null> =>
      extractTurnProgress(parseRecords((await readTail(transcript, AGENT_READ_BYTES)).text, isConversationLine)),
    );
  }

  // The model and effort the chat runs on; null for each until it has replied or run /model or /effort.
  async settings(sessionId: string): Promise<ChatSettings> {
    const transcript: string | null = await this.locator.locate(sessionId);
    return transcript === null ? { model: null, effort: null } : this.settingsReader.read(transcript);
  }

  // The permission mode the transcript last logged; the terminal's footer is fresher when it can be read.
  async loggedPermissionMode(sessionId: string): Promise<PermissionMode | null> {
    const transcript: string | null = await this.locator.locate(sessionId);
    return transcript === null ? null : this.permissionReader.read(transcript);
  }

  transcriptPath(sessionId: string): Promise<string | null> {
    return this.locator.locate(sessionId);
  }

  // The emulators and Claude in Chrome tab the chat has worked with, for the panel's Emulator and Browser buttons.
  async deviceReferences(sessionId: string): Promise<DeviceReferences> {
    const transcript: string | null = await this.locator.locate(sessionId);
    return transcript === null ? NO_DEVICE_REFERENCES : this.deviceReader.read(transcript);
  }

  private async toChat(session: SessionRecord, now: number, activeWindow: number | null, titles: ReadonlyMap<number, string>): Promise<ChatSnapshot> {
    const transcript: string | null = await this.locator.locate(session.sessionId);
    const color: string | null = transcript === null ? null : await this.colors.colorOf(transcript);
    const agents: AgentSnapshot[] =
      transcript === null ? [] : await this.subagents.read(transcript, session.startedAt, now);
    const shells: ShellSnapshot[] = transcript === null ? [] : await this.shells.list(transcript, session.startedAt, now);
    return {
      sessionId: session.sessionId,
      pid: session.pid,
      name: session.name,
      color,
      repository: await this.repositories.resolve(session.cwd),
      cwd: session.cwd,
      startedAt: session.startedAt,
      status: await this.statusOf(session, now, titles),
      statusSince: session.statusUpdatedAt,
      asksPermission: asksPermission(session.status, session.waitingFor),
      lastReplyAt: transcript === null ? null : await this.replies.lastReplyAt(transcript),
      agents,
      shells,
      isFocused: activeWindow !== null && (await this.windowOf(session.pid)) === activeWindow,
      approval: await readApproval(session),
      ask: await readAsk(session),
      typing: await readTypingRequest(session),
      ...(await findChatCi(session.pid)),
    };
  }

  private async liveTranscript(sessionId: string): Promise<LiveTranscript | null> {
    const session: SessionRecord | undefined = (await listLiveSessions()).find((candidate: SessionRecord) => candidate.sessionId === sessionId);
    const transcript: string | null = session === undefined ? null : await this.locator.locate(sessionId);
    return session === undefined || transcript === null ? null : { session, transcript };
  }

  private windowOf(chatPid: number): Promise<number | null> {
    if (this.windowLocator === null) return Promise.resolve(null);
    const known: Promise<number | null> | undefined = this.windows.get(chatPid);
    if (known !== undefined) return known;
    const lookup: Promise<number | null> = this.windowLocator.windowPidOf(chatPid);
    this.windows.set(chatPid, lookup);
    return lookup;
  }
}

// Lets messages sent to another chat show that chat's current name instead of its socket path.
async function liveChatNames(): Promise<ChatNameResolver> {
  const sessions: SessionRecord[] = await listLiveSessions();
  const names: Map<number, string> = new Map(sessions.map((session: SessionRecord): [number, string] => [session.pid, session.name]));
  return (pid: number): string | null => names.get(pid) ?? null;
}
