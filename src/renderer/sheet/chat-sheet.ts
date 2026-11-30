import { installCopyOnSelect } from './copy-on-select';
import { statusAge } from '../../shared/chat-time';
import type { ChatColor } from '../../shared/chat-colors';
import type { ActionResult, AttachmentUpload, ChatSnapshot, TurnProgress } from '../../shared/types';
import { requireElement } from '../dom';
import { formatDuration } from '../format';
import { CLOSE_ICON, OPEN_OUTSIDE_ICON, PENCIL_ICON, TERMINAL_ICON } from '../icons';
import { Lightbox } from '../lightbox';
import { chatColor, textOnChatColor } from '../palette';
import { renderWorkSpinner } from '../spinner';
import { workStateOf } from '../work-state';
import { chatStatusLabel } from '../status-label';
import { AgentView } from './agent-view';
import { ApprovalBar } from './approval-bar';
import { AskBar } from './ask-bar';
import { TypingBar } from './typing-bar';
import { LocalCiBar } from './local-ci-bar';
import type { AgentTitle } from './agent-view';
import { ColorPicker } from './color-picker';
import type { ComposerDraft } from './draft-store';
import { DraftStore, EMPTY_DRAFT } from './draft-store';
import { Composer } from './composer';
import type { DictationTarget } from './hands-free/dictation-target';
import { PanelResizer } from './panel-resizer';
import type { Direction } from './message-navigator';
import { MessageNavigator } from './message-navigator';
import { ThreadScroller } from './thread-scroller';
import { ThreadZoom } from './thread-zoom';
import { WorkingIndicator } from './working-indicator';
import { DeviceLinks } from './device-links';
import { PullRequestCounter } from './pull-request-counter';
import { ChatSettingsPopover } from './settings/chat-settings-popover';
import { RenameForm } from './rename-form';
import { listenForSpaceToTalk } from './space-to-talk';
import { pausedSendText } from './voice/commands/command-parser';
import { usesSpaceGestures } from './voice/space-gestures';
import type { ChatPatch } from '../pending-edits';
import { TranscriptList } from './transcript-list';
import { DRAWER_PAGE_ITEMS } from './paging/page-sizes';
import type { PageFetch } from './paging/paged-transcript';
import { ThreadFeed } from './paging/thread-feed';
import type { PendingChat } from '../pending-chat';
import { PendingPlaceholder } from './pending-placeholder';
import { pendingAttachmentOf } from './pending-attachments';

const STATUS_CLEAR_MS: number = 5000;

// How the panel shows an edit before the chat confirms it, and takes it back if delivery failed.
export interface OptimisticEdits {
  show(sessionId: string, patch: ChatPatch): void;
  undo(sessionId: string, field: keyof ChatPatch): void;
}
// What the panel may do with a chat's process beyond the chat itself; the popped-out chat window offers neither.
export interface ChatLifecycle {
  // Closes the chat into the board's Suspended section; null where suspending is not offered.
  readonly suspend: ((sessionId: string) => void) | null;
  // Starts reopening the closed chat shown, resolving once its starting placeholder is up; null where there is none.
  readonly reopen: ((sessionId: string) => Promise<void>) | null;
}

const NO_LIFECYCLE: ChatLifecycle = { suspend: null, reopen: null };
const PANEL_OPEN_CLASS: string = 'panel-open';
const CLOSED_CLASS: string = 'is-closed';

