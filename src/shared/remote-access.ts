import type { InvokeChannel } from './ipc-routing';

// How far Orbit Web may reach. 'read' changes nothing. 'chat' acts on one open chat, named by its pid as the first
// argument, which the server checks against the open chats. 'action' acts on something the route itself validates
// (a saved shortcut, a past chat, a question on screen, an agent). 'desktop' is never reachable from the web.
export type RemoteAccess = 'read' | 'chat' | 'action' | 'desktop';

// A Record over every routed channel: a channel added without deciding its remote access fails the type check.
export const REMOTE_ACCESS = {
  GetChats: 'read',
  GetTranscript: 'read',
  GetAgentTranscript: 'read',
  GetImage: 'read',
  // Only viewable files directly inside Orbit's own attachments folder; never a path anywhere else.
  GetAttachment: 'read',
  // Opens the desktop's file manager.
  RevealFile: 'desktop',
  // Desktop notifications; the clicked one opens the chat in the desktop window.
  NotifyNeedsYou: 'desktop',
  GetTurnProgress: 'read',
  GetStreamingReply: 'read',
  GetPromptHistory: 'read',
  GetChatColor: 'read',
  GetUsage: 'read',
  ListLaunchers: 'read',
  // Only saved shortcuts: the route takes a name and re-reads the command from the launcher list.
  OpenLauncher: 'action',
  // Writes a command into the launcher file, so it stays where the user can see the form.
  AddShortcut: 'desktop',
  // A system dialog on the desktop's screen.
  ChooseFolder: 'desktop',
  ListPastChats: 'read',
  GetTimelineHistory: 'read',
  ResumeChat: 'action',
  // Opens a window on the desktop's screen for a browser sign-in.
  OpenSignIn: 'desktop',
  // Brings the chat's terminal up on the desktop's screen, for when the user gets back to it.
  FocusChat: 'chat',
  RenameChat: 'chat',
  RecolorChat: 'chat',
  SendMessage: 'chat',
  // Ends a Claude Code process: Close and Suspend from the phone, limited to chats that are open.
  CloseChat: 'chat',
  // Closes the chat and resumes the same session in a new window, limited to chats that are open.
  RestartChat: 'chat',
  // Types the answer to a chat's request for approval into that chat, as Send would.
  AnswerApproval: 'chat',
  // Types the picked option of a chat's question into that chat, as Send would.
  AnswerAsk: 'chat',
  // The user's text for a chat's request_typing, typed on the PC into a focused browser field only.
  AnswerTyping: 'chat',
  InterruptChat: 'chat',
  PauseChats: 'chat',
  ContinueChats: 'chat',
  // Opens an Orbit window on the desktop's screen; the route takes only a real session id.
  OpenChatWindow: 'action',
  GetQuestionPicker: 'read',
  AnswerQuestion: 'action',
  SubmitAnswers: 'action',
  AnswerQuestionSet: 'action',
  DeclineQuestion: 'action',
  AnswerPermission: 'action',
  AlwaysAllowPermission: 'action',
  // Move the queue of a chat the route finds open by its session id into its input and back, for editing.
  PullQueue: 'action',
  ReleaseQueue: 'action',
  SendQueueNow: 'action',
  StopAgent: 'action',
  GetShellOutput: 'read',
  // The route finds the command's processes itself, from the session and task ids, under that chat only.
  InterruptShell: 'action',
  GetChatSettings: 'read',
  ListSkills: 'read',
  ListMcpServers: 'read',
  OpenChatMcp: 'chat',
  SetChatModel: 'chat',
  SetChatEffort: 'chat',
  AnswerSettingSwitch: 'chat',
  GetChatPermissions: 'read',
  SetPermissionMode: 'action',
  // The chat's emulator and Chrome tab, with the tunnel addresses Orbit Web copies for them; changes nothing.
  GetChatDevices: 'read',
  // The pull requests the chat opened or merged, as GitHub sees them; changes nothing.
  GetChatPullRequests: 'read',
  // Focusing moves windows on the desktop's screen; on the web the same buttons copy the address instead.
  FocusChatEmulator: 'desktop',
  ListOpenEmulators: 'desktop',
  // Ends processes on the desktop; too destructive for a lost phone.
  CloseAllEmulators: 'desktop',
  FocusChatBrowser: 'desktop',
  // Never a call: Orbit Web dictates over its own WebSocket (/api/dictation), one voice engine per browser.
  DictationStart: 'desktop',
  DictationFinish: 'desktop',
  // CPU and memory of the open chats' own process trees; the server picks the processes, never the caller.
  GetChatResources: 'read',
  // The Computer page: load, temperatures, disks, batteries, volume, brightness, notifications and media.
  GetComputerStatus: 'read',
  // Power (shutdown, reboot, suspend, lock), screens off/on, volume, brightness, notifications, media and the status
  // menu's shortcuts: the route accepts only those, checks every value, and never runs text through a shell.
  RunComputerAction: 'action',
  // A planned shutdown: at a time, once no chat is working, or whichever comes first; Cancel stops it until power-off.
  GetShutdownPlan: 'read',
  SetShutdownPlan: 'action',
  CancelShutdownPlan: 'action',
  // Pauses the working chats, waits a minute at most for them to stop, then shuts down.
  ShutDownSafely: 'action',
  // The night auto-shutdown's hours, and tonight's start moved later (to the morning end, for not tonight).
  GetNightShutdown: 'read',
  SetNightShutdownStart: 'action',
  // Where a chat's request_typing would land: the focused window, accepted only when it is a browser.
  GetBoardState: 'read',
  // Only the shared board keys, and only text: the store refuses anything else.
  SetBoardState: 'action',
} as const satisfies Record<InvokeChannel, RemoteAccess>;

type AccessTable = typeof REMOTE_ACCESS;

// The channels Orbit Web can call; a route table for the server must answer each of them.
export type RemoteChannel = { [K in InvokeChannel]: AccessTable[K] extends 'desktop' ? never : K }[InvokeChannel];

export function remoteAccessOf(channel: string): RemoteAccess | null {
  return Object.hasOwn(REMOTE_ACCESS, channel) ? REMOTE_ACCESS[channel as InvokeChannel] : null;
}

export function isRemoteChannel(channel: string): channel is RemoteChannel {
  const access: RemoteAccess | null = remoteAccessOf(channel);
  return access !== null && access !== 'desktop';
}