// Right-side panel for one chat: its history plus the actions you can take on it.
export class ChatSheet {
  private readonly root: HTMLElement = requireElement('#sheet');
  private readonly name: HTMLElement = requireElement('#sheet-name');
  private readonly meta: HTMLElement = requireElement('#sheet-meta');
  private readonly status: HTMLElement = requireElement('#sheet-status');
  private readonly lightbox: Lightbox = new Lightbox();
  private readonly messages: TranscriptList = new TranscriptList(requireElement('#sheet-messages'), this.lightbox, window.radar);
  private readonly feed: ThreadFeed = new ThreadFeed(requireElement('#sheet-messages'), this.messages, DRAWER_PAGE_ITEMS);
  private readonly rename: RenameForm = new RenameForm((name: string): void => void this.applyRename(name));
  private readonly colors: ColorPicker = new ColorPicker(requireElement('#color-picker'), (color: ChatColor): void => void this.recolor(color));
  private readonly composer: Composer = new Composer(
    (text: string, attachments: readonly AttachmentUpload[]): Promise<boolean> => this.send(text, attachments),
    (problem: string): void => this.showStatus(problem, true),
    this.lightbox,
    {
      text: (sessionId: string): string => this.drafts.get(sessionId).text,
      replace: (sessionId: string, expected: string, next: string): void => this.replaceKeptDraft(sessionId, expected, next),
    },
  );
  private readonly working: WorkingIndicator = new WorkingIndicator(requireElement('#working-indicator'), (): void => void this.interrupt());
  private readonly agentView: AgentView;
  private readonly drafts: DraftStore = new DraftStore();
  private readonly placeholder: PendingPlaceholder;
  // Sends written while the chat was still starting, released once it is live (or dropped if it never is).
  private liveWaiters: ((chat: ChatSnapshot | null) => void)[] = [];
  // Permissions and skills, behind the header's sliders button; model and effort have their summary under the composer.
  private readonly settings: ChatSettingsPopover;
  // The Emulator and Browser pills, for a chat that tests on an emulator or in Chrome.
  private readonly devices: DeviceLinks = new DeviceLinks((text: string, isError: boolean): void => this.showStatus(text, isError));
  // How many of the chat's pull requests are merged and still open, beside the device pills; closed chats keep it.
  private readonly pulls: PullRequestCounter = new PullRequestCounter();
  // Under the header: a request for the go-ahead on main or a release (blue), and local CI running (green).
  private readonly approval: ApprovalBar = new ApprovalBar(requireElement('#approval-bar'), {
    answer: (pid, answer) => window.radar.answerApproval(pid, answer),
    discuss: (): void => this.composer.focus(),
    report: (result: ActionResult, successText: string): void => this.report(result, successText),
  });
  // A question the chat asked through Orbit (a choice, a permission), pinned the same way until answered.
  private readonly ask: AskBar = new AskBar(requireElement('#ask-bar'), {
    answer: (pid, answer) => window.radar.answerAsk(pid, answer),
    discuss: (): void => this.composer.focus(),
    report: (result: ActionResult, successText: string): void => this.report(result, successText),
  });
  // Secrets the chat asked the user to copy to the PC clipboard (a password), pinned until all copied or declined.
  private readonly typing: TypingBar = new TypingBar(requireElement('#typing-bar'), {
    answer: (pid, answer) => window.radar.answerTyping(pid, answer),
    report: (result: ActionResult, successText: string): void => this.report(result, successText),
  });
  private readonly localCi: LocalCiBar = new LocalCiBar(requireElement('#local-ci-bar'));
  private chat: ChatSnapshot | null = null;
  // Why the closed chat shown has no process: "Closed" (a closed pin) or "Suspended".
  private closedLabel: string = '';
  private statusTimer: number | undefined;
  private readonly navigator: MessageNavigator;
  private readonly threadScroller: ThreadScroller = new ThreadScroller(requireElement('#sheet-messages'));

  // onThreadChange: the panel switched between the chat and one of its agents, so its transcript must be fetched.
  // onCloseChat: closes a chat the way the board does, so its card and this panel go at once.
  constructor(
    onClose: () => void,
    private readonly edits: OptimisticEdits,
    onThreadChange: () => void,
    onCloseChat: (sessionId: string) => void,
    private readonly lifecycle: ChatLifecycle = NO_LIFECYCLE,
  ) {
    this.settings = new ChatSettingsPopover(requireElement('#action-settings'), requireElement('#chat-settings'), {
      insertSkill: (name: string): void => this.composer.insertCommand(`/${name} `),
      report: (result: ActionResult, successText: string): void => this.report(result, successText),
      closeChat: onCloseChat,
      suspendChat: lifecycle.suspend,
    }, { button: requireElement('#model-summary'), root: requireElement('#model-popover') });
    this.placeholder = new PendingPlaceholder(this.root, onClose);
    this.agentView = new AgentView(
      this.root,
      (): void => {
        if (this.chat !== null) this.update(this.chat);
        onThreadChange();
      },
      (problem: string): void => this.showStatus(problem, true),
    );
    new PanelResizer(requireElement('#panel-resizer'));
    new ThreadZoom(this.root, requireElement('#sheet-messages'));
    installCopyOnSelect(requireElement('#sheet-messages'));
    // Saved as it is typed, so a draft also survives quitting Orbit without leaving the chat.
    requireElement('#composer-input').addEventListener('input', (): void => this.keepDraft());
    listenForSpaceToTalk(
      (): boolean => usesSpaceGestures() && this.chat !== null && this.agentView.agentId === null && !this.lightbox.isOpen && !this.rename.isOpen,
      (): void => this.composer.startDictation(),
    );
    this.navigator = new MessageNavigator({
      thread: requireElement('#sheet-messages'),
      up: requireElement('#jump-previous'),
      down: requireElement('#jump-next'),
      preview: requireElement('#jump-preview'),
    }, this.feed);
    const close: HTMLElement = requireElement('#sheet-close');
    close.innerHTML = CLOSE_ICON;
    close.addEventListener('click', onClose);
    this.composer.closeOnLeftWhenEmpty(onClose);
    this.composer.browseHistory((): string | null => this.chat?.sessionId ?? null, window.radar);
    // "Go to chat" leaves the radar for the chat's own window, hence the open-outside icon.
    // Its own Orbit window is the main way out of the panel; the terminal is one quiet icon by the name.
    requireElement('#action-window').insertAdjacentHTML('beforeend', OPEN_OUTSIDE_ICON);
    requireElement('#action-window').addEventListener('click', (): void => void this.withChat((chat) => window.radar.openChatWindow(chat.sessionId)));
    requireElement('#action-focus').innerHTML = TERMINAL_ICON;
    requireElement('#action-focus').addEventListener('click', (): void => void this.withChat((chat) => window.radar.focusChat(chat.pid)));
    // The pencil beside the name renames; the color dot before it opens the color picker.
    const pencil: HTMLElement = requireElement('#action-rename');
    pencil.innerHTML = PENCIL_ICON;
    pencil.addEventListener('click', (): void => void this.withChat((chat) => this.rename.open(chat.name)));
    requireElement('#action-color').addEventListener('click', (): void => void this.withChat((chat) => this.colors.toggle(chat.color)));
  }

  get sessionId(): string | null {
    return this.chat?.sessionId ?? null;
  }

  get agentId(): string | null {
    return this.agentView.agentId;
  }

  // Shows one of the open chat's agents instead of the chat; call after open() so its agents are known.
  openAgent(agentId: string): void {
    this.agentView.open(agentId);
  }

  // A chat that is live and shown as itself: not still starting, closed, or showing one of its agents.
  get showsLiveChat(): boolean {
    return this.chat !== null && !this.isShowingClosed && this.agentView.agentId === null;
  }

  get isWorking(): boolean {
    return this.working.isShown;
  }

  // The keyboard's way into the header's own actions, each with the confirmation its button asks for.
  startRename(): void {
    if (this.showsLiveChat) void this.withChat((chat) => this.rename.open(chat.name));
  }

  toggleSettings(): void {
    if (this.showsLiveChat) this.settings.toggle();
  }

  askToClose(): void {
    if (this.showsLiveChat) this.settings.askToClose();
  }

  askToSuspend(): void {
    if (this.showsLiveChat) this.settings.askToSuspend();
  }

  askToInterrupt(): void {
    if (this.showsLiveChat) this.working.askToInterrupt();
  }

  jumpToOwnMessage(direction: Direction): void {
    void this.navigator.jump(direction);
  }

  scrollThread(direction: Direction): void {
    this.threadScroller.step(direction);
  }

  // Escape first backs out of an open sub-action, then out of an agent, then closes the sheet.
  dismissSubAction(): boolean {
    if (this.settings.isOpen) {
      this.settings.hide();
      return true;
    }
    if (!this.rename.isOpen) return this.agentView.close();
    this.rename.close();
    return true;
  }

  // A chat launched a moment ago opens at once on a placeholder; open() later swaps in the live chat in place.
  openPending(chat: PendingChat): void {
    this.root.classList.remove(CLOSED_CLASS);
    this.settleWaiters(null);
    this.keepDraft();
    this.chat = null;
    this.resetForNewChat();
    this.root.classList.add('is-open');
    document.body.classList.add(PANEL_OPEN_CLASS);
    this.placeholder.show(chat);
    this.composer.followDictationTarget(this.dictationTarget());
  }

  recolorPending(launchedAt: number, color: string | null): void {
    this.placeholder.recolor(launchedAt, color);
  }

  failPending(launchedAt: number, message: string): void {
    this.placeholder.fail(launchedAt, message);
    this.settleWaiters(null);
  }

  // A closed pinned or suspended chat: its history, read-only, with Reopen over the composer; sending reopens it.
  openClosed(chat: ChatSnapshot, label: string): void {
    this.closedLabel = label;
    this.open(chat);
    this.root.classList.add(CLOSED_CLASS);
    this.update(chat);
  }

  get isShowingClosed(): boolean {
    return this.root.classList.contains(CLOSED_CLASS);
  }

  open(chat: ChatSnapshot): void {
    this.root.classList.remove(CLOSED_CLASS);
    // What was typed while the chat was starting belongs to it; keep it through the reset below.
    const startingDraft: ComposerDraft | null = this.placeholder.isActive ? this.composer.draft() : null;
    this.placeholder.handOver();
    const isNewChat: boolean = chat.sessionId !== this.chat?.sessionId;
    if (isNewChat) this.keepDraft();
    this.chat = chat;
    if (isNewChat) this.resetForNewChat();
    if (isNewChat) this.composer.restoreDraft(startingDraft ?? this.drafts.get(chat.sessionId));
    this.settleWaiters(chat);
    this.root.classList.add('is-open');
    document.body.classList.add(PANEL_OPEN_CLASS);
    this.update(chat);
  }

  update(chat: ChatSnapshot): void {
    this.chat = chat;
    this.root.style.setProperty('--chat', chatColor(chat.color));
    this.root.style.setProperty('--on-chat', textOnChatColor(chat.color));
    const now: number = Date.now();
    this.settings.follow(chat);
    // A closed chat drives nothing any more, so it gets no device buttons.
    if (this.isShowingClosed) this.devices.clear();
    else this.devices.follow(chat.sessionId);
    this.pulls.follow(chat.sessionId);
    this.approval.show(this.isShowingClosed ? null : chat);
    this.ask.show(this.isShowingClosed ? null : chat);
    this.typing.show(this.isShowingClosed ? null : chat);
    this.localCi.show(this.isShowingClosed ? null : chat, now);
    this.agentView.update(chat, now);
    this.composer.followDictationTarget(this.dictationTarget());
    const agent: AgentTitle | null = this.agentView.title(now);
    this.name.textContent = agent?.name ?? chat.name;
    if (agent !== null) return void this.meta.replaceChildren(document.createTextNode(agent.meta));
    if (this.isShowingClosed) return void this.meta.replaceChildren(document.createTextNode(`${chat.repository.name} · ${this.closedLabel}`));
    const status: string = `${chat.repository.name} · ${chatStatusLabel(chat.status)} for ${formatDuration(statusAge(chat, now))}`;
    const spinner: HTMLElement | null = renderWorkSpinner(workStateOf(chat));
    this.meta.replaceChildren(...(spinner === null ? [] : [spinner]), document.createTextNode(status));
  }

  // Claude Code's "✻ Verb… (time · tokens)" line while the chat works; hidden once it stops.
  showProgress(chat: ChatSnapshot, progress: TurnProgress | null): void {
    if (chat.sessionId !== this.chat?.sessionId) return;
    // The line describes the chat's own turn; an open agent has its status in the header instead.
    if (chat.status === 'busy' && this.agentView.agentId === null) this.working.show(progress, chat.statusSince);
    else this.working.hide();
  }

  // Polls the latest page of the thread shown; an answer for a thread the panel has since left is ignored.
  async loadTranscript(sessionId: string, agentId: string | null, fetch: PageFetch): Promise<void> {
    if (sessionId !== this.chat?.sessionId || agentId !== this.agentView.agentId) return;
    await this.feed.refresh(sessionId, agentId === null ? sessionId : `${sessionId}/${agentId}`, fetch);
    if (sessionId !== this.chat?.sessionId) return;
    this.placeholder.clear();
    void this.messages.syncPicker(this.chat.status === 'waiting');
    this.messages.syncStreaming(this.chat.status === 'busy' && agentId === null);
  }

  // Voice: after "chat N" opens the panel, the words that follow go to this composer.
  focusComposer(): void {
    this.composer.focus();
  }

  close(): void {
    this.settleWaiters(null);
    this.root.classList.remove(CLOSED_CLASS);
    this.keepDraft();
    this.root.classList.remove('is-open');
    this.working.hide();
    this.messages.syncStreaming(false);
    document.body.classList.remove(PANEL_OPEN_CLASS);
    this.chat = null;
    this.agentView.reset();
    this.feed.clear();
    this.rename.close();
    this.colors.hide();
    this.settings.forget();
    this.devices.clear();
    this.pulls.clear();
    this.placeholder.clear();
    this.composer.followDictationTarget(this.dictationTarget());
    // A hidden composer that kept the caret would make every key count as typing, so the board's arrows did nothing.
    if (this.root.contains(document.activeElement) && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  // Hands-free words go to the composer on screen; there is none while the panel is closed or shows an agent
  // or a closed chat.
  private dictationTarget(): DictationTarget | null {
    if (!this.root.classList.contains('is-open') || this.isShowingClosed || this.agentView.agentId !== null) return null;
    if (this.chat !== null) return { kind: 'chat', sessionId: this.chat.sessionId };
    return this.placeholder.isActive ? { kind: 'starting' } : null;
  }

  // The words a chat was left with arrive after it; the chat on screen keeps its own text instead.
  private replaceKeptDraft(sessionId: string, expected: string, next: string): void {
    if (sessionId !== this.chat?.sessionId) this.drafts.replaceText(sessionId, expected, next);
  }

  // Whatever was typed for the chat being left waits for it to be opened again.
  private keepDraft(): void {
    const chat: ChatSnapshot | null = this.chat;
    if (chat === null) return;
    this.drafts.set(chat.sessionId, this.composer.draft());
    this.composer.carryPausedSend((): void => void this.sendKept(chat));
  }

  // The voice said "pode enviar" and the chat was left before the pause ended: the kept draft goes out on time anyway.
  // A chat that is back on screen shows its draft again, so the person is looking at it and decides.
  private async sendKept(chat: ChatSnapshot): Promise<void> {
    if (this.chat?.sessionId === chat.sessionId) return;
    const kept: ComposerDraft = this.drafts.get(chat.sessionId);
    const text: string | null = pausedSendText(kept.text);
    if (text === null || text.trim().length === 0 || kept.files.length > 0) return;
    const result: ActionResult = await window.radar.sendMessage(chat.pid, text, []);
    if (result.ok && this.drafts.get(chat.sessionId).text === kept.text) this.drafts.set(chat.sessionId, EMPTY_DRAFT);
  }

  private resetForNewChat(): void {
    this.agentView.reset();
    this.feed.clear();
    this.rename.close();
    this.colors.hide();
    this.settings.forget();
    this.devices.clear();
    this.pulls.clear();
    this.composer.reset();
    this.status.textContent = '';
  }

  private async applyRename(name: string): Promise<void> {
    const trimmed: string = name.trim();
    if (trimmed.length === 0) return;
    await this.withChat(async (chat) => {
      this.edits.show(chat.sessionId, { name: trimmed });
      const result: ActionResult = await window.radar.renameChat(chat.pid, trimmed);
      if (!result.ok) this.edits.undo(chat.sessionId, 'name');
      this.report(result, `Renamed to "${trimmed}"`);
    });
  }

  private async recolor(color: ChatColor): Promise<void> {
    this.colors.hide();
    await this.withChat(async (chat) => {
      this.edits.show(chat.sessionId, { color });
      const result: ActionResult = await window.radar.recolorChat(chat.pid, color);
      if (!result.ok) this.edits.undo(chat.sessionId, 'color');
      this.report(result, `Color set to ${color}`);
    });
  }

  private async interrupt(): Promise<void> {
    const result: ActionResult | null = await this.withChat((chat) => window.radar.interruptChat(chat.pid));
    if (result?.ok === false) this.reportFailure(result);
  }

  private async send(text: string, attachments: readonly AttachmentUpload[]): Promise<boolean> {
    // The placeholder must be up before waiting: opening it drops any waiter already registered.
    if (this.isShowingClosed) await this.startReopen();
    if (this.chat === null && this.placeholder.isActive) this.placeholder.showQueued(text.trim());
    const chat: ChatSnapshot | null = await this.whenLive();
    if (chat === null) return false;
    const pendingId: string = this.messages.addPending(text.trim(), attachments.map(pendingAttachmentOf));
    const result: ActionResult | null = await window.radar.sendMessage(chat.pid, text, attachments);
    if (result?.ok === true) this.messages.markPendingDelivered(pendingId);
    else this.messages.removePending(pendingId);
    // Success needs no status line: the message itself shows up in the thread.
    if (result?.ok === false) this.reportFailure(result);
    return result?.ok ?? false;
  }

  // A closed chat that did not start reopening has no process to deliver to, so the message stays in the composer.
  private async startReopen(): Promise<void> {
    const sessionId: string | null = this.sessionId;
    if (sessionId !== null && this.lifecycle.reopen !== null) await this.lifecycle.reopen(sessionId);
  }

  private whenLive(): Promise<ChatSnapshot | null> {
    if (this.chat !== null) return Promise.resolve(this.isShowingClosed ? null : this.chat);
    if (!this.placeholder.isActive) return Promise.resolve(null);
    return new Promise((resolve: (chat: ChatSnapshot | null) => void): void => void this.liveWaiters.push(resolve));
  }

  private settleWaiters(chat: ChatSnapshot | null): void {
    const waiters: ((chat: ChatSnapshot | null) => void)[] = this.liveWaiters;
    this.liveWaiters = [];
    waiters.forEach((resolve: (chat: ChatSnapshot | null) => void): void => resolve(chat));
  }

  private report(result: ActionResult, successText: string): void {
    if (!result.ok) return this.reportFailure(result);
    this.showStatus(`${successText}${result.method === 'typed' ? ' (typed into the window)' : ''}`, false);
  }

  private reportFailure(result: ActionResult): void {
    this.showStatus(`Failed: ${result.error ?? 'unknown error'}`, true);
  }

  private showStatus(text: string, isError: boolean): void {
    this.status.textContent = text;
    this.status.classList.toggle('is-error', isError);
    window.clearTimeout(this.statusTimer);
    this.statusTimer = window.setTimeout((): void => {
      this.status.textContent = '';
    }, STATUS_CLEAR_MS);
  }

  private async withChat<T>(action: (chat: ChatSnapshot) => T | Promise<T>): Promise<T | null> {
    return this.chat === null ? null : action(this.chat);
  }
}
