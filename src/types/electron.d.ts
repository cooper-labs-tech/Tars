/**
 * A message in an agent's inbox (agent.inbox; electron/services/agent-inbox.ts InboxEntry). `header` is the line Tars
 * typed before it, its sender as Tars verified it; `reads`, each time the agent read it with inbox_read, and in which
 * of its sessions.
 */
export interface AgentInboxEntry {
  id: string;
  to: string;
  sender: { kind: 'agent' | 'tars' | 'channel' | 'user' | 'owner-relay'; id?: string; name?: string; channel?: string; via?: string };
  header: string;
  text: string;
  cut?: boolean;
  taskRef?: string;
  note?: boolean;
  createdAt: string;
  state: 'waiting' | 'held' | 'typed' | 'dropped' | 'withdrawn' | 'refused';
  heldAt?: string;
  heldBy?: 'dialog' | 'field';
  typedAt?: string;
  typedIntoSession?: string;
  endedAt?: string;
  reads: Array<{ at: string; session: string }>;
}

/**
 * A lesson an agent drew from a correction (lessons.list; electron/services/lessons.ts Lesson without its hash).
 * `trusted`: it verifies against Tars's key; one that does not is never given to an agent.
 */
export interface LessonEntry {
  id: string;
  text: string;
  scope: 'project' | 'global';
  projectPath: string;
  source: 'reviewer' | 'owner';
  state: 'active' | 'withdrawn';
  learnedBy: { agentId: string; agentName: string; role: 'orchestrator' | 'worker' };
  correctedBy: { kind: 'owner' | 'agent'; agentId?: string; agentName?: string; via: string };
  correction: { ref: string; quote: string; deliveredAt: string; about?: string };
  createdAt: string;
  seenAgain: Array<{ at: string; ref: string; by: string }>;
  promotedAt?: string;
  withdrawnAt?: string;
  /** False: written or edited without Tars's key; never given. */
  trusted: boolean;
  /**
   * False: it breaks the content rules today, a name put on the private list since it was accepted (shown masked, as
   * its text, quote and what the correction was about always are, with today's names); never given.
   */
  allowed: boolean;
}

/**
 * What went to the owner's phone through Hermes: the text as sent, whether a text was left out of it (a token or a
 * private name never leaves the machine), and the relay's answer (`sending` until it comes).
 */
export interface LessonPhone {
  text: string;
  leftOut: boolean;
  state: 'sending' | 'sent' | 'queued' | 'refused' | 'failed';
  reason?: string;
  at: string;
}

/**
 * A lesson Tars refused to keep, for the owner: `text` is the attempt and `detail` the reason, every token and private
 * name masked. `notifiedAt`: when the owner was told of it at once; `phone`: what the phone was sent then (absent: nothing).
 */
export interface LessonRefusal {
  /** Absent on a refusal kept before refusals had one. */
  id?: string;
  at: string;
  agentId: string;
  agentName: string;
  projectPath: string;
  code: string;
  detail: string;
  text: string;
  notifiedAt?: string;
  phone?: LessonPhone;
}

/**
 * Why the lessons file was not loaded (`~/.tars-private/lessons.json`): `unreadable`, Tars may not read it (`error`, the
 * system's code); `unparsable`, it is not the store Tars writes, and `setAside` names its byte for byte copy beside it.
 */
export interface LessonsLoadFailure {
  reason: 'unreadable' | 'unparsable';
  setAside?: string;
  error?: string;
}

/** The notice of a refusal that looks like steering (lessons.onNotice): once per agent per day; `id` is the refusal's. */
export interface LessonNotice {
  id: string;
  agentId: string;
  agentName: string;
  projectPath: string;
  code: string;
  rule?: string;
  /** The reason and the attempt, every token and private name masked: the refusal's own `detail` and `text`. */
  detail: string;
  attempt: string;
  /** The notice in one sentence, the attempt cut at 120 characters: the phone's own when nothing was left out of it. */
  text: string;
  at: string;
  /** With the relay on: what the phone is sent, `sending` until the relay answers (lessons.onChanged). */
  phone?: LessonPhone;
}

/** A lesson in a weekly summary, every text masked as in the window. */
export interface LessonSummaryLesson {
  id: string;
  text: string;
  scope: 'project' | 'global';
  source: 'reviewer' | 'owner';
  state: 'active' | 'withdrawn';
  learnedBy: { agentId: string; agentName: string; role: 'orchestrator' | 'worker' };
  correctedBy: { kind: 'owner' | 'agent'; agentId?: string; agentName?: string; via: string };
  about?: string;
  quote: string;
  createdAt: string;
  promotedAt?: string;
  /** Learned in this project, or promoted from another into every project in the period. */
  origin: 'this project' | 'another project';
}

/** A project's weekly summary (lessons.thread, lessons.onSummary), for its inbox chat's thread. */
export interface LessonSummary {
  id: string;
  projectPath: string;
  /** The period: from where the last summary ended to the due moment. */
  from: string;
  to: string;
  sentAt: string;
  /** The owner-sourced first. */
  learned: LessonSummaryLesson[];
  drawnAgain: Array<{ id: string; text: string; scope: 'project' | 'global'; times: number }>;
  /** One agent's repeated refusals first. */
  refusals: Array<{ id?: string; at: string; agentId: string; agentName: string; code: string; detail: string; text: string }>;
  limits: { refusedForLimit: number; atCap: Array<'reviewer' | 'owner'>; droppedForSize: number };
  /** Entries of this project, or global, that fail Tars's check: given to no agent. */
  untrusted: number;
  /** On macOS a keychain item bound to the app; elsewhere any program of the account can read the key. */
  tripwire: 'keychain' | 'careless edits only';
  totals: { project: number; global: number };
  /** The digest the phone was sent, with the relay on. */
  phone?: LessonPhone;
}

/** What "Send a diagnostic" answers: how many samples left and their first and last time (ISO), or why nothing did. */
/** The last error report's answer (errorReports:last). */
export interface ErrorReportsLast {
  /** When Sentry answered, ISO. */
  at: string;
  kind: 'error' | 'handled' | 'agent-tool' | 'abrupt-end' | 'diagnostic';
  /** Sentry's HTTP status; 0 when none came. */
  status: number;
}

export type DiagnosticAnswer =
  | { sent: true; samples: number; from: string; to: string }
  | { sent: false; reason: string };

export interface RepoSummary {
  branch: string;
  status: { status: string; file: string }[];
  commits: { hash: string; subject: string; author: string; when: string }[];
  additions: number;
  deletions: number;
}

export interface LogLine {
  agentId: string;
  agentName: string;
  projectPath: string;
  branch?: string;
  status: string;
  line: string;
  position: number;
}

/** One task, as usage.tasks reports it (electron/services/task-ledger.ts and task-cost.ts). */
export interface TaskEntry {
  id: string;
  agentId: string;
  projectPath: string | null;
  worktreePath: string | null;
  /** The agent's provider, model and Claude account when the task started. */
  provider: string | null;
  model: string | null;
  accountId: string | null;
  /** Who handed it over: typed in its window ('terminal'), another agent, Tars, a chat, or a run over ACP. */
  source: 'terminal' | 'agent' | 'tars' | 'telegram' | 'slack' | 'discord' | 'hermes' | 'acp';
  requesterAgentId: string | null;
  /** The task of the requester it was handed for; null when it was handed for none. */
  parentTaskId: string | null;
  /** What it was handed, or the prompt typed: one line, at most 200 characters. */
  text: string;
  /** Epoch ms. */
  startedAt: number;
  /** Null while it runs. */
  endedAt: number | null;
  lastAt: number;
  /** 'stopped' also covers a task cut short by a quit of Tars. */
  outcome: 'running' | 'completed' | 'error' | 'stopped';
  turns: number;
  sessionIds: string[];
  acp?: { inputTokens: number; outputTokens: number; cachedReadTokens: number; cachedWriteTokens: number; costUSD: number | null };
  /** Null: not counted (no transcript and no turn's usage: a CLI that writes none). Never shown as 0. */
  costUSD: number | null;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
  /** Cost per model the replies came from. */
  byModel: Record<string, number>;
  /** What priced it: its transcripts; its turns' usage, as the state mod reported each, when its transcript is
   *  gone (cache writes at the 5-minute rate, no web searches: Claude Code does not report them per turn); the ACP
   *  run's report; null when nothing did (costUSD null). `mixed`: a session each, one's transcript gone and priced
   *  from its turns, the other's from its transcript. */
  from?: 'transcript' | 'turns' | 'mixed' | 'acp' | null;
  /** A session of it left neither a transcript nor its turns' usage: the figure is lower than it was, and its total
   *  says partial too (totalPartial). */
  partial?: boolean;
  /** Its own cost and that of every task handed on from it, down the line. */
  totalCostUSD: number;
  /** The total leaves out a task not counted, or one counted only in part (partial). */
  totalPartial: boolean;
  /** Null while it runs. */
  durationMs: number | null;
}

export interface TaskAverage {
  tasks: number;
  /** Of those, the ones whose cost is known. */
  counted: number;
  /** Mean over the counted ones; null when none is. */
  costUSD: number | null;
  /** Mean over the ended ones; null when none has. */
  durationMs: number | null;
}

export interface TaskReport {
  /** Newest first. */
  tasks: TaskEntry[];
  /** byModel: the model that did most of a task's work, or the one it was launched on when nothing was counted. */
  averages: { byAgent: Record<string, TaskAverage>; byModel: Record<string, TaskAverage> };
  /** Tasks in the report whose cost is not known. */
  notCounted: number;
  /** The agents' names as they are now; a deleted agent has none. */
  agentNames: Record<string, string>;
}

export interface FleetEntry {
  agentId: string;
  agentName: string;
  projectPath: string;
  branch?: string;
  provider?: string;
  status: string;
  lastActivity?: string;
  lines: number;
}

export interface ChangedFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
  additions: number;
  deletions: number;
}

export interface ReviewDiff {
  repo: string;
  branch: string;
  baseBranch: string | null;
  ahead: number;
  behind: number;
  files: ChangedFile[];
  totalAdditions: number;
  totalDeletions: number;
  patch: string;
  truncated: boolean;
}

export interface MemorySourceStatus {
  id: string;
  label: string;
  configured: boolean;
  reachable: boolean;
  detail: string;
  tools?: string[];
}

export interface MemoryHit {
  source: string;
  title: string;
  content: string;
  ref?: string;
}

export interface ModelCost {
  /** USD per million tokens */
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
}

export interface CatalogModel {
  id: string;
  name: string;
  contextWindow?: number;
  maxOutput?: number;
  reasoning?: boolean;
  effortValues?: string[];
  cost?: ModelCost;
  releaseDate?: string;
  /** True for an undated id that tracks the newest build of its family. */
  alias?: boolean;
}

export type DisplayStatus = 'working' | 'waiting' | 'done' | 'ready' | 'stopped' | 'error' | 'asleep' | 'waking';

export interface AgentTickItem {
  id: string;
  name: string;
  character: string;
  status: 'idle' | 'running' | 'completed' | 'error' | 'waiting' | 'stopped' | 'asleep';
  displayStatus: DisplayStatus;
  /** Since when it is asleep (ISO). See AgentStatus.asleepSince. */
  asleepSince?: string;
  /** Who woke it and how, while its CLI comes back. See AgentStatus.waking. */
  waking?: AgentWaking;
  statusLine: string;
  currentTask: string;
  projectName: string;
  lastActivity: string;
  /** When the current status began (ISO). See AgentStatus.statusSince. */
  statusSince?: string;
  /** Why the sleep pass last left it awake. See AgentStatus.sleepHeld. */
  sleepHeld?: AgentStatus['sleepHeld'];
  /** What a waiting agent waits on. See AgentStatus.waitingOn. */
  waitingOn?: AgentWaitingOn;
  /** A permission question Tars holds for the window. See AgentStatus.permissionAsk. */
  permissionAsk?: AgentStatus['permissionAsk'];
  /** What the CLI last said of itself over OSC 7501 (2.0.5). See AgentStatus.programStatus. */
  programStatus?: AgentStatus['programStatus'];
  /** The line the agent last wrote about itself, with when (2.0.5). See AgentStatus.checkpoint. */
  checkpoint?: AgentStatus['checkpoint'];
  /** A launch is on its way. See AgentStatus.launching. Always set on agents:tick. */
  launching?: boolean;
  provider: string;
  /** A CLI runs in the agent's terminal, whatever its status says: a turn that
   *  failed leaves claude alive, and done or idle agents keep their session.
   *  Always set on agents:tick; optional for items the renderer builds itself. */
  cliRunning?: boolean;
  /** The CLI repaints inline on an alternate screen it never left: it asked for
   *  the wheel in fullscreen and no longer reads the reports. Always set on
   *  agents:tick; optional for items the renderer builds itself. */
  leftFullscreen?: boolean;
}

/**
 * A message that is waiting for an agent's input field to be free.
 *
 * Mirror of `AgentMessageWaiting` in electron/types/index.ts. Never mixing a
 * note into somebody's half-written prompt means sometimes making the note
 * wait, and a wait nobody can see is worse than either: only the person at
 * that keyboard can end it, by sending their draft or clearing it.
 */
export interface AgentMessageWaiting {
  /** The agent whose terminal is holding them. */
  agentId: string;
  /** How many messages are waiting. 0 means the wait is over. */
  waiting: number;
  /** Who they are from, each named once, oldest first. */
  from: string[];
}

/**
 * What a restart that applies a changed launch setting waits on
 * (electron/core/agent-restart.ts):
 * - `turn`: the turn in progress ends.
 * - `permission`: its permission question is answered and the turn ends.
 * - `note`: a note or room message owed to the agent has been typed in.
 * - `background`: work the session left running (a Bash command, a Monitor,
 *   an asynchronous Agent) has reported back.
 * - `launch`: its CLI, restarted a moment ago, is still starting.
 * - `draft`: its field is emptied: something is typed in it and not sent.
 * - `typing`: nobody has typed in its field for five seconds.
 * - `queued`: the messages waiting for its field have gone in.
 * - `writing`: the message Tars just typed into it has started.
 */
export type AgentRestartWait =
  | 'turn' | 'permission' | 'note' | 'background' | 'launch'
  | 'draft' | 'typing' | 'queued' | 'writing';

export interface AgentPendingRestart {
  agentId: string;
  /** The settings it applies: `model`, `effort`, `permissionMode`, `orchestrator`, `secondaryProjectPath`, `obsidianVaultPaths`, `localModel`. */
  settings: string[];
  waitingFor: AgentRestartWait;
}

export interface AgentEvent {
  type: string;
  agentId: string;
  ptyId?: string;
  data: string;
  timestamp: string;
  exitCode?: number;
}

interface HeavySlotTicket {
  id: string;
  state: 'granted' | 'waiting';
  /** 1 for the next to be granted. */
  position?: number;
  /** Why it waits: who holds the slot, or the floor and the figure (free disk, free memory). */
  why?: string;
  priority: 'gate' | 'normal' | 'background';
  /** Asked for gate without being an orchestrator: given normal. */
  clamped?: true;
  /** What the run is: the command `tars-slot run` runs, or the label its asker gave. */
  label: string;
  agentId: string;
  agentName: string;
  project: string;
  /** The process that holds the lease. */
  pid: number;
  askedAt: string;
  grantedAt?: string;
  /** Granted inside this holder's lease (a git hook inside its run). */
  nestedIn?: string;
  /** Taken with heavy_slot_take, held by the agent's CLI: given back when its turn ends. */
  untilTurnEnds?: true;
  alerts: string[];
}
interface HeavySlotStatus {
  /** The setting: how many runs at once. */
  slots: number;
  /** Under these a grant waits: free disk in GB, free memory in %. */
  floors: { diskGb: number; memFreePct: number };
  /** The machine's last reading (null before the first); a figure the system cannot give is null. */
  machine: {
    at: string; diskFreeGb: number | null; memFreePct: number | null; memFreeMb: number | null;
    /** The machine's memory, and the free memory memFreePct speaks of (its share of it): "6.2 GB, 26 % of 24 GB". memFreeMb
     *  is another figure (free and speculative pages on macOS). */
    memTotalMb: number | null; memFreeShareMb: number | null;
    swapUsedMb: number | null; swapGrowthMbPerMin: number | null; load1: number | null;
    /** MB swapped out per 10 s since the last reading (2.0.6): past 16 a further run waits; null where unknown (Windows). */
    swapOutMbPer10s?: number | null;
  } | null;
  /** With each holder's tree: its process and everything under it (none on Windows). */
  holders: Array<HeavySlotTicket & { tree?: { processes: number; memoryMb: number; cpuPct: number } }>;
  /** In the order they will be granted. */
  waiting: HeavySlotTicket[];
  /** Since midnight, oldest first, each with whom it was sent to. */
  alerts: Array<{ at: string; ticket: string; agentName: string; project: string; label: string; text: string; sentTo: string[] }>;
}
type VaultSubfolder = 'reports' | 'tools';
type VaultFailure = { error: string; code: string };
interface VaultProjectFolder {
  key: string;
  /** The project's folder name when Tars knows the project, else the key without its hash. */
  name: string;
  projectPath: string | null;
  reports: number | VaultFailure;
  tools: number | VaultFailure;
  notesMoved?: string;
}
interface VaultProjectFileEntry { name: string; size: number; mtimeMs: number; kind: 'markdown' | 'text' | 'code' | 'other'; runnable: boolean }
/** A folder's place in a project's folder: its folder names, [] for the project's folder; or `sub`, the form of 2.0.4. */
type VaultPlace = { sub: VaultSubfolder } | { place: string[] };
/** A folder: its count of entries (not a walk), or the code that kept it from being read; a heavy one is only named, never opened. */
interface VaultPlaceFolder { name: string; type: 'folder'; entries?: number; heavy?: true; error?: string }
/** A file; `hardlink` when it has a second name elsewhere: never read. */
interface VaultPlaceFile extends VaultProjectFileEntry { type: 'file'; hardlink?: true }
/** A symbolic link: where it points as written, never followed nor read. */
interface VaultPlaceLink { name: string; type: 'link'; target: string | null; mtimeMs: number }
/** One level: folders by name, then files and links newest first; `more` is how many come after this page. */
interface VaultPlaceList { entries: Array<VaultPlaceFolder | VaultPlaceFile | VaultPlaceLink>; total: number; offset: number; more?: number }
interface VaultProjectFileRead {
  name: string;
  /** Where it is, as the system writes it. */
  path: string;
  kind: 'markdown' | 'text' | 'code' | 'other';
  size: number;
  mtimeMs: number;
  runnable: boolean;
  text?: string;
  truncated: boolean;
  editable: boolean;
}
type ReviewProjectState = 'gone' | 'unreachable' | 'no-git' | 'repository' | 'repositories';
interface ReviewRepositoryState {
  path: string;
  branch: string;
  changed: Array<{ file: string; status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict'; additions: number | null; deletions: number | null }>;
  base: string | null;
  ahead: number | null;
  agents: Array<{ id: string; name: string }>;
  error?: string;
}
interface ReviewProjectSnapshot { state: ReviewProjectState; skipped: Array<{ path: string; why: string }>; repositories: ReviewRepositoryState[] }
type ReviewRepositoriesEvent = { scanId: string; projectPath: string } & (
  | { kind: 'progress'; foldersRead: number; repos: number }
  | { kind: 'found'; repo: string }
  | { kind: 'repository'; repository: ReviewRepositoryState }
  | { kind: 'done'; state?: ReviewProjectState; skipped?: Array<{ path: string; why: string }>; foldersRead?: number; repos?: number; error?: string }
);
type ReviewSearchEvent = { searchId: string } & (
  | { kind: 'batch'; groups: Array<{ project: string; repo: string; branch: string; nameMatch: boolean; files: string[] }> }
  | { kind: 'done'; total?: number; cancelled?: boolean; error?: string }
);

export interface VaultDocumentElectron {
  id: string;
  title: string;
  content: string;
  folder_id: string | null;
  author: string;
  agent_id: string | null;
  tags: string; // JSON array string
  created_at: string;
  updated_at: string;
  snippet?: string; // From FTS search results
}

export interface VaultFolderElectron {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface VaultAttachmentElectron {
  id: string;
  document_id: string;
  filename: string;
  filepath: string;
  mimetype: string;
  size: number;
  created_at: string;
}

export interface MemoryFile {
  name: string;
  path: string;
  content: string;
  size: number;
  lastModified: string;
  isEntrypoint: boolean;
}

export interface ProjectMemory {
  id: string;
  projectName: string;
  projectPath: string;
  memoryDir: string;
  files: MemoryFile[];
  totalSize: number;
  lastModified: string;
  hasMemory: boolean;
  provider: string;    // 'claude' | 'codex' | 'gemini'
  /** The memory folder an older Tars made under a name Claude never reads; its files were copied into `memoryDir` once, and kept. */
  olderCopy?: string;
  /**
   * What Claude Code loads of this row's MEMORY.md (measured on 2.1.312: its first 200 lines, then 25,000 characters,
   * the 24.4 KB it names), on a Claude row whose folder holds one. `near` past 22 KB or 180 lines, `cut` past either
   * limit (`cut` says which, how many lines from which, how much), `unread` when the file could not be read (`size`
   * null). `notice` is the text to show as it is, null well under the limits.
   */
  guard?: {
    state: 'ok' | 'near' | 'cut' | 'unread';
    size: number | null;
    lines: number | null;
    limit: { size: number; lines: number };
    cut: { by: 'size' | 'lines' | 'both'; lines: number; fromLine: number; size: number } | null;
    notice: string | null;
  };
}

export interface ObsidianFile {
  name: string;
  path: string;
  relativePath: string;
  content: string;
  size: number;
  lastModified: string;
  frontmatter?: Record<string, unknown>;
}

export interface ObsidianFolder {
  name: string;
  path: string;
  relativePath: string;
  children: (ObsidianFolder | { type: 'file'; name: string; relativePath: string })[];
}

export interface ImportPreview {
  name: string;
  description: string;
  width: number;
  height: number;
  npcCount: number;
  buildingCount: number;
  screenshot: string;
}

export interface WorktreeConfig {
  enabled: boolean;
  branchName: string;
}

export type AgentCharacter = 'robot' | 'ninja' | 'wizard' | 'astronaut' | 'knight' | 'pirate' | 'alien' | 'viking' | 'frog';

export type AgentProvider =
  | 'amp'
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'grok'
  | 'opencode'
  | 'pi'
  | 'local'
  | 'openrouter'
  | 'deepseek'
  | 'mimo'
  | 'moonshot'
  | 'qwen'
  /** Qwen Code, the CLI `qwen` (2.0.4); `qwen` is the Qwen API through the claude binary. */
  | 'qwen-code'
  | 'zhipu'
  | 'minimax'
  | 'nvidia'
  | 'nous-portal'
  | 'ollama'
  | 'venice'
  | 'ollama-cloud'
  | 'custom-openai';

/** What a waiting agent waits on: the dialog its CLI shows. `permission` names
 *  the command, file or tool asked about; `question` is an AskUserQuestion's
 *  first question. One line, controls and direction overrides removed, at most
 *  200 characters. */
/** How an asleep agent was woken. Mirror of `AgentWakeVia` in electron/types/index.ts. */
export type AgentWakeVia = 'message' | 'chat' | 'wake' | 'key' | 'start';

/** An asleep agent whose CLI is on its way back. Mirror of `AgentWaking`. */
export interface AgentWaking {
  /** "you", "Tars", an agent's name, or a chat ("Telegram"). */
  by: string;
  via: AgentWakeVia;
  /** ISO. */
  since: string;
}

export interface AgentWaitingOn {
  kind: 'permission' | 'question';
  text: string;
}

/** The banner above an agent's terminal (electron/services/task-banner.ts). */
export interface AgentTaskBanner {
  /** The task in hand: its id, who gave it ('Tars' for the window, a bot or Tars itself), since when, its first line. */
  task: { ref: string; from: string; startedAt: string; firstLine: string } | null;
  /** The tasks that wait, in the order they will run. */
  waiting: Array<{ ref: string; from: string; queuedAt: string; firstLine: string }>;
}

/**
 * Why the window's answer to a permission question changed nothing (agent.answerPermission):
 * - `no-question`: Tars no longer holds it (answered, ended, or the delay ran out);
 * - `another-question`: the fingerprint named is not the held question's, the agent asked about another call meanwhile;
 * - `read-first`: an allow that names no fingerprint;
 * - `withheld`: a question Tars could not receive whole, which may be refused or handed to the terminal, never allowed;
 * - `not-a-decision`: neither allow, deny nor ask.
 */
export type PermissionRefusal = 'no-question' | 'another-question' | 'read-first' | 'withheld' | 'not-a-decision';

/**
 * A permission question whole (agent.permissionQuestion, electron/services/permission-asks.ts): what the window shows
 * before an allow, when the view on the agent (permissionAsk) is cut. Every field whole, a file's new content
 * included, up to the 3 MiB a request to Tars carries.
 */
export interface PermissionQuestionWhole {
  tool: string;
  askedAt: string;
  until: string;
  /** Its line, made of every field whole. */
  subject: string;
  fields: Record<string, string>;
  /** The fields sent as their JSON (a number, a boolean, null, an array, an object); [] when none. */
  jsonFields: string[];
  /** What an allow names (agent.answerPermission): an allow naming another question's changes nothing. */
  fingerprint: string;
  reason?: string;
  rule?: string;
  withheld?: true;
  withheldWhy?: string;
}

export interface AgentStatus {
  id: string;
  /** 'stopped': ended by a stop, with stoppedBy, stoppedAt and stopReason, until it is started again.
   *  'asleep': its CLI was ended after 30 minutes without a turn (never an orchestrator), its
   *  conversation kept, from asleepSince; a message, a dispatch, a chat, `wake` or a key typed into
   *  its pane wakes it on that conversation. agent:get gives the pane the last screen of the CLI it
   *  slept in, in `output`. */
  status: 'idle' | 'running' | 'completed' | 'error' | 'waiting' | 'stopped' | 'asleep';
  /** ISO: since when it is asleep. */
  asleepSince?: string;
  /** Set by agent:list, agent:get and agents:tick from the moment a wake starts its CLI until
   *  that CLI's session is up or its launch is given up: who woke it, how, and when. The status
   *  beside it is `idle` (a key, `wake`, a room message, a start with no task) or `running` (a
   *  message or a dispatch, a chat's cold start, a kanban task, a start with one): show waking whatever it says. */
  waking?: AgentWaking;
  /** "you", "Tars", or the name of the agent that stopped it. */
  stoppedBy?: string;
  /** ISO. */
  stoppedAt?: string;
  /** One line, or none when the window's stop gave none. */
  stopReason?: string;
  /** A permission question the state mod asked Tars instead of showing its
   *  dialog (services/permission-asks.ts): the window answers it with
   *  agent:answerPermission. Without it, a permission wait is the terminal's
   *  dialog. Not saved. */
  permissionAsk?: {
    tool: string;
    askedAt: string;
    /** When Tars refuses the question, with a reason the agent reads, if nobody answers (permissionAskMinutes). */
    until: string;
    /** What is asked: the command, the path or the address (the fields' first), the tool when none, made of `fields`. */
    subject: string;
    /**
     * The fields the person decides on, as every tick carries them: each at most 2,000 characters, 32 fields at most.
     * Whole unless `cut` names them; agent.permissionQuestion gives them whole.
     */
    fields: Record<string, string>;
    /** The fields sent as their JSON (a number, a boolean, null, an array, an object), among `fields`. */
    jsonFields?: string[];
    /**
     * The fields this view does not hold whole, each with its whole length. When set, the window shows the question
     * whole (agent.permissionQuestion) before it offers allow, and the allow names that question's fingerprint.
     */
    cut?: Array<{ field: string; length: number }>;
    /** The question's fingerprint when this view holds it whole: what an allow names (agent.answerPermission). When
     *  `cut` is set, agent.permissionQuestion gives it with the question whole. */
    fingerprint?: string;
    /** Why Claude Code asks, and the settings rule that asked, when it gave them. */
    reason?: string;
    rule?: string;
    /**
     * A question Tars cannot show whole: a file tool asked without its content, or a call with a field the state mod
     * could not send (one with no JSON, or past the 3 MiB a request to Tars carries). The window may refuse it or hand
     * it back to the terminal, never allow it (agent:answerPermission answers false to an allow).
     */
    withheld?: true;
    /**
     * What was withheld and why, as the state mod says it: `<field>: <why>`, joined by `; ` (for instance
     * `content: 3,500,000 characters, past the 3 MiB a request to Tars can carry`). Set with withheld only.
     */
    withheldWhy?: string;
  };
  /** The last start that undid a stop: who stopped it, when and why, and who started it again and when. */
  lastRestartAfterStop?: { stoppedBy?: string; stoppedAt?: string; stopReason?: string; restartedBy: string; restartedAt: string };
  /** ISO: running, yet nothing written to its transcript since then (30 minutes
   *  at least) and no tool at work: it looks frozen. Cleared by a write or by any
   *  other status. */
  stalledSince?: string;
  /** Why the sleep pass last left it awake, and when: orchestrator, not-at-rest, no-cli, starting, recent,
   *  not-resumable, owed, owes, pending, field, no-process-table or busy. Gone once asleep. */
  sleepHeld?: { why: string; at: string };
  /** The last time its status was put right from its CLI's own record (an event that never reached Tars):
   *  from, to, why (no-cli, not-taken, turn-ended, turn-on-record) and when. */
  statusReconciled?: { from: string; to: string; why: string; at: string };
  projectPath: string;
  secondaryProjectPath?: string; // Secondary project added via --add-dir
  worktreePath?: string;
  branchName?: string;
  skills: string[];
  currentTask?: string;
  /** Empty from agent:list. From agent:get, what to write into a fresh terminal
   *  to show this agent: its terminal's screen as one chunk, opening with RIS
   *  (core/terminal-mirror.ts), or the kept tail of the stream when the
   *  terminal has no mirror. Empty, with no ptyId, for an agent with no
   *  terminal: agent:get opens none. */
  output: string[];
  /** When the dialog this agent waits on opened (the PermissionRequest hook's
   *  `waiting`, `permission`). An interrupt the transcript records after it
   *  means the dialog was refused and is gone (core/agent-launch.ts, dialogOpen). */
  dialogSince?: string;
  /** When the current `status` began (ISO), stamped in the main process
   *  whenever `status` changes, and when the agent joins the fleet. Not
   *  `lastActivity`, which every repaint of the terminal moves. */
  statusSince?: string;
  /** Set while `status` is `waiting` on a dialog (a permission or a question),
   *  from the hook that reports it; gone as soon as `status` changes. Not set
   *  for the idle prompt. */
  waitingOn?: AgentWaitingOn;
  /** What the agent started that still runs while it has no live session (services/born-watch.ts, 2.0.5): its
   *  processes found by their birth tag and its containers labelled `tars.agent=<id>`, since when they were first
   *  seen so, and when the project's orchestrator was told (once, an hour on). Never ended by Tars: said. Saved. */
  leftRunning?: {
    pids: number[];
    /** One line each, `pid <n>: <command>`, secrets masked and cut. */
    commands: string[];
    /** `<name> (<id>)` of each container. */
    containers: string[];
    since: string;
    reportedAt?: string;
  };
  /** What its last stop ended and kept outside its terminal: `pid <n>: <command>` each, the kept ones with why,
   *  and the containers stopped. Cleared by a start. */
  stopProcesses?: { ended: string[]; kept: string[]; containers: string[] };
  /** What the agent's CLI last said of itself in its terminal over OSC 7501, the Program Status Protocol (2.0.5,
   *  services/program-status): from its current terminal only, gone with a clear, a new shell prompt or a reset.
   *  It drives `status` only for a CLI Tars follows no other way (amp, grok, opencode); on the others it adds the
   *  reason of a blocked state. On agents:tick too. */
  programStatus?: {
    state: 'idle' | 'working' | 'done' | 'blocked' | 'error';
    /** Set with `blocked` only. */
    kind?: 'permission' | 'question' | 'auth';
    /** One line, as the CLI wrote it (2,048 characters at most). */
    msg?: string;
    app?: string;
    /** ISO: when it was read. */
    at: string;
  };
  /** The line the agent last wrote about itself with the MCP tool `checkpoint`, 120 characters at most, with when
   *  (2.0.5, core/agent-checkpoint.ts). For the agent card's line. */
  checkpoint?: { line: string; at: string };
  /** Set by agent:list and agent:get: the task in hand and the tasks that wait
   *  (design PR #451's banner), as `agent:task` pushes it. */
  taskBanner?: AgentTaskBanner;
  /** Set by agent:list, agent:get and agents:tick: a launch is on its way and
   *  its session is not up yet (a restart, a start from a window, a bot's cold
   *  start, a session the API starts). Main's own window (sessionStarting,
   *  core/agent-launch.ts): 15 s for a CLI that never runs, up to 180 s for
   *  one that runs, until its SessionStart (or, with a task, its first turn). */
  launching?: boolean;
  lastActivity: string;
  error?: string;
  ptyId?: string;
  /** Set by agent:list and agent:get: a CLI runs in the agent's terminal. */
  cliRunning?: boolean;
  /** Set by agent:list and agent:get: the CLI repaints inline on an alternate
   *  screen it never left, so wheel reports reach nothing. */
  leftFullscreen?: boolean;
  character?: AgentCharacter;
  name?: string;
  statusLine?: string;    // ANSI-stripped last meaningful output line
  pathMissing?: boolean; // True if project path no longer exists
  /** @deprecated Use permissionMode instead */
  skipPermissions?: boolean;
  permissionMode?: 'plan' | 'normal' | 'auto' | 'bypass';
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** @deprecated Read `role`. Kept equal to `role === 'orchestrator'`. */
  orchestratorMode?: boolean;
  /** The Orchestrator toggle, and nothing else: never read from the name.
   *  An orchestrator gets the orchestration instructions, cannot edit files
   *  and sits in the global room. Telegram and Slack talk to one of them only,
   *  the fleet's first (getSuperAgent with no project). A project has one at
   *  most. Always set on a record from the main process. */
  role?: 'orchestrator' | 'worker';
  /** 'chat': this agent runs one chat's conversation (a chat runner). A
   *  worker with the orchestrator's powers, listed under its chat rather than
   *  in the team. */
  kind?: 'chat';
  /** The chat a runner runs. */
  chatId?: string;
  /** The project's orchestrator a runner is launched like. */
  teamOrchestratorId?: string;
  /** The Claude account this agent's CLI was last launched on. Absent: account 1. */
  claudeAccountId?: ClaudeAccountId;
  /** The account the agent is held to. Absent: chosen automatically. */
  claudeAccountPin?: ClaudeAccountId;
  /** The last time Tars moved it to another account on its own, and why. Absent: never. */
  claudeAccountMove?: ClaudeAccountMove;
  provider?: AgentProvider;   // 'claude' (default) or 'local' (Tasmania)
  model?: string;              // Model name (e.g. 'sonnet', 'opus', 'haiku')
  /** Set by agent:list: the model the agent's last session answered on, read
   *  from its transcript. It differs from `model` after a `/model` typed into
   *  the terminal, which lasts for that session only. `model` is what the next
   *  launch uses. */
  sessionModel?: string;
  localModel?: string;        // Tasmania model name when provider is 'local'
  savedPrompt?: string;       // Saved task/prompt for re-launching the agent
  /** A task kept for the agent's next fresh start (2.0.7, agent.setFirstTask, a team's brief): typed once, never its role. */
  firstTask?: { text: string; setAt: string };
  obsidianVaultPaths?: string[]; // Obsidian vault paths to mount via --add-dir (read-only)
  createdAt?: string;         // ISO timestamp when the agent was created
  cliPath?: string;              // Custom CLI binary path override
  /** The inference endpoint its harness (codex, pi, qwen-code, opencode) runs on, with `model` one of its models. */
  endpointId?: string;
  /** Its own trace switch, off by default: a session is traced only with its project's on too. */
  traces?: boolean;
}

export interface AgentTemplate {
  id: string;
  builtin: boolean;
  /** True if this built-in has been customized by the user. */
  overridden?: boolean;
  displayName: string;
  description: string;
  icon: string;
  tags: string[];
  character: AgentCharacter;
  provider: AgentProvider;
  model?: string;
  localModel?: string;
  permissionMode: 'normal' | 'auto' | 'bypass';
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  skills: string[];
  obsidianVaultPaths?: string[];
  savedPrompt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTemplateInput {
  displayName: string;
  description?: string;
  icon?: string;
  tags?: string[];
  character?: AgentCharacter;
  provider?: AgentProvider;
  model?: string;
  localModel?: string;
  permissionMode?: 'normal' | 'auto' | 'bypass';
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  skills?: string[];
  obsidianVaultPaths?: string[];
  savedPrompt?: string;
}

export interface AgentTemplatePatch extends Partial<AgentTemplateInput> {
  id: string;
}

export interface TemplateExport {
  version: number;
  kind: 'tars.agent-template';
  exportedAt: string;
  templates: AgentTemplateInput[];
}

/** One agent slot in a team. Deploying a team creates one agent per member. */
export type HermesMode = 'local' | 'ssh' | 'remote' | 'cloud';
export type HermesAuthMode = 'token' | 'oauth';

export interface HermesSshConfig {
  host: string;
  user: string;
  port?: number;
  keyPath?: string;
  remotePort?: number;
  localPort?: number;
}

/** Tars's Hermes session as the main process watches it (electron/services/hermes-session-watch.ts). */
export interface HermesSessionState {
  /** `none`: no Hermes configured, or one that asks for no sign-in. */
  session: 'none' | 'signed-in' | 'signed-out' | 'unreachable';
  version?: string;
  /** The rules of this Hermes version were not measured: a task an agent claims stays scheduled. */
  unmeasured: boolean;
  /** The sentence to show, the same the kanban tools answer with. */
  message?: string;
  checkedAt?: string;
}

/**
 * The relay to the user's Telegram through their Hermes (electron/services/hermes-relay.ts), as Settings, Hermes shows
 * it. `state`: off (the switch, hermesRelayEnabled, is off); ready; unreachable (Hermes did not answer); not-configured
 * (the tars-relay plugin has no user id on the server); plugin-missing (not installed on the server); unauthorized
 * (the dashboard token was refused); no-connection (no Hermes connection saved). `waiting`: sends Hermes has not
 * taken yet, which go when it does.
 */
export interface HermesRelayStatus {
  enabled: boolean;
  state: 'off' | 'ready' | 'unreachable' | 'not-configured' | 'plugin-missing' | 'unauthorized' | 'no-connection';
  waiting: number;
  lastError?: string;
  lastSentAt?: string;
  lastReplyAt?: string;
  checkedAt?: string;
}

export interface HermesConnection {
  mode: HermesMode;
  localPort?: number;
  ssh?: HermesSshConfig;
  url?: string;
  authMode?: HermesAuthMode;
  token?: string;
  org?: string;
}

/** An MCP server the Hermes gateway itself has registered (gbrain, pencil, …). */
export interface HermesMcpServer {
  name: string;
  url: string | null;
  transport: string | null;
  enabled: boolean;
  /** True when the URL only resolves on the gateway's own machine. */
  gatewayLocal: boolean;
}

/** One of the gateway's pluggable long-term memory backends. */
export interface HermesMemoryProvider {
  name: string;
  description: string;
  available: boolean;
  configured: boolean;
  status: string;
}

export interface TeamTemplateMember {
  name: string;
  character: AgentCharacter;
  provider: AgentProvider;
  model?: string;
  localModel?: string;
  permissionMode: 'normal' | 'auto' | 'bypass';
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  skills: string[];
  savedPrompt?: string;
  worktreeBranch?: string;
  /** The Orchestrator toggle of the agent this member deploys. */
  role?: 'orchestrator' | 'worker';
  /** @deprecated Read `role`. Kept equal to `role === 'orchestrator'`. */
  orchestratorMode?: boolean;
}

export interface TeamTemplate {
  id: string;
  builtin: boolean;
  name: string;
  description: string;
  icon: string;
  members: TeamTemplateMember[];
  createdAt: string;
  updatedAt: string;
}

// Overseer chat: mirrors electron/services/overseer.ts

/** A proposed write to one agent. Never executed until confirmAction sends
 *  it with approve:true - the main process re-resolves the target against
 *  the live fleet immediately before writing, regardless of what this
 *  object says. */
export interface OverseerAction {
  actionId: string;
  agentId: string;
  agentName: string;
  projectPath: string;
  provider: string;
  model?: string;
  pane: string;
  text: string;
  /** ISO timestamp of the resolution this action was built from. */
  resolvedAt: string;
}

/** A file already uploaded to the gateway, named by the message that sent it. */
export interface OverseerAttachment {
  name: string;
  path: string;
  isImage: boolean;
}

export interface OverseerMessage {
  id: string;
  role: 'user' | 'overseer';
  text: string;
  action: OverseerAction | null;
  /** Set when this message is an unprompted watch-timer check-in rather
   *  than a reply to something JeanBrasse asked. */
  isBriefing?: boolean;
  timestamp: string;
  /** Files sent with this message, kept beside the text so the bubble can
   *  show a chip and the text stays what was typed. */
  attachments?: OverseerAttachment[];
  /** Set when this reply looks like the format template rather than an answer.
   *  Computed on read, never stored, so nothing is lost if the rule is wrong:
   *  the bubble can be hidden or greyed, and the message is still there. */
  templateEcho?: boolean;
}

export interface OverseerFleetAgent {
  id: string;
  name: string;
  projectPath: string;
  worktreePath?: string;
  branchName?: string;
  provider: string;
  model?: string;
  status: string;
  statusDurationMs: number;
  recentOutput: string;
  outputTruncated: boolean;
}

export interface OverseerFleetProject {
  path: string;
  branch: string;
  dirty: boolean;
  agentCount: number;
}

export interface OverseerFleetSnapshot {
  takenAt: string;
  agents: OverseerFleetAgent[];
  projects: OverseerFleetProject[];
  agentsOmitted: number;
}

export type OverseerAskResult =
  | { ok: true; message: OverseerMessage }
  | { ok: false; reason: 'not_configured' | 'gateway_unreachable' | 'needs_sign_in' | 'run_timeout' | 'busy' | 'error'; error: string };

export interface TeamTemplateInput {
  name: string;
  description?: string;
  icon?: string;
  members: Partial<TeamTemplateMember>[];
}

export interface PtyDataEvent {
  id: string;
  data: string;
}

export interface PtyExitEvent {
  id: string;
  exitCode: number;
}

export interface SkillInstallOutputEvent {
  repo: string;
  data: string;
}

export interface OverseerAutoRule {
  id: string;
  label: string;
  description: string;
}

export interface OverseerSettings {
  /** How often the watch looks at the fleet. 1 minute to 6 hours. */
  watchIntervalMs: number;
  /** Rules the overseer may act on without asking. Empty by default. */
  autoActions: string[];
  /** Empty means "whatever the Hermes gateway is set to". */
  model: string;
  provider: string;
}

export interface OverseerModelProvider {
  slug: string;
  name: string;
  models: string[];
  isCurrent: boolean;
}

/* ── The agent bus ─────────────────────────────────────────────────────────
 * Mirror of electron/types/index.ts. The Chat page reads these and never
 * invents a channel: both sides move in the same commit.
 */
export type BusRoomKind = 'global' | 'project';

export interface BusRoom {
  /** `global`, or `project:<project path>`. */
  id: string;
  kind: BusRoomKind;
  projectPath?: string;
  title: string;
  memberIds: string[];
  createdAt: string;
  /** The newest message in this room, for sorting the conversation list and
   *  showing a line under each. Absent on the global room, whose history is
   *  the overseer's own conversation and is not in this journal. */
  lastMessageAt?: string;
  lastMessagePreview?: string;
  /** What is waiting in this room, by delivery state, so the conversation
   *  list can show it without reading each room. Zero for the global room,
   *  whose messages are not in this journal. */
  pending: BusRoomPending;
}

/** Deliveries of a room's messages still waiting, by state. `delivered` and
 *  `dropped` are over and not counted. */
export interface BusRoomPending {
  queued: number;
  held: number;
  notSent: number;
}

/** `open` is live; `bounded` hit three rounds or ten agent messages and only a
 *  human message reopens it; `stopped` was stopped by hand; `superseded` was
 *  closed by a newer human message or by a change of members. */
export type BusThreadState = 'open' | 'bounded' | 'stopped' | 'superseded';

export interface BusThread {
  id: string;
  roomId: string;
  anchorMessageId: string;
  state: BusThreadState;
  round: number;
  agentMessageCount: number;
  openedAt: string;
}

export type BusMessageAuthorKind = 'human' | 'agent' | 'system';

/** What a machine line is about, so the page can draw each as its own row
 *  instead of collapsing them into one grey line. There is no `passed`: a
 *  silence is refused before anything is stored, so it has no row. */
export type BusSystemKind = 'thread_stopped' | 'members_changed' | 'queue_released' | 'turn_interrupted';

/** What a `members_changed` line is about, as data: the page picks its icon
 *  and names from this, never from the sentence. `added` and `removed` are
 *  agent ids; `names` holds each one's name when the change was made, since a
 *  removed agent may be gone by the time the row is drawn. `dropped` is how
 *  many messages still queued in the thread the change closed were dropped. */
export interface BusMembersChanged {
  added: string[];
  removed: string[];
  names: Record<string, string>;
  dropped: number;
}

/** A file staged for a room (`bus:stageFiles`): written under ~/.tars,
 *  which is in every agent's `--add-dir`, and named by its absolute path in
 *  what each target receives. */
export interface BusAttachment {
  id: string;
  name: string;
  /** Absolute, readable by the agents. */
  path: string;
  bytes: number;
  isImage: boolean;
}

export interface BusMessage {
  id: string;
  roomId: string;
  threadId: string;
  authorKind: BusMessageAuthorKind;
  authorId: string;
  authorName: string;
  text: string;
  mentions: string[];
  /** Set only when `authorKind` is `system`. */
  systemKind?: BusSystemKind;
  /** Set only on a `members_changed` line. */
  systemData?: BusMembersChanged;
  /** Files staged with `bus:stageFiles` and sent with it. */
  attachments?: BusAttachment[];
  createdAt: string;
}

/** `not_sent` is the state to render as NOT SENT: the target has no end of
 *  turn, so nothing is queued and nothing leaves on its own. It carries its
 *  reason and moves only on an explicit human action. */
/** `held` is taken by the target's terminal but waits behind what somebody has
 *  typed in its field (`reasonCode: 'draft'`, `heldAt`): Tars never types
 *  across a draft, and it goes in by itself once that field is sent or
 *  cleared, when it turns `delivered`. */
export type BusDeliveryState = 'queued' | 'held' | 'not_sent' | 'delivered' | 'dropped';

/** Why a delivery is not going anywhere, as a value the Chat page can render
 *  without matching on English. The sentence in `reason` is for a human.
 *  `no_end_of_turn` names the four providers that never leave `running`. */
export type BusDeliveryReason =
  | 'no_end_of_turn'
  | 'no_live_session'
  | 'session_replaced'
  | 'thread_stopped'
  | 'thread_replaced'
  | 'members_changed'
  | 'draft';

export interface BusDelivery {
  messageId: string;
  targetAgentId: string;
  state: BusDeliveryState;
  reasonCode?: BusDeliveryReason;
  reason?: string;
  queuedAt: string;
  /** When it was found waiting behind a draft: set with `held`. */
  heldAt?: string;
  deliveredAt?: string;
  /** When it stopped being on its way: set with `dropped` and `not_sent`. */
  refusedAt?: string;
}

/** A member of a room, reachability included. `hasEndOfTurn` is derived in the
 *  main process from the provider's hook configuration: do not keep a copy of
 *  which CLIs cannot be reached, it goes stale silently. */
export interface BusMember {
  id: string;
  name: string;
  provider?: string;
  hasEndOfTurn: boolean;
  /** Tars can interrupt this member's turn (`bus:sendNow`): a CLI on the claude
   *  binary, where Esc stops the turn and the transcript records it. */
  canInterrupt: boolean;
}

export interface BusRoomSnapshot {
  room: BusRoom;
  members: BusMember[];
  threads: BusThread[];
  messages: BusMessage[];
  deliveries: BusDelivery[];
}

/**
 * Several Claude subscriptions. Mirror of the types at the end of
 * electron/types/index.ts (DESIGN-COMPTES-CLAUDE.md, B6). An account is a
 * Claude Code configuration directory signed in by Claude Code itself; Tars
 * never sees a credential.
 */
/** 'default' is ~/.claude. Others: 'acct-' and six hex digits. */
export type ClaudeAccountId = string;

export interface ClaudeAccount {
  id: ClaudeAccountId;
  /** 1 to 40 characters. */
  label: string;
  /** ~/.claude-accounts/<id>, derived from the id; null for 'default'. */
  configDir: string | null;
  enabled: boolean;
}

export interface ClaudeAccountsSettings {
  /** The option, off by default. */
  enabled: boolean;
  /** In order of preference; 'default' always there; 5 at most. */
  accounts: ClaudeAccount[];
  /** Whole percent, 50 to 100. Defaults 90 and 95. */
  fiveHourThreshold: number;
  weeklyThreshold: number;
}

export interface ClaudeAccountWindow {
  usedPercentage: number;
  /** Epoch seconds. */
  resetsAt: number;
}

export interface ClaudeAccountState extends ClaudeAccount {
  /** From `claude auth status`; null until it has answered. */
  signedIn: boolean | null;
  email: string | null;
  subscriptionType: string | null;
  /** From a status line or a probe (get_usage) of this account; null when never seen or reset. */
  fiveHour: ClaudeAccountWindow | null;
  sevenDay: ClaudeAccountWindow | null;
  /** Per-model weeklies a probe read ("Fable"); empty when none. */
  models: Array<{ name: string; usedPercentage: number; resetsAt: number }>;
  /** Epoch ms of that report. */
  updatedAt: number | null;
  /** Epoch seconds: a limit was hit, skipped until then. */
  blockedUntil: number | null;
  /** Agents whose CLI runs on it now. */
  agentIds: string[];
  /** Why the last sign-in or check did not work, as a sentence. */
  error: string | null;
  /** `cli-missing` (2.0.7): no claude to ask, not installed or not where Settings says: the step says "install Claude Code". */
  code?: 'cli-missing' | null;
}

export interface ClaudeAccountsView {
  settings: ClaudeAccountsSettings;
  accounts: ClaudeAccountState[];
  /**
   * Set when ~/.tars-private/claude-accounts.json is there and does not read:
   * the view shows account 1 alone, and every change is refused until the
   * file is fixed or removed, so the other accounts are not written over.
   */
  registryError: string | null;
}

/**
 * Pushed on claude-accounts:agent-moved when Tars has moved an agent to
 * another account on its own, and kept on the agent as claudeAccountMove.
 * 'limit': the account hit that window's limit mid-turn; the agent was
 * restarted on the same conversation and told to continue. 'threshold': the
 * account was past its threshold for that window when a turn ended; nothing
 * was cut. Sent when the launch on the new account is made.
 */
export interface ClaudeAccountMove {
  agentId: string;
  from: ClaudeAccountId;
  to: ClaudeAccountId;
  reason: 'limit' | 'threshold';
  window: 'fiveHour' | 'sevenDay';
  /** The window's use on `from` when the move was decided; 100 for a limit. null when not measured. */
  usedPercentage: number | null;
  /** Epoch ms of the launch on `to`. */
  at: number;
}

/** Pushed on claude-accounts:agent-changed when an agent's account or pin changes. */
export interface ClaudeAccountAgentChange {
  agentId: string;
  /** The account its CLI was last launched on; null is account 1. */
  claudeAccountId: ClaudeAccountId | null;
  /** The account it is held to; null is automatic. */
  claudeAccountPin: ClaudeAccountId | null;
}

/** The disk Tars runs on: its free and total space, and the floor below which Tars warns (30 GB). */
export interface DiskSpace { freeBytes: number; totalBytes: number; floorBytes: number }

/** A folder under a project's .worktrees that no git worktree holds and no agent owns. */
export interface OrphanFolder {
  project: string;
  path: string;
  /** Its path under the project's .worktrees. */
  name: string;
  /** git-forgot: its .git points to a gitdir that is gone. no-git: it never had one. */
  reason: 'git-forgot' | 'no-git';
  sizeBytes: number;
  /** The newest change in it (caches and .git aside), or null. */
  lastChangedAt: string | null;
}
/** One item the disk janitor proposes, as the window reads it (electron/services/janitor-state.ts). */
export interface JanitorItem {
  id: string;
  kind: 'next-cache' | 'test-artefacts' | 'closed-worktree' | 'npx-cache' | 'docker-image' | 'docker-vm-trim' | 'agent-tmp';
  /** A folder's exact absolute path; for Docker, the image or the VM by name. */
  path: string;
  label: string;
  /** null for the VM's trim, whose gain is not known before. */
  bytes: number | null;
  /** The rule it matched, the same sentence for every item of a kind: the view groups by it. */
  rule: string;
  /** Why this item matched: its last change, its merged branch, its image. */
  why: string;
  /** A worktree's item: its branch, merged into its main branch, days nothing changed in it (caches aside), clean. */
  details?: { branch: string | null; merged: boolean | null; idleDays: number; clean: boolean };
  /** After an approval: deleted (and its bytes), kept (and why), failed (and the error). */
  outcome?: { kind: 'deleted' | 'kept' | 'failed'; bytes?: number | null; why?: string | null } | null;
}

/** The disk janitor's state, sent on each change (diskJanitor:changed). */
export interface JanitorState {
  scan: null | {
    at: number;
    /** An agent's name when an agent asked for the scan; null when the window did. Only the owner approves. */
    askedBy: string | null;
    running: boolean;
    /** While it runs: what is being read, how far, and how much was found so far. */
    progress: { what: string; done: number; total: number; foundBytes: number } | null;
    items: JanitorItem[];
  };
  /** While an approval runs: item n of N, the bytes freed so far, and the item at hand (checking it again, then its outcome). */
  deleting: null | { done: number; total: number; freedBytes: number; current?: { path: string; phase: 'checking' | 'deleted' | 'kept' | 'failed' } };
  /** What is never proposed nor deleted, in words. */
  never: string[];
  /** What was freed and kept, read back from ~/.tars/logs/janitor.log (and its .1), oldest first. */
  log: Array<{ at: number; what: string; bytes: number | null }>;
  /** The scans agents asked for (each answered with its own project's items), newest last. */
  requests: Array<{ at: number; by: string; project: string; items: number }>;
  error: string | null;
}

/** One process of an agent's tree. */
export interface AgentProcess {
  name: string;
  pid: number;
  memMb: number | null;
  cpuPct: number | null;
  /** Its command line, every secret in it masked (a password after a flag, a URL's, a key): the window's only. */
  command: string;
}
/** A folder and its size as last measured: null before any measure. */
export interface MeasuredPath { path: string; bytes: number | null }
/** What an agent costs. */
export interface AgentResources {
  id: string;
  name: string;
  /** working, waiting, idle, asleep, stopped, error */
  status: string;
  /** When its status began, in ms; null when unknown. */
  statusSince: number | null;
  /** Its whole tree's: null when it has no terminal or the table cannot be read (Windows). */
  memMb: number | null;
  cpuPct: number | null;
  processes: AgentProcess[];
  worktrees: MeasuredPath[];
  tmp: MeasuredPath | null;
  /**
   * What its ended session left running (#523's records, services/born-watch.ts): since when (ms), each process with
   * its pid and its command line masked by the window's rule, and its containers as `<name> (<id>)`. Null when nothing
   * was left running. On Windows, where no process is read, only an agent's labelled containers are.
   */
  outlived: { since: number | null; processes: Array<{ pid: number; command: string }>; containers: string[] } | null;
}
/** What a project costs: its agents, and their sums. */
export interface ProjectResources {
  path: string;
  name: string;
  agents: AgentResources[];
  totals: { memMb: number | null; cpuPct: number | null; diskBytes: number | null; processes: number };
}
export interface FleetResources {
  /** When memory and CPU were read; null when they could not be. */
  readAt: number | null;
  /** When the disk was last measured; null before any. */
  diskMeasuredAt: number | null;
  /** While the disk is measured. */
  measuring?: { done: number; total: number } | null;
  error?: string | null;
  projects: ProjectResources[];
  /**
   * The machine's terminals: in use out of the limit, the PTY masters Tars holds and the terminals it has open (more
   * masters than terminals is a leak, which only a restart of Tars frees), and whether past 80 % of the limit. Null
   * where there is no such pool (Windows) or it cannot be read. `notice` is the text to show as it is: the refusal
   * once full, the warning past 80 %, else null.
   */
  terminals?: { inUse: number; max: number; tars: number | null; open?: number; nearFull: boolean; notice: string | null } | null;
}

export interface OrphanListing {
  folders: OrphanFolder[];
  count: number;
  totalBytes: number;
  /** The projects whose worktrees git could not list (as OrphanFolder.project): none of their folders is offered, which an empty list does not say. */
  unreadProjects: string[];
}
export interface OrphanRemovalProgress { done: number; total: number; freedBytes: number; current: string }
/** in-use: a process works in it (detail names it). unknown-use: the processes could not be read. failed: detail says why. */
export interface OrphanRemovalReport {
  removed: number;
  freedBytes: number;
  kept: Array<{ path: string; project: string; reason: 'in-use' | 'unknown-use' | 'failed'; detail?: string }>;
}

/** What the claude-accounts channels answer: the result, or a sentence. */
export type ClaudeAccountsResult<T = object> = ({ success: true } & T) | { success: false; error: string };

/* ── The chats of each project (electron/services/chats.ts, handlers/chat-handlers.ts) ── */

/** A chat's record, as ~/.tars/chats.json keeps it. */
export interface Chat {
  id: string;
  /** The project's path as Tars saved it (its orchestrator's). */
  projectPath: string;
  /** Fixed within its project: 1 is Main, then 2, 3...; never handed out again after a delete. */
  number: number;
  title: string;
  /** auto: "New chat" until its first message names it; user: named, never replaced. */
  titleSource: 'user' | 'auto';
  /** The agent that runs its conversation: Main's is the project's orchestrator; null until the chat's first send. */
  runnerId: string | null;
  /** Every session its conversation went through, oldest first. */
  sessionIds: string[];
  pinned: boolean;
  snoozedUntil: string | null;
  settledAt: string | null;
  /** The project's chat the bots, Hermes and Tars's notes post to: one per project. */
  inbox: boolean;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
}

/** A chat, with its runner as the fleet has it now. */
export interface ChatView extends Chat {
  /** The agent the chat runs on, as the fleet confirms its record; null before its first send, or when the record names another agent. */
  runner: {
    id: string;
    name: string;
    status: AgentTickItem['status'];
    waking: boolean;
    /** Its CLI runs in its terminal, or is starting there: it counts in the limit. A terminal back at its shell does not. */
    live: boolean;
    lastActivity: string;
    /** A permission its CLI asked Tars: shown in the chat that runs it. */
    permissionAsk: AgentStatus['permissionAsk'] | null;
  } | null;
}

/** A request a chat's runner has out at another agent: what keeps the chat from being deleted. */
export interface ChatWorkItem {
  workerId: string;
  workerName: string | null;
  /** The request's id as Tars typed it; null for a link an older Tars left. */
  ref: string | null;
  state: 'queued' | 'delivered';
  queuedAt: string | null;
}

/** One item of a chat's conversation, read from its runner's transcripts (services/chat-transcript.ts). */
export interface ChatItem {
  /** The transcript line's uuid (`:n` for a later part of the same line). */
  id: string;
  /** Its place in the chat, the same in chat:history and in chat:events. */
  n: number;
  sessionId: string;
  at: string | null;
  /** user: the user's words; message: from an agent or a channel; note: from Tars or Claude Code;
   *  text: the runner's; tool: one of its tool calls, folded; divider: a compaction or a new session;
   *  raw: a line Tars does not know or cannot read, shown as one line. */
  kind: 'user' | 'message' | 'note' | 'text' | 'tool' | 'divider' | 'raw';
  text: string;
  from?: string;
}

/** chat:history: the items before `before`, the last `limit` of them, and the seq they are a snapshot at. */
export interface ChatHistory {
  seq: number;
  total: number;
  items: ChatItem[];
}

/**
 * chat:events: one change, its seq after the snapshot's. A gap in seq: ask chat:history again.
 * An `item` whose id the window already holds replaces it: an item is sent again when its place `n`
 * changed (a line that landed in an earlier session moves every item after it one place on).
 */
export type ChatEvent = { seq: number; chatId: string } & (
  | { type: 'item'; item: ChatItem }
  | { type: 'meta'; chat: ChatView }
  | { type: 'deleted' }
  /** Items told before that the chat no longer holds (a session's transcript disappeared): drop them. */
  | { type: 'removed'; itemIds: string[] }
  | { type: 'state'; runner: { id: string; status: AgentStatus['status']; live: boolean } | null }
);

/** agentQueue (2.0.5, lot 2): an item waiting in an agent's queue, in its order. */
export interface AgentQueueItem {
  ref: string;
  /** 1 for the next to go in. */
  position: number;
  requesterId?: string;
  /** Who sent it, as the panel names them. */
  from?: string;
  how?: 'task' | 'message' | 'note';
  /** Its first line. */
  title: string;
  queuedAt: string;
}

/** agentQueue: an agent's queue, and whether nothing goes in (paused, since when, why). */
export interface AgentQueue {
  agentId: string;
  paused?: { since: string; why: string };
  items: AgentQueueItem[];
}

type AgentQueueAnswer = { success: true; view: AgentQueue } | { success: false; error: string; code?: 'already_started' | 'not_found' };

/** agent:queue: a worker's work in hand and the requests waiting behind it. */
export interface AgentQueueEntry {
  ref: string | null;
  requesterAgentId: string;
  requesterName: string;
  state: 'queued' | 'delivered';
  queuedAt: string | null;
  /** The chat it was asked from: null until chats have their own runners. */
  chatId: string | null;
}
export interface AgentQueueView {
  agentId: string;
  current: AgentQueueEntry | null;
  queue: AgentQueueEntry[];
}

/** Why a chat channel did nothing, in a sentence the window can show as it is. */
export interface ChatError {
  error:
    | 'not_found' | 'invalid_request' | 'invalid_title' | 'invalid_until' | 'no_orchestrator'
    | 'inbox' | 'chat_has_work' | 'write_failed' | 'chats_unavailable' | 'provider_unsupported' | 'runner_set';
  reason: string;
  /** chat_has_work: the work the chat's runner has out. */
  tasks?: ChatWorkItem[];
}

/** What chat:send answers: how the words went in, or why they did not. */
export type ChatSendAnswer =
  | {
    success: true;
    chatId: string;
    /** The agent that runs the chat: Main's is the project's orchestrator. */
    runnerId: string;
    /** typed into its running CLI; held behind a draft in its field; launched, its conversation resumed. */
    how: 'typed' | 'held' | 'launched';
  }
  | {
    error: 'not_found' | 'invalid_request' | 'no_orchestrator' | 'provider_unsupported' | 'disk_full'
      | 'chat_limit' | 'runner_failed' | 'runner_mismatch' | 'chats_unavailable';
    /** A sentence the window shows as it is. */
    reason: string;
    /** chat_limit: the limit, the RAM it comes from, and the chats working. */
    limit?: number;
    ramGb?: number;
    working?: Array<{ chatId: string; title: string; since: string }>;
  };

/** chats.json could not be read as it was: what was done, and where the file as it was is kept. */
export interface ChatsProblem {
  kind: 'corrupt' | 'repaired' | 'newer' | 'unreadable' | 'write_failed';
  detail: string;
  file?: string;
  dropped?: number;
  at: string;
}

/** How many chats may have a live CLI at once, across every project, Main counted: one per 5 GB of RAM, from 1 to 8. */
export interface ChatLimit {
  limit: number;
  ramGb: number;
  perChatGb: number;
  min: number;
  max: number;
  /** ram: this machine's memory; override: the E2E's figure. */
  source: 'ram' | 'override';
  /** Chats whose runner holds a terminal now. */
  working: number;
}

/** The CLIs that take an API key of their own from Tars (2.0.4). */
export type CliKeyId = 'codex' | 'qwen-code' | 'gemini' | 'opencode' | 'pi' | 'grok' | 'amp' | 'omp' | 'cline' | 'kilo';

/** A CLI's key as the window may know it: never the key (electron/types CliKeyState). */
export interface CliKeyState {
  id: CliKeyId;
  label: string;
  hasKey: boolean;
  /** The variable its agents get the key under; null until one is named, for a CLI that reads one per model provider. */
  envVar: string | null;
  envVarFrom: 'chosen' | 'cli-config' | 'default' | 'none';
  envVarFixed: boolean;
  envVarRequired: boolean;
  envVarChoices: string[];
  /** Tars's provider for this CLI, or null while it has none yet. */
  provider: string | null;
  measured: string;
  withoutKey: string;
}

/** A Hermes gateway as Settings, Hermes shows it (hermes:gateways:*): never its secret. */
export interface HermesGatewayView {
  id: string;
  label: string;
  /** The projects its messages may reach, by their paths. */
  projects: string[];
  /** Its webhook route on the local API, /api/webhooks/hermes or /api/webhooks/hermes/<id>. */
  path: string;
}

export interface ElectronAPI {
  // PTY terminal management
  pty: {
    create: (params: { cwd?: string; cols?: number; rows?: number }) => Promise<{ id: string }>;
    write: (params: { id: string; data: string }) => Promise<{ success: boolean }>;
    resize: (params: { id: string; cols: number; rows: number }) => Promise<{ success: boolean }>;
    kill: (params: { id: string }) => Promise<{ success: boolean }>;
    onData: (callback: (event: PtyDataEvent) => void) => () => void;
    onExit: (callback: (event: PtyExitEvent) => void) => () => void;
  };

  // Agent management
  agent: {
    create: (config: {
      projectPath: string;
      skills: string[];
      worktree?: WorktreeConfig;
      character?: AgentCharacter;
      name?: string;
      secondaryProjectPath?: string;
      permissionMode?: 'plan' | 'normal' | 'auto' | 'bypass';
      effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
      provider?: AgentProvider;
      localModel?: string;
      obsidianVaultPaths?: string[];
      /** The Orchestrator toggle: 'orchestrator' takes the role from the
       *  project's current one, which becomes a worker and restarts. */
      role?: 'orchestrator' | 'worker';
      /** @deprecated Send `role`. Read only when `role` is absent. */
      orchestratorMode?: boolean;
      model?: string;
      /** The inference endpoint its harness runs on, with `model` one of its models. Refused (thrown) when the
       *  endpoint is not approved, the provider is not one of the four, or the model is not listed. */
      endpointId?: string;
      /** Its own trace switch, off by default. */
      traces?: boolean;
    }) => Promise<AgentStatus & { ptyId: string }>;
    update: (params: {
      id: string;
      projectPath?: string;
      skills?: string[];
      secondaryProjectPath?: string | null;
      permissionMode?: 'plan' | 'normal' | 'auto' | 'bypass';
      effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
      name?: string;
      character?: AgentCharacter;
      model?: string | null;
      provider?: AgentProvider;
      localModel?: string | null;
      savedPrompt?: string | null;
      obsidianVaultPaths?: string[];
      worktree?: WorktreeConfig;
      /** The Orchestrator toggle: 'orchestrator' takes the role from the
       *  project's current one, which becomes a worker; both CLIs restart. */
      role?: 'orchestrator' | 'worker';
      /** @deprecated Send `role`. Read only when `role` is absent. */
      orchestratorMode?: boolean;
      cliPath?: string | null;
      /** The inference endpoint its harness runs on, or null for none: validated with the provider and model. A
       *  change of endpoint, model or traces on an endpoint ends the agent's terminal (a new one carries the new
       *  session). */
      endpointId?: string | null;
      traces?: boolean;
    }) => Promise<{ success: boolean; error?: string; agent?: AgentStatus }>;
    /** `{ success: false, cliRunning: true }` when a CLI still runs in the agent's terminal: nothing was typed. */
    /** `code: 'no_terminal'` when the machine had no terminal left: `error` says how many of how many and what frees one, and the agent reads 'error' with it (asleep, it stays asleep with it). */
    start: (params: { id: string; prompt: string; options?: { model?: string; resume?: boolean; provider?: AgentProvider; localModel?: string } }) => Promise<{ success: boolean; cliRunning?: boolean; error?: string; code?: 'no_terminal' }>;
    get: (id: string) => Promise<AgentStatus | null>;
    list: () => Promise<AgentStatus[]>;
    /** Ends the agent's terminal and everything its CLI started; the agent reads `stopped`, by "you". */
    stop: (id: string, reason?: string) => Promise<{ success: boolean }>;
    /** savedTo: the wip/ branch its uncommitted work was saved on. worktreeKept: why its worktree was not removed (the save failed, or it holds what no commit keeps). processes: what it started outside its terminal, ended and kept, as a stop says it. */
    remove: (id: string) => Promise<{ success: boolean; savedTo?: string; worktreeKept?: string; processes?: { ended: string[]; kept: string[]; containers: string[] } }>;
    /** Answers the permission question the state mod asked Tars for this agent (AgentStatus.permissionAsk): allow or deny decide the call, ask shows it in the terminal's dialog. False when there was none. */
    /**
     * `fingerprint`: the one the window read (permissionAsk.fingerprint, or permissionQuestion's). Required for every
     * allow; a deny or an ask may come without it. Refused, the answer says why (`code`, and `error` in words).
     */
    answerPermission: (id: string, decision: 'allow' | 'deny' | 'ask', reason?: string, fingerprint?: string) => Promise<{ success: true } | { success: false; code: PermissionRefusal; error: string }>;
    /** The question Tars holds for the agent, whole: every field, its line and the fingerprint an allow names. */
    permissionQuestion: (id: string) => Promise<{ success: true; question: PermissionQuestionWhole } | { success: false; error: string }>;
    /** Into the agent's terminal. Asleep, a key wakes it (`woke: true`); a lone Esc or Ctrl+C, a mouse or focus report does nothing. */
    sendInput: (params: { id: string; input: string }) => Promise<{ success: boolean; woke?: boolean; error?: string }>;
    /** An asleep agent's CLI started on its own conversation, nothing typed; refused for one that is not asleep. */
    wake: (id: string) => Promise<{ success: boolean; error?: string }>;
    /**
     * A task kept for the agent's next fresh start (2.0.7): typed once as that start's prompt (before the start's own,
     * if any), then cleared; never kept as its role (savedPrompt). Empty or null clears it. Refused: an agent that is
     * not there, a task that is not text, past 20,000 characters.
     */
    setFirstTask: (params: { id: string; task: string | null }) => Promise<{ success: true } | { success: false; error: string }>;
    /**
     * The agent's inbox (electron/services/agent-inbox.ts): every message Tars handed it with a sender, oldest first,
     * with how it went (waiting, held by a dialog or the field, typed, or dropped, withdrawn, refused) and each read,
     * with the session that made it. The window's listing: it marks nothing read. An unknown id: an empty list.
     */
    inbox: (id: string) => Promise<AgentInboxEntry[]>;
    resize: (params: { id: string; cols: number; rows: number }) => Promise<{ success: boolean }>;
    setSecondaryProject: (params: { id: string; secondaryProjectPath: string | null }) => Promise<{ success: boolean; error?: string; agent?: AgentStatus }>;
    onOutput: (callback: (event: AgentEvent) => void) => () => void;
    onError: (callback: (event: AgentEvent) => void) => () => void;
    onComplete: (callback: (event: AgentEvent) => void) => () => void;
    onToolUse: (callback: (event: AgentEvent) => void) => () => void;
    queue: (agentId: string) => Promise<AgentQueueView | { error: 'not_found'; reason: string }>;
    onQueue: (callback: (view: AgentQueueView) => void) => () => void;
    /** The banner's stop: that task only. In hand, its turn ends and the session stays; waiting, it leaves the line. */
    stopTask: (agentId: string, ref: string) => Promise<{ success: boolean; stopped?: 'turn' | 'queued'; error?: string }>;
    /** Pushed whenever an agent's task in hand or its line changes. */
    onTask: (callback: (event: AgentTaskBanner & { agentId: string }) => void) => () => void;
    onStatus?: (callback: (event: { type: string; agentId: string; status: string; timestamp: string; waitingReason?: string; permissionAsk?: AgentStatus['permissionAsk'] | null }) => void) => () => void;
    onTick?: (callback: (agents: AgentTickItem[]) => void) => () => void;
    /** What is waiting right now, for a panel that opened after the wait
     *  began: the event below only reaches a window already listening. An
     *  agent absent from the list is holding nothing. */
    messagesWaiting?: () => Promise<{ success: boolean; waiting: AgentMessageWaiting[] }>;
    /** A message that cannot go into this agent's terminal yet, because
     *  somebody is typing in it or has left something in it that Tars cannot
     *  put back as it was. Pushed on every change, `waiting: 0` when it is
     *  over. Mirror of `agent:message-waiting` in electron/preload.ts. */
    onMessageWaiting?: (callback: (waiting: AgentMessageWaiting) => void) => () => void;
    /** Restart the agent's CLI now, continuing its conversation under a new
     *  session id, whatever it is doing. A stop then a start begins a new
     *  conversation instead. Mirror of `agent:restart`. */
    restart?: (id: string) => Promise<{ success: boolean; error?: string }>;
    /** The restarts waiting right now, for a window that opened after the
     *  wait began. An agent absent from the list has none waiting. */
    pendingRestarts?: () => Promise<{ success: boolean; pending: AgentPendingRestart[] }>;
    /** Pushed when an agent's restart starts waiting, waits on something
     *  else, or stops waiting (`pending: null`). Mirror of
     *  `agent:restart-pending` in electron/preload.ts. */
    onRestartPending?: (callback: (event: {
      agentId: string;
      pending: Omit<AgentPendingRestart, 'agentId'> | null;
    }) => void) => () => void;
  };

  // Skills management
  /** An agent's queue (2.0.5, lot 2): read in order, paused, resumed, an item moved (to the head, or before another) or cancelled. */
  agentQueue: {
    get: (agentId: string) => Promise<AgentQueue | { error: 'not_found' }>;
    pause: (agentId: string, reason?: string) => Promise<AgentQueueAnswer>;
    resume: (agentId: string) => Promise<AgentQueueAnswer>;
    move: (ref: string, before?: string) => Promise<AgentQueueAnswer>;
    /** `already_started` when its turn was taken, or it was typed in, before the cancel came. */
    cancel: (ref: string) => Promise<AgentQueueAnswer>;
    /** Everything that waits, taken back, each sender told; a pause stays as it was. */
    drop: (agentId: string) => Promise<AgentQueueAnswer & { dropped?: number }>;
    /** Each change of a queue (queued, moved, cancelled, dropped, paused, resumed, gone in), with the queue as it now reads. */
    onChanged: (callback: (view: AgentQueue) => void) => () => void;
  };
  skill: {
    install: (repo: string) => Promise<{ success: boolean; output?: string; message?: string }>;
    installStart: (params: { repo: string; cols?: number; rows?: number }) => Promise<{ id: string; repo: string }>;
    installWrite: (params: { id: string; data: string }) => Promise<{ success: boolean }>;
    installResize: (params: { id: string; cols: number; rows: number }) => Promise<{ success: boolean }>;
    installKill: (params: { id: string }) => Promise<{ success: boolean }>;
    listInstalled: () => Promise<string[]>;
    listInstalledAll: () => Promise<Record<string, string[]>>;
    linkToProvider: (params: { skillName: string; providerId: string }) => Promise<{ success: boolean; error?: string }>;
    /** The last skills.sh listing, at once, refreshed behind it when older than an hour; only the first ever call waits on the network. `fetchedAt` is when it was fetched (ms). */
    fetchMarketplace: () => Promise<{ skills: Array<{ rank: number; name: string; repo: string; installs: string; installsNum: number }> | null; fetchedAt?: number }>;
    onPtyData: (callback: (event: { id: string; data: string }) => void) => () => void;
    onPtyExit: (callback: (event: { id: string; exitCode: number }) => void) => () => void;
    onInstallOutput: (callback: (event: SkillInstallOutputEvent) => void) => () => void;
  };

  // Several Claude subscriptions (Settings). See ClaudeAccountsView.
  claudeAccounts?: {
    /** Answers at once; accounts never checked are asked about behind it, then onChanged. */
    list: () => Promise<ClaudeAccountsResult<ClaudeAccountsView>>;
    setEnabled: (enabled: boolean) => Promise<ClaudeAccountsResult<ClaudeAccountsView>>;
    setThresholds: (params: { fiveHour: number; weekly: number }) => Promise<ClaudeAccountsResult<ClaudeAccountsView>>;
    /** Creates the account's folder, signed out. Sign it in with loginStart. */
    add: (params: { label: string }) => Promise<ClaudeAccountsResult<{ account: ClaudeAccountState }>>;
    rename: (params: { id: ClaudeAccountId; label: string }) => Promise<ClaudeAccountsResult<ClaudeAccountsView>>;
    setAccountEnabled: (params: { id: ClaudeAccountId; enabled: boolean }) => Promise<ClaudeAccountsResult<ClaudeAccountsView>>;
    /** Every account id once, 'default' included, in the new order. */
    reorder: (ids: ClaudeAccountId[]) => Promise<ClaudeAccountsResult<ClaudeAccountsView>>;
    /** Signs out through Claude Code, then trashes the folder. Not 'default'. */
    remove: (id: ClaudeAccountId) => Promise<ClaudeAccountsResult<ClaudeAccountsView>>;
    /** Asks Claude Code again, about one account or all. */
    refresh: (id?: ClaudeAccountId) => Promise<ClaudeAccountsResult<ClaudeAccountsView>>;
    /** A terminal running `claude auth login --claudeai` for that account. */
    loginStart: (params: { id: ClaudeAccountId; cols?: number; rows?: number }) => Promise<ClaudeAccountsResult<{ ptyId: string }>>;
    loginWrite: (params: { ptyId: string; data: string }) => Promise<ClaudeAccountsResult>;
    loginResize: (params: { ptyId: string; cols: number; rows: number }) => Promise<ClaudeAccountsResult>;
    loginKill: (params: { ptyId: string }) => Promise<ClaudeAccountsResult>;
    onLoginData: (callback: (event: { ptyId: string; data: string }) => void) => () => void;
    /** The account is checked again after this; onChanged follows. */
    onLoginExit: (callback: (event: { ptyId: string; exitCode: number }) => void) => () => void;
    onChanged: (callback: (view: ClaudeAccountsView) => void) => () => void;
    /** An agent's account or pin changed, from any window or from main. */
    onAgentChanged: (callback: (event: ClaudeAccountAgentChange) => void) => () => void;
    /** Tars moved an agent to another account on its own (onAgentChanged follows with the new account). */
    onAgentMoved: (callback: (event: ClaudeAccountMove) => void) => () => void;
    /** Holds an agent to an account, or null for automatic. Pushed to every window by onAgentChanged. */
    setAgentAccount: (params: { agentId: string; accountId: ClaudeAccountId | null }) => Promise<ClaudeAccountsResult>;
  };

  // Plugin management (with in-app terminal)
  plugin?: {
    installStart: (params: { command: string; cols?: number; rows?: number }) => Promise<{ id: string; command: string }>;
    installWrite: (params: { id: string; data: string }) => Promise<{ success: boolean }>;
    installResize: (params: { id: string; cols: number; rows: number }) => Promise<{ success: boolean }>;
    installKill: (params: { id: string }) => Promise<{ success: boolean }>;
    onPtyData: (callback: (event: { id: string; data: string }) => void) => () => void;
    onPtyExit: (callback: (event: { id: string; exitCode: number }) => void) => () => void;
  };

  // File system
  fs: {
    listProjects: () => Promise<{ path: string; name: string; lastModified?: string; custom?: boolean }[]>;
    readTextFile: (filePath: string) => Promise<{ content: string; error?: string }>;
    writeTextFile: (params: { filePath: string; content: string }) => Promise<{ success: boolean; error?: string }>;
    readProjectFiles: (params: { paths: string[]; relative: string[] }) => Promise<{ files: Record<string, string> }>;
    addCustomProject: (projectPath: string) => Promise<{ success: boolean; projects?: string[]; error?: string }>;
    removeCustomProject: (projectPath: string) => Promise<{ success: boolean; projects?: string[]; error?: string }>;
  };

  // Claude data
  claude: {
    getData: () => Promise<{
      settings: unknown;
      stats: unknown;
      projects: unknown[];
      plugins: unknown[];
      skills: Array<{ name: string; source: 'project' | 'user' | 'plugin'; path: string; description?: string; projectName?: string }>;
      history: Array<{ display: string; timestamp: number; project?: string }>;
      activeSessions: string[];
      rateLimits: {
        five_hour?: { used_percentage: number; resets_at: number };
        seven_day?: { used_percentage: number; resets_at: number };
      } | null;
      /**
       * Every Claude account in use, in the order of Settings, with its own 5 h
       * and weekly counters: one pair of bars each. Empty while the accounts
       * option is off, when rateLimits (account 1's) is the only pair. A window
       * is null when nothing reported it or its reset has passed; resetsAt in
       * epoch seconds, updatedAt in epoch ms.
       */
      accountRateLimits: Array<{
        accountId: string;
        label: string;
        fiveHour: { usedPercentage: number; resetsAt: number } | null;
        sevenDay: { usedPercentage: number; resetsAt: number } | null;
        /** Per-model weeklies ("Fable"), read through Claude Code's get_usage; absent when none was read. */
        models?: Array<{ name: string; usedPercentage: number; resetsAt: number }>;
        updatedAt: number | null;
      }>;
      tokenStats: {
        totalInputTokens: number;
        totalOutputTokens: number;
        totalCostUsd: number;
        extraCostUsd: number;
        sessionCount: number;
        modelTokens?: Record<string, { in: number; out: number }>;
        dailyCosts?: Record<string, { cost: number; extraCost: number }>;
      } | null;
    } | null>;
  };

  // Settings
  settings: {
    get: () => Promise<{
      enabledPlugins: Record<string, boolean>;
      env: Record<string, string>;
      hooks: Record<string, unknown>;
      includeCoAuthoredBy: boolean;
      permissions: { allow: string[]; deny: string[] };
    } | null>;
    save: (settings: {
      enabledPlugins?: Record<string, boolean>;
      env?: Record<string, string>;
      hooks?: Record<string, unknown>;
      includeCoAuthoredBy?: boolean;
      permissions?: { allow: string[]; deny: string[] };
    }) => Promise<{ success: boolean; error?: string }>;
    getInfo: () => Promise<{
      claudeVersion: string;
      configPath: string;
      settingsPath: string;
      platform: string;
      arch: string;
      nodeVersion: string;
      electronVersion: string;
    } | null>;
  };

  // App settings (notifications, etc.)
  app?: {
    getVersion: () => Promise<{ version: string }>;
    /** The data folder this run uses; `notice` when two folders stood at ~/.tars and ~/.dorothy, for the window to say. */
    dataDir: () => Promise<{ dir: string; did: 'moved' | 'already' | 'kept-old' | 'both' | 'none'; notice?: string }>;
  };

  /**
   * Spend from Tars's own ledger, ~/.tars/usage-ledger.jsonl, and nothing
   * else: one record per ACP turn, any provider. The Claude transcripts are not
   * in it; they come through `claude.getData`. A `claude` row here is a turn
   * the transcripts count as well, since the Claude ACP adapter runs the claude
   * binary, which writes its own transcript.
   */
  usage?: {
    byProvider: (sinceDays?: number) => Promise<{
      /** Per provider, over the last `sinceDays` 24-hour periods back from now, or all of the file. */
      providers: Array<{
        provider: string;
        inputTokens: number;
        outputTokens: number;
        costUSD: number;
        turns: number;
        models: string[];
        measured: boolean;
      }>;
      /** Cost per local day, every provider merged, over `sinceDays` (default 30). */
      dailyCost: Record<string, number>;
      /** Every turn the file holds, per local day, provider and model, whatever `sinceDays` says. */
      daily: Array<{
        /** Local `YYYY-MM-DD`, the same key as the transcripts' days. */
        date: string;
        provider: string;
        model: string | null;
        inputTokens: number;
        outputTokens: number;
        cachedReadTokens: number;
        cachedWriteTokens: number;
        /** As recorded: the agent's own figure, or the catalogue's at record time. */
        costUSD: number;
        turns: number;
      }>;
      /** The first local day still in the file, which is trimmed past 20 000 lines; null when it is empty. */
      oldest: string | null;
      /**
       * The turns of the last 48 hours, per hour, provider and model: a rolling 24 hours is the hours past now minus a day.
       * Its `claude` rows are Claude's ACP turns, which the transcripts already count: skip them, as `usageRows` does
       * for the days, or those turns count twice in the last 24 hours.
       */
      hourly: Array<{
        /** When the hour starts, in milliseconds since the epoch. */
        hour: number;
        provider: string;
        model: string | null;
        inputTokens: number;
        outputTokens: number;
        cachedReadTokens: number;
        cachedWriteTokens: number;
        costUSD: number;
        turns: number;
      }>;
    }>;
    /**
     * What each task cost (PLAN-1.9.3.md, item 2). A task runs from the turn that starts it to the rest that ends
     * it, in one agent; work handed on from it to other agents is a task of their own, under it. Priced from the
     * transcripts when asked, the way the rest of the page prices them; an ACP run at what it reported.
     */
    tasks: (query?: {
      /**
       * An exact start, ms since the epoch: the tasks started from it, the averages over those alone. What a page whose
       * window starts at a local midnight or at an hour asks for; before `sinceDays` when both are given.
       */
      since?: number;
      /** The last `sinceDays` 24-hour periods back from now; all of the file without it. */
      sinceDays?: number;
      projectPath?: string;
      agentId?: string;
    }) => Promise<TaskReport>;
  };

  /** Search across every agent's output at once. */
  logs?: {
    search: (query: string, opts?: { agentIds?: string[]; projectPath?: string; limit?: number }) =>
      Promise<{ lines: LogLine[]; scannedAgents: number; truncated: boolean }>;
    tail: (agentId: string, lines?: number) => Promise<{ lines: string[]; agentName: string }>;
    fleet: () => Promise<{ agents: FleetEntry[] }>;
  };

  /** Browsing a project without a shell: walked and read directly. */
  project?: {
    listFiles: (root: string, maxDepth?: number) =>
      Promise<{ success: boolean; files?: string[]; error?: string }>;
    searchFiles: (root: string, query: string) =>
      Promise<{ success: boolean; files?: string[]; error?: string }>;
    searchContent: (root: string, query: string) =>
      Promise<{ success: boolean; hits?: { path: string; line: number; text: string }[]; error?: string }>;
    // The first run (2.0.7), for one of Tars's projects only.
    /**
     * `git init` on `main`, its files added (its own .gitignore applies) and a first commit, allowed empty. When the
     * user set no git identity, that commit alone is signed "Tars" (`identity: 'tars'`), nothing written to a config.
     */
    gitInit: (projectPath: string) => Promise<
      | { success: true; branch: string; commit: string; files: number; identity: 'yours' | 'tars' }
      | { success: false; error: string; code: 'not-a-project' | 'already-a-repository' | 'git-missing' | 'failed' }
    >;
    /**
     * What PR delivery lacks, in the order the user fixes it (`missing`): git, the repository, its first commit, a
     * remote (origin first; `github` is its owner/repo on GitHub, which gh needs), gh installed, gh signed in.
     */
    readiness: (projectPath: string) => Promise<
      | {
          success: true;
          projectPath: string;
          git: { installed: boolean; repository: boolean; hasCommit: boolean; branch: string | null };
          remote: { name: string; url: string; github: string | null } | null;
          gh: { installed: boolean; signedIn: boolean | null; account: string | null; error: string | null };
          missing: Array<'git' | 'repository' | 'commit' | 'remote' | 'gh' | 'gh-sign-in'>;
        }
      | { success: false; error: string; code: 'not-a-project' }
    >;
  };

  /** What an agent changed: per-file stats plus the actual patch. */
  review?: {
    /** `listOnly`: the files and counts, with `patch` empty; read each file's patch with `file`. */
    diff: (repoPath: string, baseBranch?: string, opts?: { listOnly?: boolean }) =>
      Promise<{ success: boolean; diff?: ReviewDiff; error?: string }>;
    file: (repoPath: string, file: string, baseBranch?: string) =>
      Promise<{ success: boolean; patch?: string; error?: string }>;
    repo: (repoPath: string) => Promise<{ success: boolean; summary?: RepoSummary; error?: string }>;
    /**
     * A project's repositories (electron/services/review-repositories.ts): its
     * last scan at once (`cached`), and with `refresh`, or never scanned, a
     * scan whose findings come through onRepositoriesEvent under `scanId`.
     * `diff`, `file` and `repo` refuse a path Tars did not find in a project or
     * an agent's folder.
     */
    repositories: (projectPath: string, opts?: { refresh?: boolean }) =>
      Promise<{ scanId?: string; cached?: ReviewProjectSnapshot } | { error: string; code: string }>;
    /** Every repository's name and path and every changed file, every project, no limit: batches through onSearchEvent. */
    search: (query: string) => Promise<{ searchId: string } | { error: string; code: string }>;
    cancel: (id: string) => Promise<{ cancelled: boolean }>;
    onRepositoriesEvent: (callback: (event: ReviewRepositoriesEvent) => void) => () => void;
    onSearchEvent: (callback: (event: ReviewSearchEvent) => void) => () => void;
  };

  /** Federated memory: every source probed for real, searchable from one place. */
  memoryHub?: {
    sources: (projectPath?: string) => Promise<{ sources: MemorySourceStatus[] }>;
    search: (
      query: string,
      opts?: { projectPath?: string; sources?: string[]; limit?: number },
    ) => Promise<{ hits: MemoryHit[]; errors: { source: string; error: string }[] }>;
  };

  /** Live model + price catalogue, refreshed from models.dev. */
  models?: {
    list: (provider: string) => Promise<{ models: CatalogModel[] }>;
    /** The models a CLI offers itself, read from its own settings (Qwen Code: ~/.qwen/settings.json modelProviders); none when it keeps none. */
    ofCli: (provider: string) => Promise<{ models: Array<{ id: string; name: string; description: string }> }>;
    price: (modelId: string, provider?: string) => Promise<{ price: ModelCost | null }>;
    catalogStatus: () => Promise<{ loaded: boolean; fetchedAt: number | null; providers: number; models: number }>;
    refresh: () => Promise<{ loaded: boolean; fetchedAt: number | null; providers: number; models: number }>;
  };

  /**
   * An API key per CLI (2.0.4): set here, kept by Tars, handed to that CLI's
   * agents only, in their terminal's environment, at their next start. The
   * key never comes back: list says whether one is set and where it goes.
   */
  cliKeys?: {
    list: () => Promise<CliKeyState[]>;
    /** `key`: a new key, null or '' to clear it. `envVar`: the variable to use, null for the CLI's own. */
    set: (id: CliKeyId, patch: { key?: string | null; envVar?: string | null }) => Promise<{ success: boolean; error?: string; state?: CliKeyState }>;
  };

  /**
   * A secret of the settings (2.0.4): a bot token, a provider's key, Hermes's
   * gateway token, a memory backend's key, kept by Tars in ~/.tars-private.
   * `value` a new one, null to clear it. Never answers the value: whether it
   * is set. The CLIs' own keys go through cliKeys.
   */
  secrets?: {
    set: (field: string, value: string | null) => Promise<{ success: boolean; error?: string; set?: boolean }>;
  };

  /**
   * The owner's switch "Claude in Chrome acts without asking" (2.0.7, off by default): every claude agent starts with
   * Claude in Chrome's calls under bypass, without the auto mode classifier's review, and Tars allows any Chrome
   * question that still reaches it. Kept in ~/.tars-private, which no agent is handed, and set only here: never through
   * appSettings. Taken by each agent at its next start. SECURITY.md, "Claude in Chrome without asking", says what it
   * opens. `set` takes true or false only; `on` is the switch after the call.
   */
  chromeWithoutAsking?: {
    get: () => Promise<{ on: boolean }>;
    set: (on: boolean) => Promise<{ success: boolean; on: boolean; error?: string }>;
  };

  appSettings?: {
    /**
     * Since 2.0.4 no secret comes back: a secret field is a mask of bullets when
     * it is set and '' when not, and `secretsSet` says which are set. Saving
     * the mask back keeps the key; secrets.set clears one.
     */
    get: () => Promise<{
      secretsSet?: Record<string, boolean>;
      notificationsEnabled: boolean;
      notifyOnWaiting: boolean;
      notifyOnComplete: boolean;
      notifyOnStop: boolean;
      notifyOnError: boolean;
      /** The relay to the user's Telegram through their Hermes: the only way to their Telegram since 2.0.5. */
      hermesRelayEnabled?: boolean;
      /**
       * Set once by the first launch of 2.0.5 that found Tars's own Telegram bot set up: its settings and token are
       * gone. `hadToken`: the owner may revoke that token with BotFather (/revoke). Never cleared.
       */
      telegramBotRetired?: { at: string; hadToken: boolean };
      slackEnabled: boolean;
      slackBotToken: string;
      slackAppToken: string;
      slackSigningSecret: string;
      slackChannelId: string;
      slackAllowedUserIds: string[];
      discordEnabled: boolean;
      discordBotToken: string;
      discordChannelId: string;
      discordAllowedUserIds: string[];
      discordRequireMention: boolean;
      /** Error reports to Sentry, off by default (services/error-reports in main). */
      errorReportsEnabled: boolean;
      /** The error triage (services/error-triage in main): a Sentry token with the event:read scope, and the project whose board gets the tasks. Empty, nothing polls. */
      sentryAuthToken: string;
      sentryTriageProject: string;
      jiraEnabled: boolean;
      jiraDomain: string;
      jiraEmail: string;
      jiraApiToken: string;
      socialDataEnabled: boolean;
      socialDataApiKey: string;
      tasmaniaEnabled: boolean;
      tasmaniaServerPath: string;
      opencodeEnabled?: boolean;
      opencodeDefaultModel?: string;
      openRouterEnabled?: boolean;
      openRouterApiKey?: string;
      deepSeekEnabled?: boolean;
      deepSeekApiKey?: string;
      mimoEnabled?: boolean;
      mimoApiKey?: string;
      moonshotEnabled?: boolean;
      moonshotApiKey?: string;
      qwenEnabled?: boolean;
      qwenApiKey?: string;
      zhipuEnabled?: boolean;
      zhipuApiKey?: string;
      minimaxEnabled?: boolean;
      minimaxApiKey?: string;
      nvidiaEnabled?: boolean;
      nvidiaApiKey?: string;
      nousPortalEnabled?: boolean;
      nousPortalApiKey?: string;
      veniceEnabled?: boolean;
      veniceApiKey?: string;
      ollamaBaseUrl?: string;
      ollamaCloudEnabled?: boolean;
      ollamaCloudApiKey?: string;
      customOpenAIEnabled?: boolean;
      customOpenAIBaseUrl?: string;
      customOpenAIApiKey?: string;
      customOpenAIModel?: string;
      notificationSounds?: {
        waiting?: string;
        complete?: string;
        stop?: string;
        error?: string;
      };
      terminalFontSize?: number;
      /** Resume idle agents once at launch (not on navigation). */
      autoStartAgentsOnLaunch?: boolean;
      /** The 2.0 interface. Off unless chosen; `get` always answers a boolean. */
      newInterface: boolean;
      /** A project's chats may read one another (chat_list, chat_read), at each runner's next launch. Off unless chosen; `get` always answers a boolean. */
      chatsReadEachOther: boolean;
      terminalTheme?: 'dark' | 'light';
      statusLineEnabled?: boolean;
      hermesGatewayUrl?: string;
      hermesGatewayToken?: string;
      memoryGbrainEnabled?: boolean;
      memoryGbrainMcpUrl?: string;
      memoryGbrainAuthToken?: string;
      memoryHonchoEnabled?: boolean;
      memoryHonchoMcpUrl?: string;
      memoryHonchoApiKey?: string;
      memoryHonchoWorkspaceId?: string;
      favoriteProjects?: string[];
      hiddenProjects?: string[];
      defaultProjectPath?: string;
      /** Monthly ceiling per provider, in dollars. Set on the Usage page. */
      providerBudgets?: Record<string, number>;
  cliPaths?: {
        amp: string;
        claude: string;
        codex: string;
        gemini: string;
        grok: string;
        opencode: string;
        pi: string;
        gws: string;
        gcloud: string;
        gh: string;
        node: string;
        minimax: string;
        additionalPaths: string[];
      };
    }>;
    save: (settings: {
      notificationsEnabled?: boolean;
      notifyOnWaiting?: boolean;
      notifyOnComplete?: boolean;
      notifyOnStop?: boolean;
      notifyOnError?: boolean;
      hermesRelayEnabled?: boolean;
      slackEnabled?: boolean;
      slackBotToken?: string;
      slackAppToken?: string;
      slackSigningSecret?: string;
      slackChannelId?: string;
      slackAllowedUserIds?: string[];
      discordEnabled?: boolean;
      discordBotToken?: string;
      discordChannelId?: string;
      discordAllowedUserIds?: string[];
      discordRequireMention?: boolean;
      errorReportsEnabled?: boolean;
      keepAwake?: 'while-working' | 'always' | 'never';
      sentryAuthToken?: string;
      sentryTriageProject?: string;
      jiraEnabled?: boolean;
      jiraDomain?: string;
      jiraEmail?: string;
      jiraApiToken?: string;
      socialDataEnabled?: boolean;
      socialDataApiKey?: string;
      tasmaniaEnabled?: boolean;
      tasmaniaServerPath?: string;
      notificationSounds?: {
        waiting?: string;
        complete?: string;
        stop?: string;
        error?: string;
      };
      terminalFontSize?: number;
      /** Resume idle agents once at launch (not on navigation). */
      autoStartAgentsOnLaunch?: boolean;
      /** The 2.0 interface. Off unless chosen; `get` always answers a boolean. */
      newInterface?: boolean;
      /** A project's chats may read one another (chat_list, chat_read), at each runner's next launch. */
      chatsReadEachOther?: boolean;
      terminalTheme?: 'dark' | 'light';
      statusLineEnabled?: boolean;
      hermesGatewayUrl?: string;
      hermesGatewayToken?: string;
      memoryGbrainEnabled?: boolean;
      memoryGbrainMcpUrl?: string;
      memoryGbrainAuthToken?: string;
      memoryHonchoEnabled?: boolean;
      memoryHonchoMcpUrl?: string;
      memoryHonchoApiKey?: string;
      memoryHonchoWorkspaceId?: string;
      veniceEnabled?: boolean;
      veniceApiKey?: string;
      ollamaBaseUrl?: string;
      ollamaCloudEnabled?: boolean;
      ollamaCloudApiKey?: string;
      customOpenAIEnabled?: boolean;
      customOpenAIBaseUrl?: string;
      customOpenAIApiKey?: string;
      customOpenAIModel?: string;
      favoriteProjects?: string[];
      hiddenProjects?: string[];
      defaultProjectPath?: string;
      providerBudgets?: Record<string, number>;
      cliPaths?: {
        amp: string;
        claude: string;
        codex: string;
        gemini: string;
        grok: string;
        opencode: string;
        pi: string;
        gws: string;
        gcloud: string;
        gh: string;
        node: string;
        minimax: string;
        additionalPaths: string[];
      };
    }) => Promise<{ success: boolean; error?: string }>;
    onUpdated?: (callback: (settings: unknown) => void) => () => void;
  };

  // Ollama (local LLM server): no API key, just a reachability check against
  // its native Anthropic-compatible endpoint (Ollama v0.14+).
  ollama?: {
    test: () => Promise<{ reachable: boolean }>;
  };

  // Slack bot
  slack?: {
    test: () => Promise<{ success: boolean; botName?: string; error?: string }>;
    sendTest: () => Promise<{ success: boolean; error?: string }>;
  };

  // Discord bot
  discord?: {
    /** Asks Discord who the saved token is: the bot's name, and the link that invites it to a server. */
    test: () => Promise<{ success: boolean; botName?: string; inviteUrl?: string; error?: string }>;
    /** Posts a test message to the channel the bot detected. */
    sendTest: () => Promise<{ success: boolean; error?: string }>;
    /** The link that invites the bot, made in main from a token as it is typed; null when it holds no bot id. */
    inviteUrl: (token: string) => Promise<string | null>;
  };

  // JIRA
  jira?: {
    test: () => Promise<{ success: boolean; displayName?: string; email?: string; error?: string }>;
  };

  // SocialData (Twitter/X)
  socialData?: {
    test: () => Promise<{ success: boolean; error?: string }>;
  };

  // X API (posting)
  xApi?: {
    test: () => Promise<{ success: boolean; username?: string; error?: string }>;
  };

  // Google Workspace (gws CLI)
  gws?: {
    detect: () => Promise<string>;
    detectGcloud: () => Promise<string>;
    authStatus: () => Promise<{
      authenticated: boolean;
      user: string | null;
      tokenValid: boolean;
      scopes: string[];
      authMethod: string;
      services: Record<string, 'none' | 'read' | 'write'>;
    }>;
    setup: () => Promise<{ success: boolean; error?: string }>;
    remove: () => Promise<{ success: boolean; error?: string }>;
    getMcpStatus: () => Promise<{ configured: boolean; error?: string }>;
    listSkills: () => Promise<string[]>;
  };

  // Tasmania (Local LLM)
  tasmania?: {
    test: () => Promise<{ success: boolean; serverExists: boolean; apiReachable: boolean; error?: string }>;
    getStatus: () => Promise<{
      status: 'stopped' | 'starting' | 'running' | 'error';
      backend: string | null;
      port: number | null;
      modelName: string | null;
      modelPath: string | null;
      endpoint: string | null;
      startedAt: number | null;
      error?: string;
    }>;
    getModels: () => Promise<{
      models: Array<{
        name: string;
        filename: string;
        path: string;
        sizeBytes: number;
        repo: string | null;
        quantization: string | null;
        parameters: string | null;
        architecture: string | null;
      }>;
      error?: string;
    }>;
    loadModel: (modelPath: string) => Promise<{ success: boolean; error?: string }>;
    stopModel: () => Promise<{ success: boolean; error?: string }>;
    getMcpStatus: () => Promise<{ configured: boolean; error?: string }>;
    setup: () => Promise<{ success: boolean; error?: string }>;
    remove: () => Promise<{ success: boolean; error?: string }>;
  };

  // Dialogs
  dialog: {
    openFolder: () => Promise<string | null>;
    openFiles: () => Promise<string[]>;
    openAudio: () => Promise<string | null>;
  };

  // Shell operations
  shell: {
    /**
     * Open Terminal.app in a directory.
     *
     * No `command`: the handler used to paste one into an AppleScript literal
     * and run it, and nothing supplied it. Declaring the parameter here is what
     * kept the dead call sites type-checking, so the signature stays as narrow
     * as the channel.
     */
    openTerminal: (params: { cwd: string }) => Promise<{ success: boolean; error?: string }>;
    /** A CLI's --version, run through execFile with an argv array. */
    version: (binary: string) => Promise<{ success: boolean; output?: string; error?: string }>;
    /** The current branch of a repository. */
    branch: (cwd: string) => Promise<{ success: boolean; output?: string; error?: string }>;
    /** Reveal a path in Finder, through Electron's own shell API. */
    reveal: (path: string) => Promise<{ success: boolean; error?: string }>;
    // Quick terminal PTY
    startPty?: (params: { cwd?: string; cols?: number; rows?: number }) => Promise<string>;
    writePty?: (params: { ptyId: string; data: string }) => Promise<{ success: boolean }>;
    resizePty?: (params: { ptyId: string; cols: number; rows: number }) => Promise<{ success: boolean }>;
    killPty?: (params: { ptyId: string }) => Promise<{ success: boolean }>;
    onPtyOutput?: (callback: (event: { ptyId: string; data: string }) => void) => () => void;
    onPtyExit?: (callback: (event: { ptyId: string; exitCode: number }) => void) => () => void;
  };

  // Orchestrator (Super Agent) management
  orchestrator?: {
    getStatus: () => Promise<{
      configured: boolean;
      orchestratorPath?: string;
      orchestratorExists?: boolean;
      currentConfig?: unknown;
      reason?: string;
      error?: string;
    }>;
    setup: () => Promise<{
      success: boolean;
      path?: string;
      error?: string;
    }>;
    remove: () => Promise<{
      success: boolean;
      error?: string;
    }>;
  };

  // Custom MCP server config
  mcp?: {
    list: (params: { provider: string }) => Promise<{
      servers: Array<{ name: string; command: string; args: string[]; env: Record<string, string> }>;
      error?: string;
    }>;
    update: (params: {
      provider: string;
      name: string;
      command: string;
      args: string[];
      env: Record<string, string>;
    }) => Promise<{ success: boolean; error?: string }>;
    delete: (params: { provider: string; name: string }) => Promise<{ success: boolean; error?: string }>;
  };

  // CLI paths management
  cliPaths?: {
    /** The last detection, cached in main for the app run and the saved paths; `refresh: true` looks again (a login shell and a probe of every CLI). */
    detect: (options?: { refresh?: boolean }) => Promise<{
      amp: string;
      claude: string;
      codex: string;
      gemini: string;
      grok: string;
      qwencode: string;
      opencode: string;
      pi: string;
      gws: string;
      gcloud: string;
      gh: string;
      node: string;
      minimax: string;
    }>;
    get: () => Promise<{
      amp: string;
      claude: string;
      codex: string;
      gemini: string;
      grok: string;
      qwencode: string;
      opencode: string;
      pi: string;
      gws: string;
      gcloud: string;
      gh: string;
      node: string;
      minimax: string;
      additionalPaths: string[];
    }>;
    save: (paths: {
      amp: string;
      claude: string;
      codex: string;
      gemini: string;
      grok: string;
      qwencode: string;
      opencode: string;
      pi: string;
      gws: string;
      gcloud: string;
      gh: string;
      node: string;
      minimax: string;
      additionalPaths: string[];
    }) => Promise<{ success: boolean; error?: string }>;
  };

  /**
   * The heavy-run slot for the whole machine (electron/services/heavy-slot.ts): test suites, builds, dev servers,
   * Docker and simulators of every project's agents take it in turn. A lease is held by a live process and goes when
   * it ends; the queue is a release gate, then ordinary work, then background work, then arrival.
   */
  heavySlot?: {
    status: () => Promise<HeavySlotStatus>;
    /**
     * The owner gives a lease or an ask back, by its ticket's id: false when there is none. Its holder and its
     * project's orchestrator are told, and the give-back is among the day's alerts. A lease taken with heavy_slot_take
     * goes back by itself when its agent's turn ends.
     */
    giveBack: (ticketId: string) => Promise<boolean>;
    onChanged: (callback: (status: HeavySlotStatus) => void) => () => void;
    /** Said during a run: free disk at 10, 6 and 3 GB, fast swap growth; and a lease given back without its holder. Tars never stops the run. */
    onAlert: (callback: (alert: HeavySlotStatus['alerts'][number]) => void) => () => void;
  };
  // Vault
  vault?: {
    /**
     * Each project's folder, ~/.tars/project-files/<key>: what its agents
     * produce, every folder of it (electron/services/vault-project-files.ts).
     * A file is named by its folder's key, a place and a name, never a path;
     * every failure is `{ error, code }`, with `errno` when the system said
     * why. Codes of a place: invalid_place, heavy, link, not_folder,
     * no_folder, unreadable.
     */
    projectFolders: () => Promise<{ folders: VaultProjectFolder[] }>;
    projectFiles: (params: { key: string; sub: VaultSubfolder }) => Promise<{ files: VaultProjectFileEntry[]; more?: number } | VaultFailure>;
    /** One level of a folder, 200 entries from `offset` unless `limit` says (1,000 at most). */
    projectPlace: (params: { key: string; place: string[]; offset?: number; limit?: number }) => Promise<VaultPlaceList | VaultFailure>;
    /** The text whole up to 1 MB (editable), its first 200 KB past that (truncated, read only), none for a file that is not text. */
    readProjectFile: (params: VaultPlace & { key: string; name: string }) => Promise<VaultProjectFileRead | VaultFailure>;
    /** Written unless it changed on disk since `mtimeSeen` (null for a new file): then `changed`, with its time, and nothing written. */
    writeProjectFile: (params: VaultPlace & { key: string; name: string; text: string; mtimeSeen: number | null }) =>
      Promise<{ ok: true; mtimeMs: number } | { changed: true; mtimeMs: number | null } | VaultFailure>;
    /** With a name, shows the file in its folder; without, opens the folder. */
    showProjectFile: (params: VaultPlace & { key: string; name?: string }) => Promise<{ success: true } | VaultFailure>;
    /** The folder something changed in (its parent's counts may have moved too); `sub` when it is in reports/ or tools/. */
    onProjectFilesChanged: (callback: (event: { key: string; place: string[]; sub?: VaultSubfolder }) => void) => () => void;
    listDocuments: (params?: { folder_id?: string; tags?: string[] }) => Promise<{ documents: VaultDocumentElectron[]; error?: string }>;
    getDocument: (id: string) => Promise<{ document?: VaultDocumentElectron; attachments?: VaultAttachmentElectron[]; error?: string }>;
    createDocument: (params: {
      title: string;
      content: string;
      folder_id?: string;
      author: string;
      agent_id?: string;
      tags?: string[];
    }) => Promise<{ success: boolean; document?: VaultDocumentElectron; error?: string }>;
    updateDocument: (params: {
      id: string;
      title?: string;
      content?: string;
      tags?: string[];
      folder_id?: string | null;
    }) => Promise<{ success: boolean; document?: VaultDocumentElectron; error?: string }>;
    deleteDocument: (id: string) => Promise<{ success: boolean; error?: string }>;
    search: (params: { query: string; limit?: number }) => Promise<{ results: VaultDocumentElectron[]; error?: string }>;
    listFolders: () => Promise<{ folders: VaultFolderElectron[]; error?: string }>;
    createFolder: (params: { name: string; parent_id?: string }) => Promise<{ success: boolean; folder?: VaultFolderElectron; error?: string }>;
    deleteFolder: (params: { id: string; recursive?: boolean }) => Promise<{ success: boolean; error?: string }>;
    attachFile: (params: { document_id: string; file_path: string }) => Promise<{ success: boolean; attachment?: VaultAttachmentElectron; error?: string }>;
    onDocumentCreated: (callback: (doc: VaultDocumentElectron) => void) => () => void;
    onDocumentUpdated: (callback: (doc: VaultDocumentElectron) => void) => () => void;
    onDocumentDeleted: (callback: (event: { id: string }) => void) => () => void;
  };

  // Kanban board
  /** The agent bus. Mirror of the `bus` namespace in electron/preload.ts:
   *  its calls, and three pushes so the Chat page never polls. */
  bus?: {
    listRooms: () => Promise<{ rooms: BusRoom[]; error?: string }>;
    getRoom: (
      roomId: string,
      params?: { limit?: number; before?: string },
    ) => Promise<{
      success: boolean;
      room?: BusRoom;
      members?: BusMember[];
      threads?: BusThread[];
      messages?: BusMessage[];
      deliveries?: BusDelivery[];
      error?: string;
    }>;
    postMessage: (params: { roomId: string; text: string; mentions?: string[]; attachments?: string[] }) => Promise<{
      success: boolean;
      messageId?: string;
      threadId?: string;
      deliveries?: BusDelivery[];
      error?: string;
    }>;
    stopThread: (threadId: string) => Promise<{ success: boolean; thread?: BusThread; error?: string }>;
    setMembers: (
      roomId: string,
      memberIds: string[],
    ) => Promise<{ success: boolean; room?: BusRoom; error?: string }>;
    /** Send what is held for an agent that has no end of turn, oldest first.
     *  A human decision: it writes into a session whose state Tars does not
     *  know, which is why nothing does it automatically.
     *
     *  Two things to know before calling it. It writes into whatever session
     *  is live at the moment of the call, not the one the messages were held
     *  for: an agent killed and relaunched since the button was drawn still
     *  receives them, because a person aiming at an agent means the agent and
     *  not a session id. And one release runs at a time per agent: a second
     *  call while one is in flight is refused with a reason rather than
     *  queued, since both would write into the same terminal at once. */
    releaseNotSent: (agentId: string) => Promise<{
      success: boolean;
      deliveries?: BusDelivery[];
      error?: string;
    }>;
    /** Put files where every agent can read them, for a message to come.
     *  `attachments` are then passed by id to postMessage or sendNow. 12 MB a
     *  file; what is refused is named in `error`, the rest staged. */
    stageFiles: (params: {
      roomId: string;
      files: Array<{ name: string; mimeType: string; data: Uint8Array }>;
    }) => Promise<{ success: boolean; attachments: BusAttachment[]; error?: string }>;
    /** Send to one agent now: recorded as postMessage records it; a busy
     *  member that `canInterrupt` gets an Esc first, and the message is typed
     *  once its transcript records the interrupt (5 s at most), through the
     *  draft guard. `interrupted: false` when it was at rest (delivered as any
     *  message), cannot be interrupted, or the interrupt was not confirmed in
     *  time, when it is queued for the turn's end as `deliveries` says.
     *  `error` only when nothing was recorded. */
    sendNow: (params: { roomId: string; agentId: string; text: string; attachments?: string[] }) => Promise<{
      success: boolean;
      messageId?: string;
      threadId?: string;
      interrupted: boolean;
      deliveries?: BusDelivery[];
      error?: string;
    }>;
    onMessage: (callback: (message: BusMessage) => void) => () => void;
    onDelivery: (callback: (delivery: BusDelivery) => void) => () => void;
    onThread: (callback: (thread: BusThread) => void) => () => void;
  };

  // Agent templates
  template?: {
    list: () => Promise<{ templates: AgentTemplate[]; error?: string }>;
    get: (id: string) => Promise<{ template: AgentTemplate | null }>;
    create: (input: AgentTemplateInput) => Promise<{ success: boolean; template?: AgentTemplate; error?: string }>;
    update: (patch: AgentTemplatePatch) => Promise<{ success: boolean; template?: AgentTemplate; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    duplicate: (id: string) => Promise<{ success: boolean; template?: AgentTemplate; error?: string }>;
    export: (ids: string[]) => Promise<{ success: boolean; payload?: TemplateExport; error?: string }>;
    import: (payload: unknown) => Promise<{ success: boolean; imported?: number; skipped?: number; errors?: string[]; templates?: AgentTemplate[]; error?: string }>;
  };

  /** The lessons agents draw from their corrections (electron/services/lessons.ts): the owner's acts, from the window only. */
  lessons?: {
    /**
     * `loadFailure`: the lessons file could not be loaded, and is left as it is: nothing is listed from it, and nothing
     * is recorded or written until it reads. Each call reads it again first (the window's Retry).
     * `correctorsLoadFailure`: the correctors file could not be read, and is left as it is: no corrector is listed or
     * named, and no agent's correction teaches, until it reads.
     */
    list: () => Promise<{
      lessons: LessonEntry[]; refusals: LessonRefusal[]; correctors: Record<string, string[]>; untrusted: number;
      loadFailure?: LessonsLoadFailure; correctorsLoadFailure?: LessonsLoadFailure;
    }>;
    /** A project lesson applies to every project: false for an unknown or withdrawn one. */
    promote: (id: string) => Promise<boolean>;
    /** No longer given; named as withdrawn for 30 days, and to every running agent given it, at once. */
    withdraw: (id: string) => Promise<boolean>;
    /**
     * `suggested`: the project's agents whose name is a reviewer's (Audit, QA, Design Reviewer) that the owner has
     * neither made correctors nor removed: an agent named them, so only his "Make it a corrector" (setCorrectors) binds
     * one. `loadFailure`: the correctors file could not be read (none listed or suggested, none can be named), read again
     * at each call.
     */
    correctors: (projectPath: string) => Promise<{ correctors: string[]; suggested: string[]; loadFailure?: LessonsLoadFailure }>;
    /**
     * The agents whose direct corrections teach in that project. False, and nothing changed, when an id is no agent of
     * that project (one named before its agent left may stay or go), or while the correctors file cannot be read: the
     * list is to be read again.
     */
    setCorrectors: (projectPath: string, ids: string[]) => Promise<boolean>;
    /**
     * What the window shows in the project's inbox chat (no agent receives it): the notices of refusals, the weekly
     * summaries, and `defaultsBound`, once the version's first launch made some of the project's agents correctors
     * (Audit, QA, Design Reviewer, named before it): whom and when, each with the owner's Remove (setCorrectors).
     */
    thread: (projectPath: string) => Promise<{
      notices: LessonRefusal[]; summaries: LessonSummary[];
      defaultsBound?: { at: string; agents: Array<{ id: string; name: string }> };
    }>;
    onNotice: (callback: (notice: LessonNotice) => void) => () => void;
    onSummary: (callback: (summary: LessonSummary) => void) => () => void;
    /** A project's thread changed since it was told (the phone's answer came): read it again. */
    onChanged: (callback: (change: { projectPath: string }) => void) => () => void;
  };

  // Hermes integration (remote scheduler wiring)
  hermes?: {
    getConnection: () => Promise<{ connection: HermesConnection; baseUrl: string; desktopConfigAvailable: boolean }>;
    saveConnection: (connection: HermesConnection) => Promise<{ success: boolean; error?: string }>;
    /** `tokenNotImported`: the connection came without the token Hermes Desktop keeps encrypted, which Tars cannot read. */
    importDesktopConnection: () => Promise<{ success: boolean; connection?: HermesConnection; baseUrl?: string; error?: string; tokenNotImported?: boolean }>;
    /** The relay's state now; `onRelayStatus` hears each change of it. */
    relayStatus: () => Promise<HermesRelayStatus>;
    onRelayStatus: (callback: (status: HermesRelayStatus) => void) => () => void;
    /** Tars's Hermes session now; `onSessionState` hears each change of it. */
    sessionState: () => Promise<HermesSessionState>;
    onSessionState: (callback: (state: HermesSessionState) => void) => () => void;
    testConnection: (connection: HermesConnection) => Promise<{
      success: boolean;
      baseUrl?: string;
      status?: number;
      version?: string;
      gatewayState?: string;
      authRequired?: boolean;
      authFlows?: string[];
      authProviders?: string[];
      needsSignIn?: boolean;
      signedIn?: boolean;
      error?: string;
    }>;
    signIn: (params: { connection: HermesConnection; username: string; password: string; provider?: string }) => Promise<{ success: boolean; version?: string; gatewayState?: string; error?: string }>;
    signOut: (connection: HermesConnection) => Promise<{ success: boolean }>;
    crons: () => Promise<{ success: boolean; jobs?: unknown; error?: string; needsSignIn?: boolean }>;
    cronAction: (params: { action: 'pause' | 'resume' | 'trigger'; jobId: string; profile?: string }) => Promise<{ success: boolean; job?: unknown; error?: string }>;
    cronUpdate: (params: { jobId: string; updates: Record<string, unknown>; profile?: string }) => Promise<{ success: boolean; job?: unknown; error?: string; needsSignIn?: boolean }>;
    cronDelete: (params: { jobId: string; profile?: string }) => Promise<{ success: boolean; error?: string }>;
    kanbanBoard: (params?: { board?: string }) => Promise<{ success: boolean; board?: unknown; error?: string; needsSignIn?: boolean }>;
    kanbanGetTask: (params: { taskId: string }) => Promise<{ success: boolean; detail?: unknown; error?: string; needsSignIn?: boolean }>;
    kanbanCreateTask: (task: Record<string, unknown>) => Promise<{ success: boolean; task?: unknown; error?: string; needsSignIn?: boolean }>;
    kanbanUpdateTask: (params: { taskId: string; patch: Record<string, unknown> }) => Promise<{ success: boolean; task?: unknown; error?: string; needsSignIn?: boolean }>;
    kanbanDeleteTask: (params: { taskId: string }) => Promise<{ success: boolean; error?: string; needsSignIn?: boolean }>;
    kanbanAddComment: (params: { taskId: string; body: string }) => Promise<{ success: boolean; error?: string; needsSignIn?: boolean }>;
    /** The webhook secret, put on the clipboard by the main process (the Audit's L2 on PR 466). */
    copyWebhookSecret: () => Promise<{ copied: boolean }>;
    getConnectionInfo: () => Promise<{
      apiPort: number;
      webhookPath: string;
      webhookLocalUrl: string;
      webhookTailnetUrl?: string;
      /** Whether the webhook secret exists; its value is never answered (copyWebhookSecret), since 2.0.4. */
      apiTokenSet: boolean;
      /** Always empty since 2.0.4: kept for the page that still reads it, until it copies through copyWebhookSecret. */
      apiToken: '';
      tailscale: { installed: boolean; running: boolean; dnsName?: string; ip?: string; serveConfigured: boolean };
      serveCommand: string;
    }>;
    testWebhook: (params: { agentName?: string; agentId?: string; projectPath?: string }) => Promise<{ success: boolean; status?: number; response?: unknown; error?: string }>;
    /**
     * The Hermes gateways Tars takes work from (services/hermes-gateways.ts):
     * each posts to its own route (`path`) with its own secret, and reaches the
     * projects listed, none until the user allows some. `default` is the one
     * Hermes had before 2.0.4, on /api/webhooks/hermes. A secret is only ever
     * handed out by `add`, `secret` and `rotate`.
     */
    gateways: {
      list: () => Promise<{ success: true; gateways: HermesGatewayView[] }>;
      /** Its secret is shown once by the main process, in a dialog of its own; the page never holds it. */
      add: (params: { label: string }) => Promise<{ success: true; gateway: HermesGatewayView; set: true } | { success: false; error: string }>;
      remove: (params: { id: string }) => Promise<{ success: boolean }>;
      /** Copies the gateway's secret to the clipboard, from the main process. */
      copySecret: (params: { id: string }) => Promise<{ success: true; copied: boolean } | { success: false; error: string }>;
      /** The new secret is shown once by the main process, as at add. */
      rotate: (params: { id: string }) => Promise<{ success: true; set: true } | { success: false; error: string }>;
      setProjects: (params: { id: string; projects: string[] }) => Promise<{ success: true; gateway: HermesGatewayView } | { success: false; error: string }>;
    };
    /**
     * Three states, not two: unreachable, reachable but not signed in, and
     * signed in. `success` keeps its old meaning of "nothing more to do",
     * so a caller reading only that stays correct; `needsSignIn` is what
     * separates a gateway that answers from a session that works.
     */
    testGateway: (url: string) => Promise<{
      success: boolean;
      reachable: boolean;
      signedIn: boolean;
      needsSignIn?: boolean;
      status?: number;
      version?: string;
      error?: string;
    }>;
    mcpServers: () => Promise<
      | { success: true; servers: HermesMcpServer[] }
      | { success: false; error: string; needsSignIn?: boolean }
    >;
    memoryProviders: () => Promise<
      | { success: true; active: string; providers: HermesMemoryProvider[]; builtinBytes: number }
      | { success: false; error: string; needsSignIn?: boolean }
    >;
    setMemoryProvider: (provider: string) => Promise<
      { success: true; body?: unknown } | { success: false; error: string; needsSignIn?: boolean }
    >;
  };

  // Team templates (sets of agents deployed onto a project in one click)
  teamTemplate?: {
    list: () => Promise<{ teams: TeamTemplate[]; error?: string }>;
    create: (input: TeamTemplateInput) => Promise<{ success: boolean; team?: TeamTemplate; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; error?: string }>;
  };

  // What a project is offered so that the owner's workflow runs there (electron/services/project-setup.ts): its CI
  // workflow (committed on chore/ci in a worktree, never pushed) and its CLAUDE.md (never over one it has), written
  // only on the owner's yes; and one permission level for its whole team, applied as agent:update applies it.
  projectSetup?: {
    offer: (projectPath: string) => Promise<
      | { success: false; error: string }
      | {
        success: true;
        ci:
          | { state: 'offer'; path: string; content: string; checks: string[]; stack: 'node' | 'python' | 'go' | 'rust' }
          | { state: 'present'; path: string }
          | { state: 'not_a_repository' | 'no_remote' | 'not_github' | 'unknown_stack'; why: string };
        claudeMd: { state: 'offer'; path: string; content: string } | { state: 'present'; path: string };
      }
    >;
    writeCi: (projectPath: string) => Promise<{ success: true; branch: string; worktree: string; file: string; pruned: string[] } | { success: false; error: string; code?: string; left?: string[] }>;
    writeClaudeMd: (projectPath: string) => Promise<{ success: true; path: string } | { success: false; error: string; code?: string }>;
    setTeamPermissionMode: (projectPath: string, permissionMode: 'plan' | 'normal' | 'auto' | 'bypass') => Promise<{
      success: boolean;
      error?: string;
      agents?: Array<{ id: string; name?: string; success: boolean; error?: string }>;
    }>;
  };

  /**
   * A team deployed in one call (2.0.7): every member made or none, the orchestrator made last and started after its
   * whole team, so the roster its session reads holds every member. Checked first, nothing made when it refuses:
   * `not-a-project`, `invalid` (two members with one name or branch, a branch git refuses, two orchestrators),
   * `not-a-repository` (a member asks for a worktree on a folder with no first commit: offer project.gitInit, or clear
   * every worktreeBranch), `signed-out` (send `signedOutOk: true` once the user knows), `cli-missing`, `busy`. `failed`:
   * a member could not be made, and every member this deploy made was taken back; `left` says what could not be.
   * Members are named "<member> - <folder>"; one already on the project is skipped and said.
   */
  teams?: {
    deploy: (params: {
      projectPath: string;
      members: TeamTemplateMember[];
      brief?: string;
      startOnDeploy: boolean;
      signedOutOk?: boolean;
    }) => Promise<
      | { success: true; agentIds: string[]; skipped: Array<{ member: string; reason: string }>; notStarted: Array<{ member: string; reason: string }> }
      | {
          success: false;
          error: string;
          code: 'not-a-project' | 'invalid' | 'not-a-repository' | 'signed-out' | 'cli-missing' | 'busy' | 'failed';
          failed: Array<{ member: string; reason: string }>;
          left: string[];
        }
    >;
  };


  // Which providers enforce orchestrator mode rather than only asking for it
  provider?: {
    orchestratorSupport: () => Promise<Record<string, boolean>>;
  };

  // Overseer chat: Hermes watches every project's agents and reports back
  overseer?: {
    send: (message: string, attachments?: OverseerAttachment[]) => Promise<OverseerAskResult>;
    /** Opens the file picker, uploads what was chosen to the gateway, and
     *  returns the paths to name in the next message. `canceled` when the
     *  picker was dismissed, which is not a failure. */
    attachFiles: () => Promise<{
      success: boolean;
      attachments: OverseerAttachment[];
      canceled?: boolean;
      error?: string;
    }>;
    /** The upload attachFiles does, without its dialog: for a paste or a drop.
     *  12 MB a file; what is refused is named in `error`, the rest uploaded. */
    attachData: (files: Array<{ name: string; mimeType: string; data: Uint8Array }>) => Promise<{
      success: boolean;
      attachments: OverseerAttachment[];
      error?: string;
    }>;
    /** The gateway's `agent.reasoning_effort`. It belongs to the gateway, not
     *  to Tars, so it is read live rather than mirrored in app settings. */
    effort: () => Promise<{ success: boolean; effort?: string | null; options?: string[]; error?: string }>;
    setEffort: (effort: string) => Promise<{ success: boolean; error?: string }>;
    history: () => Promise<{ messages: OverseerMessage[]; busy: boolean }>;
    /** Empties the conversation, keeping settings and the standing job. The
     *  overseer's context is the conversation, so this is the way out of any
     *  loop it talks itself into. Refused while a turn is in flight. */
    clearHistory: () => Promise<{ success: boolean; cleared: number; error?: string }>;
    fleet: () => Promise<OverseerFleetSnapshot>;
    confirmAction: (params: { action: OverseerAction; approve: boolean }) => Promise<{ success: boolean; error?: string; mode?: string }>;
    pause: () => Promise<{ success: boolean; paused: boolean }>;
    resume: () => Promise<{ success: boolean; paused: boolean }>;
    /** `lastFailure` is why the last automatic check-in produced no briefing,
     *  null when the last one worked. An unattended cycle that keeps failing
     *  is otherwise invisible: nobody is waiting on a briefing to notice. */
    watchStatus: () => Promise<{
      paused: boolean;
      lastFailure: { reason: string; error: string; at: string } | null;
    }>;
    settings: () => Promise<OverseerSettings>;
    setSettings: (patch: Partial<OverseerSettings>) => Promise<{ success: boolean; settings: OverseerSettings; error?: string }>;
    autoActions: () => Promise<OverseerAutoRule[]>;
    modelOptions: () => Promise<
      | { success: true; provider: string; model: string; providers: OverseerModelProvider[] }
      | { success: false; error: string; needsSignIn?: boolean }
    >;
    onBriefing: (callback: (message: OverseerMessage) => void) => () => void;
  };

  // Updates
  updates?: {
    check: () => Promise<{ devMode?: boolean; error?: boolean; fallback?: boolean; currentVersion?: string } | null>;
    download: () => Promise<unknown>;
    quitAndInstall: () => Promise<{ started: boolean; error?: string }>;
    openExternal: (url: string) => Promise<{ success: boolean }>;
    onUpdateAvailable: (callback: (info: {
      currentVersion: string;
      latestVersion: string;
      releaseNotes: string;
      hasUpdate: boolean;
      downloadUrl?: string;
      releaseUrl?: string;
    }) => void) => () => void;
    onUpdateNotAvailable: (callback: (info: {
      currentVersion: string;
      latestVersion: string;
    }) => void) => () => void;
    onDownloadProgress: (callback: (progress: {
      percent: number;
      bytesPerSecond: number;
      transferred: number;
      total: number;
    }) => void) => () => void;
    onUpdateDownloaded: (callback: () => void) => () => void;
    onUpdateError: (callback: (error: string) => void) => () => void;
  };

  /**
   * What each agent and each project costs (electron/services/fleet-resources.ts): per agent the memory and CPU of its
   * whole process tree, its processes (command lines masked), the disk of its worktree and temporary folder as last
   * measured, its status and since when; per project the same summed. `measureDisk` starts a measure and answers at
   * once; the window follows it through `onChanged` (`measuring`, then `diskMeasuredAt`).
   */
  resources: {
    read: () => Promise<FleetResources>;
    measureDisk: () => Promise<{ success: boolean; error?: string }>;
    onChanged: (callback: (state: FleetResources) => void) => () => void;
  };

  // The disk and the folders no agent owns (Settings · System)
  system: {
    disk: () => Promise<DiskSpace | null>;
    orphanFolders: () => Promise<OrphanListing>;
    /** Removes the folders named (the OrphanFolder.path of the rows shown), each only if it is still an orphan, and nothing else; one at a time, asking nothing itself (the window confirms first). A folder a process works in is kept. */
    removeOrphanFolders: (paths: string[]) => Promise<OrphanRemovalReport | { error: string }>;
    onOrphanRemovalProgress: (callback: (progress: OrphanRemovalProgress) => void) => () => void;
    /** How many chats may work at once, and where that figure came from. */
    chatLimit: () => Promise<ChatLimit>;
  };

  /**
   * The disk janitor (electron/services/disk-janitor.ts). `scan` starts a scan and `approve` the owner's approval of
   * the ids the last scan showed; both answer at once, and the window follows each through `onChanged`. Each approved
   * item is checked again just before it goes, deleted by its exact path, and logged.
   */
  diskJanitor: {
    state: () => Promise<JanitorState>;
    scan: () => Promise<{ success: boolean; error?: string }>;
    approve: (ids: string[]) => Promise<{ success: boolean; error?: string }>;
    onChanged: (callback: (state: JanitorState) => void) => () => void;
  };

  /** The chats of each project. Mirror of the `chat` namespace in electron/preload.ts. */
  chat: {
    /** Every chat, by project then number; `seq` moves at each change. A project's orchestrator's conversation is its chat #1, Main. */
    list: () => Promise<{ seq: number; chats: ChatView[]; problem: ChatsProblem | null }>;
    /** title omitted: "New chat", named by its first message. no_orchestrator for a project without one. */
    create: (params: { projectPath: string; title?: string }) => Promise<ChatView | ChatError>;
    rename: (params: { chatId: string; title: string }) => Promise<ChatView | ChatError>;
    pin: (params: { chatId: string; pinned: boolean }) => Promise<ChatView | ChatError>;
    /** until: a time to come, or null to end the snooze. */
    snooze: (params: { chatId: string; until: string | null }) => Promise<ChatView | ChatError>;
    settle: (params: { chatId: string; settled: boolean }) => Promise<ChatView | ChatError>;
    /** Refused for the project's inbox, and while the chat has work out at the team (chat_has_work, with that work). Its own runner goes with it, its worktree's work saved first. */
    delete: (params: { chatId: string }) => Promise<{ success: true; savedTo?: string; worktreeKept?: string } | ChatError>;
    /** The project's inbox moves to this chat. */
    setInbox: (params: { chatId: string }) => Promise<ChatView | ChatError>;
    /** The user's words into the chat: typed into its runner, or launched with them, within the RAM's limit (chat_limit). */
    send: (params: { chatId: string; text: string; clientRequestId: string; mode?: 'auto' | 'queue' | 'steer' | 'restart' }) => Promise<ChatSendAnswer>;
    history: (params: { chatId: string; before?: number; limit?: number }) => Promise<ChatHistory | (ChatError & { seq: number })>;
    onEvent: (callback: (event: ChatEvent) => void) => () => void;
  };

  // Obsidian vault browsing & editing
  obsidian?: {
    scan: () => Promise<{
      vaults: Array<{
        vaultPath: string;
        name: string;
        files: (Omit<ObsidianFile, 'content'> & { preview?: string })[];
        tree: ObsidianFolder;
      }>;
    }>;
    readFile: (filePath: string, vaultPath: string) => Promise<{ file?: ObsidianFile; error?: string }>;
    writeFile: (filePath: string, content: string, vaultPath: string) => Promise<{ success?: boolean; error?: string }>;
    getVaultInfo: () => Promise<{ configured: boolean; vaultPaths: string[] }>;
    detectVault: (projectPath: string) => Promise<{ detected: boolean; vaultPath: string | null }>;
    addVault: (vaultPath: string) => Promise<{ success: boolean; error?: string }>;
    removeVault: (vaultPath: string) => Promise<{ success: boolean; error?: string }>;
  };

  // Native Claude memory (reads ~/.claude/projects/*/memory/)
  memory?: {
    listProjects: (extraProjectPaths?: string[]) => Promise<{ projects: ProjectMemory[]; error: string | null }>;
    readFile: (filePath: string) => Promise<{ content: string; error?: string }>;
    writeFile: (filePath: string, content: string) => Promise<{ success: boolean; error?: string }>;
    createFile: (memoryDir: string, fileName: string, content?: string) => Promise<{ success: boolean; file?: MemoryFile; error?: string }>;
    deleteFile: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  };

  // Tray menu events
  tray?: {
    onFocusAgent: (callback: (agentId: string) => void) => () => void;
    showMainWindow: () => Promise<{ success: boolean }>;
    quit: () => Promise<{ success: boolean }>;
  };

  // Get home path helper
  getHomePath?: () => string;

  // The Windows desktop shell: its title bar and its shells. detectShells is null on
  // darwin and linux; setTitleBarOverlay only acts on Windows.
  desktopShell?: {
    detectShells: () => Promise<{
      defaultPath: string;
      choices: { id: 'pwsh' | 'powershell' | 'cmd' | 'git-bash'; path: string | null }[];
    } | null>;
    setTitleBarOverlay: (colours: { color: string; symbolColor: string }) => Promise<{ success: boolean; error?: string }>;
  };

  // "Send a diagnostic" (electron/handlers/diagnostic-handlers.ts).
  diagnostic: {
    /** Sends the last 24 hours of health samples (numbers, with the names of Tars's own calls and pages) once; refused with the reason, a sentence shown as is. */
    send: () => Promise<DiagnosticAnswer>;
  };

  keepAwake: {
    /**
     * The setting keepAwake as Tars reads it, whether it keeps the computer awake now, and since when (2.0.5);
     * how many agents are working (`running`) now, whatever the mode; and `refused` while the blocker is wanted but
     * the system refused it, so the computer may sleep (asked again at each change of the fleet, and every 30 s).
     */
    state: () => Promise<{ mode: 'while-working' | 'always' | 'never'; active: boolean; since?: string; working: number; refused?: true }>;
  };

  errorReports: {
    /**
     * The last error report sent and Sentry's answer (2.0.4), kept across restarts, or null when none was. `kind` is
     * error, handled, agent-tool, abrupt-end or diagnostic; `status` is Sentry's HTTP status, 0 when none came.
     */
    last: () => Promise<ErrorReportsLast | null>;
  };

  /** Inference endpoints (services/inference-endpoints.ts). The window is the one place an endpoint is approved. */
  endpoints?: {
    list: () => Promise<EndpointView[]>;
    /** From the window: a new endpoint, an address or extra headers the owner typed (or the approved ones put back)
     *  are approved by the act. A save of any other field (traces, the name, the hold) leaves an agent's pending
     *  change pending: the answer's endpoint keeps `approved: false`. Only `approve` approves it.
     *  `shown` (required when `id` names an endpoint that exists; left out for a new one): the view's `baseUrl` and
     *  `extraHeaders` as the form displayed them when it opened. "Typed" means what differs from `shown`. Refused,
     *  nothing written, when `shown` is missing ("A save names the address and the extra headers the form showed, so a
     *  change made meanwhile is not taken for yours.") or when it is not the endpoint now ('The endpoint "<name>"
     *  changed since it was shown (<agent>, <time>): look at it again before you save.'): re-read `endpoints.list`.
     *  <time> is said as every notice says it: "21:00 UTC (01:00 +04)", or "21:00 UTC" on a machine on UTC. */
    /** `allowPlainHttp`: the owner allows plain http to a public address (refused without it; private addresses
     *  need none). An agent's change of address takes the endpoint's key away (set it again). */
    /** Traces turned off applies at once: ok, with `unsaved` while it is not written yet. */
    /** `extraHeaders`: fixed headers sent with every request to the endpoint, replacing the whole map ({} clears it;
     *  left out, they stay). At most 16; a name is a header token of 64 characters at most, a value 1 to 1024
     *  printable characters on one line. Refused, with the reason in `error`: Authorization, x-api-key, Cookie,
     *  Set-Cookie, Host, Content-Length, Content-Type, Content-Encoding, Transfer-Encoding, Connection, Keep-Alive, TE,
     *  Trailer, Upgrade, Expect, Accept-Encoding, X-Session-Id, X-Agent-Id, any `Proxy-` header, and two names equal
     *  but for case. Every agent reads them: say in the window never to put a credential there. */
    save: (e: { id?: string; name: string; baseUrl: string; holdMaxSeconds?: number; allowPlainHttp?: boolean; extraHeaders?: Record<string, string>; contextWindow?: number | null; maxOutputTokens?: number | null; shown?: { baseUrl: string; extraHeaders: Record<string, string> } }) => Promise<{ ok: true; endpoint: EndpointView; unsaved?: string } | { ok: false; error: string }>;
    /** Approves exactly what the window showed: `seen` is the view's `baseUrl` and `extraHeaders` as displayed in the
     *  notice. Refused (`ok: false`, `error` a plain sentence) when either is not the endpoint's now (an agent changed
     *  it again while the notice was open: read `endpoints.list` and show the change), or when `seen` is missing. The
     *  sentence: 'The endpoint "<name>" changed since it was shown (<agent>, <time>): look at it again before you
     *  approve.', the time as `save`'s says it. */
    approve: (id: string, seen: { baseUrl: string; extraHeaders: Record<string, string> }) => Promise<{ ok: true; endpoint: EndpointView } | { ok: false; error: string }>;
    /** Write-only: no channel returns a key. null clears it. */
    setKey: (id: string, key: string | null) => Promise<{ ok: true } | { ok: false; error: string }>;
    /** Refused while agents run on it (`agents` names them). */
    /** Applies at once: ok, with `unsaved` while it is not written yet. */
    remove: (id: string) => Promise<{ ok: true; unsaved?: string } | { ok: false; error: string; agents?: string[] }>;
    refreshModels: (id: string) => Promise<{ ok: true; models: string[] } | { ok: false; error: string }>;
    /** A /v1/models probe: status, latency, time. */
    check: (id: string) => Promise<EndpointHealth>;
    harnesses: () => Promise<HarnessSupport[]>;
    waits: () => Promise<EndpointWait[]>;
    /** An endpoint added, changed, approved or removed; `by` when an agent did it, `needsApproval` when it now waits. */
    onChanged: (cb: (e: { id: string; by?: { agentId: string; agentName?: string }; needsApproval: boolean }) => void) => () => void;
    /** The requests held while their endpoint pauses, every time that changes. */
    onWaiting: (cb: (waits: EndpointWait[]) => void) => () => void;
  };

  /**
   * The load window (trace feature C3, electron/services/load-window.ts, the frames of PR 672). Approve, grant, notNow and
   * stop are the owner's alone: main takes them from this window only.
   */
  load?: {
    /** What the card shows: the window running, else the proposal; and the last window that ended. */
    state: () => Promise<LoadWindowState>;
    /** Carries what the card showed: a changed pool or proposal answers `stale` with the state to show again. */
    approve: (input: { pool: string; sha256: string; proposalId: string; window: Partial<LoadWindowParams> }) => Promise<LoadApproveAnswer>;
    /** Sets the proposed pool aside until its file changes. */
    notNow: (input: { pool: string; sha256: string }) => Promise<{ ok: boolean; error?: string }>;
    /** The Stop switch. */
    stop: (runId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    /** The Projects view: every project with its state, and the endpoints a grant may name. */
    projects: () => Promise<LoadProjectsView>;
    /**
     * A project's settings, kept whether its switch is on or off (the switch holds only when the project can run), or
     * removed. Answered with the project as the view now shows it.
     */
    grant: (input: LoadGrant | { path: string; remove: true }) => Promise<{ ok: true; project: LoadProjectView } | { ok: false; error: string }>;
    onChanged: (cb: (state: LoadWindowState) => void) => () => void;
  };

  /** Native traces (services/trace-store.ts), the back-office page. */
  traces?: {
    settings: () => Promise<TraceSettingsView>;
    /** `uploadUrl`: the back-office address any user may point at their own server, '' for none. A new address
     *  clears the consent: the notice is shown again. */
    /** A change that takes away from sharing (projects opted out, closed models left out) applies at once: ok, with
     *  `unsaved` while it is not written yet (Tars tries again every minute, and shares nothing meanwhile; when the
     *  consent's file can be neither removed nor emptied, the words say a restart would share again instead). */
    setSettings: (s: { projects?: string[]; capBytes?: number; retentionDays?: number; excludeClosedModels?: boolean; uploadUrl?: string; uploadAllowPlainHttp?: boolean }) => Promise<{ ok: true; settings: TraceSettingsView; unsaved?: string } | { ok: false; error: string }>;
    /** The harness and model pairs that may be traced (empty as Tars ships), and the closed-model default with the
     *  warning to show beside its switch. */
    pairs: () => Promise<TracePairsView>;
    addPair: (pair: TracePair) => Promise<({ ok: true } & TracePairsView) | { ok: false; error: string }>;
    /** Applies at once: ok, with `unsaved` while it is not written yet. */
    removePair: (pair: { harness: string; models: string }) => Promise<({ ok: true; unsaved?: string } & TracePairsView) | { ok: false; error: string }>;
    /** Adds the pairs of a JSON file the owner picks (an array of { harness, models, note? }); `added` new ones. */
    importPairs: () => Promise<({ ok: true; added: number } & TracePairsView) | { ok: false; error: string; cancelled?: true }>;
    /**
     * The one share switch turned on (the owner's decision of 01/12): uploads may start, and training with them (the
     * sessions opened from now may be used to train models). Refused while no address is set, or a deletion is owed.
     * `trainingNote`: sharing is on, but training's yes could not be saved, so training stays off; say it.
     */
    giveUploadConsent: () => Promise<{ ok: true; at: string; trainingNote?: string } | { ok: false; error: string }>;
    /**
     * The switch turned off: nothing is sent from now, and training is withdrawn at once, for the sessions running and,
     * through the back-office, for the ones already sent. Nothing is deleted (that is deleteEverywhere). Off when it is
     * off already changes nothing.
     */
    stopSharing: () => Promise<{ ok: true; state: UploadState }>;
    /** The uploader's state. */
    uploadState: () => Promise<UploadState>;
    /** Asks the back-office to delete everything this install sent, then forgets the install and what was sent. */
    deleteEverywhere: () => Promise<{ ok: true; deleted?: number } | { ok: false; error: string }>;
    /** Gives up a deletion the old back-office never confirmed (gone, or not answering). Say plainly what it means:
     *  "what you shared there may still be there; Tars stops trying to delete it, and still never sends what was
     *  recorded before the deletion". Sharing may then start again, to this or another back-office. Refused, with a
     *  reason, when no deletion is waiting for confirmation. */
    abandonDeletion: () => Promise<{ ok: true; state: UploadState } | { ok: false; error: string }>;
    /** The window has shown UploadState.deletionCleared: it stops being reported. */
    ackDeletionCleared: () => Promise<{ ok: true }>;
    /** Whether "Record traces" is offered for this harness, model and endpoint, and why not (the rule stays in main).
     *  `offered` counts the agent's own switch as on; `projectOptedIn` says the project's apart, and `reason` says it
     *  when it is the one missing. */
    offer: (q: { provider: string; model?: string; endpointId?: string; projectPath?: string }) => Promise<{ offered: boolean; code: TraceOfferCode; reason: string; projectOptedIn: boolean }>;
    stats: () => Promise<TraceStats>;
    list: (f: TraceFilter) => Promise<TraceList>;
    session: (traceId: string) => Promise<{ session: TraceSessionSummary; outcome?: TraceOutcome; turns: TraceTurnView[] } | null>;
    requestMessages: (requestId: string) => Promise<{ system?: unknown; tools?: unknown[]; input: TraceMessageView[]; output: TraceMessageView[] } | null>;
    /** A save dialog in main; JSONL in the reader's trace format tables. */
    exportTo: (f: TraceFilter) => Promise<{ ok: true; path: string; sessions: number } | { ok: false; error: string; cancelled?: true }>;
    remove: (sel: { traceIds: string[] } | { filter: TraceFilter }) => Promise<{ deleted: number; bytesFreed: number }>;
    readerToken: () => Promise<{ exists: boolean; createdAt?: string; lastUsedAt?: string; route: string; listen: 'loopback' }>;
    /** A new reader token, shown once; the old one opens nothing from now on. ok:false with the reason when it could
     *  not be saved: the old one then opens nothing either, and there is no token; or when the old one's file stays,
     *  which would open again after a restart. */
    rotateReaderToken: () => Promise<{ token: string } | { ok: false; error: string }>;
    /** ok once the token opens nothing and its file says no token; else the reason (it still opens nothing until
     *  Tars quits). */
    revokeReaderToken: () => Promise<{ ok: true } | { ok: false; error: string }>;
    /** Throttled to once a second. */
    onChanged: (cb: () => void) => () => void;
  };
  localApi: {
    /**
     * The local API's state: its phase (stopped, starting, retrying, listening, failed), and while another process
     * holds its port, that process (`holder`: pid and name, or only its user, or null when nothing could be read).
     * No agent starts or resumes until the phase is listening.
     */
    state: () => Promise<ApiServerState>;
    /** Tries the port again once Tars gave it up (phase failed); otherwise changes nothing. Answers the state. */
    retry: () => Promise<ApiServerState>;
    /** Hears each change of the state. */
    onStateChanged: (callback: (state: ApiServerState) => void) => () => void;
  };

  // Platform info
  platform: string;
}

export type HarnessId = 'codex' | 'pi' | 'qwen-code' | 'opencode';

export interface EndpointHealth { ok: boolean; status?: number; latencyMs?: number; at: string; error?: string }

export interface EndpointView {
  id: string;
  name: string;
  baseUrl: string;
  /** Never the key. (No trace setting: the owner's approval turns an endpoint's traces on, since 01/12.) */
  keySet: boolean;
  models: string[];
  modelsReadAt?: string;
  modelsError?: string;
  /** Who runs on it. */
  agents: Array<{ id: string; name: string; projectPath: string; provider: string; model?: string }>;
  /** false: an agent added it or changed its base URL or its extra headers; the window shows Approve. */
  approved: boolean;
  /** Differs from baseUrl while a change waits for approval: show both. */
  approvedBaseUrl?: string;
  /** The change notice: which agent, when. */
  changedBy?: { agentId: string; agentName?: string; at: string };
  /** How long a request is held while the endpoint pauses (503 and 429; a 502 to a GET): 0 to 3600, default 120. */
  holdMaxSeconds: number;
  /** Fixed headers sent with every request to it ({} for none). Not secret: agents read them. */
  extraHeaders: Record<string, string>;
  /** The extra headers the owner approved: differs from extraHeaders while an agent's change waits; show both. */
  approvedExtraHeaders?: Record<string, string>;
  /**
   * The model's real context window and output cap in tokens, as the owner set them (absent: unset, the harness keeps
   * its own guess). A save takes a whole window from 1,024 to 10,000,000 and a cap from 1 up to the window; null
   * clears one; only the window sets them.
   */
  contextWindow?: number;
  maxOutputTokens?: number;
  /** The traffic is plain http, not encrypted at the HTTP level: show it. */
  plainHttp: boolean;
  /** The owner allowed plain http to this public address. */
  allowPlainHttp: boolean;
  health?: EndpointHealth;
}

export interface HarnessSupport {
  harness: HarnessId;
  toolCalls: 'works' | 'failed' | 'unmeasured';
  api: 'chat' | 'responses';
  /** The version measured against a stand-in endpoint. */
  measuredOn: string;
  note?: string;
}

/** An agent's request held by the proxy while its endpoint pauses. */
export interface EndpointWait {
  agentId: string;
  endpointId: string;
  since: number;
  attempts: number;
  lastStatus?: number;
  lastError?: string;
  nextTryAt: number;
  giveUpAt: number;
}

/** Why "Record traces" is or is not offered: stable codes the window words itself. `no-endpoint`: the agent runs on
 *  its CLI's own account. `agent-off` never comes from offer (it counts the agent's switch as on). */
export type TraceOfferCode = 'traced' | 'no-endpoint' | 'endpoint-not-approved' | 'project-off' | 'agent-off' | 'closed-model' | 'not-on-list';

export interface TracePair { harness: string; models: string; note?: string }
export interface TracePairsView { pairs: TracePair[]; excludeClosedModels: boolean; closedModelsWarning: string }
export interface TraceSettingsView {
  projects: string[];
  capBytes: number;
  retentionDays: number;
  pairs: TracePair[];
  /** On by default: Claude, GPT, o-series and Gemini models are left out. */
  excludeClosedModels: boolean;
  /** The back-office address, '' for none (no upload). */
  uploadUrl: string;
  /** When the user read the upload notice for this address. */
  uploadConsentAt?: string;
  /** The owner allowed plain http to a public back-office address. */
  uploadAllowPlainHttp?: boolean;
  /** The last deletion of what was shared (ms): only later sessions are sent again. */
  uploadDeletedAt?: number;
  /** A deletion not confirmed yet: consent is refused until it is. */
  uploadDeletionOwed?: boolean;
  /** Whose the latest deletion is: 'you', the user's "delete everything"; 'start', a start that found a withdrawal
   *  Tars could not write down and took it for a deletion. */
  uploadDeletionBy?: 'you' | 'start';
}

/** The load window's harnesses: the endpoint harnesses. */
export type LoadHarness = 'codex' | 'pi' | 'qwen-code' | 'opencode';
export type LoadSplit = 'train' | 'heldout' | 'eval';
export type LoadBlockReason = 'max_concurrent' | 'busy_cap' | 'heavy_slot' | 'no_harness';
export type LoadStopReason = 'window_end' | 'switch' | 'disk_floor' | 'error';

/** A project's load window settings (~/.tars-private/load-grants.json): the switch, and what it runs on. */
export interface LoadGrant {
  path: string;
  /** The "load windows" switch, kept on only when the project can run. */
  enabled: boolean;
  allowedByName: boolean;
  /** None until chosen. */
  endpointId: string | null;
  model: string | null;
  harnesses: LoadHarness[];
}

/**
 * Where a project stands, in the order it is decided: one of Tars's projects, traced, a git work tree, an endpoint and
 * a model, a harness, a public repository or allowed by name, the switch on.
 */
export type LoadProjectState =
  | 'allowed' | 'allowed_by_name' | 'off' | 'private' | 'unknown' | 'no_harness' | 'no_endpoint' | 'no_repo' | 'traces_off' | 'unknown_project';

/** As gh says; `not_asked` for a project allowed by name, with traces off or no work tree; `none`: no GitHub remote. */
export type LoadRepoVisibility = 'public' | 'private' | 'unknown' | 'none' | 'not_asked';

/** A project in the Projects view of PR 672's frames. */
export interface LoadProjectView {
  path: string;
  name: string;
  /** `owner/name` of its GitHub remote (origin first), null when none. */
  repo: string | null;
  visibility: LoadRepoVisibility;
  traced: boolean;
  /** Its settings as kept, null when never set. */
  grant: LoadGrant | null;
  /** Whether a load window may run its tasks now. */
  allowed: boolean;
  state: LoadProjectState;
  /** The line under the project. */
  reason: string;
  /** Its load agents (the project page's Load agents card). */
  agents: Array<{ id: string; name: string; harness: string; endpointName?: string; model?: string; inWindow: boolean }>;
}

export interface LoadProjectsView {
  projects: LoadProjectView[];
  /** For the endpoint and model selects: the endpoints you approved, with their models. */
  endpoints: Array<{ id: string; name: string; models: string[] }>;
}

export interface LoadWindowParams {
  rate_per_hour: number;
  distribution: 'poisson';
  seed: number;
  window_min: number;
  max_concurrent: number;
  initial_sessions: number;
  pick: 'weighted_without_replacement';
}

/** A line or value of the pool refused: `tasks.jsonl:<line>` (line 0: the file whole) or `window.json` and its key. */
export interface LoadRefusedLine { file: 'tasks.jsonl' | 'window.json'; line: number; key?: string; reason: string }

export interface LoadProposal {
  /** Carried back by approve. */
  id: string;
  pool: string;
  /** The pool's folder and when its tasks.jsonl was written: "Proposed by Tars from the pool <dir>, written at <time>". */
  dir: string;
  writtenAt: number;
  /** The snapshot's sha256 (the card shows its first 7). */
  sha256: string;
  total: number;
  runnable: number;
  counts: { train: number; heldout: number; eval: number; tasks: number };
  /** Each project of the pool, decided as the Projects view decides it; a refused one with its reason, its tasks left out. */
  projects: Array<{ path: string; name: string; repo: string | null; visibility: 'public' | 'allowed_by_name' | 'refused'; state: LoadProjectState; reason?: string; tasks: number }>;
  tasks: Array<{ n: number; line: number; taskId: string; project: string; split: LoadSplit; capMin: number; setup: string[]; testCmd: string | null; harnesses: LoadHarness[] | null }>;
  refused: LoadRefusedLine[];
  endpoints: Array<{ id: string; name: string; baseUrl: string }>;
  harnesses: LoadHarness[];
  agents: Array<{ name: string; project: string; harness: LoadHarness; existing: boolean; agentId?: string }>;
  /** window.json's values, the defaults for what it lacks: the owner's to change until Approve. */
  window: LoadWindowParams;
  plannedArrivals: number;
  expectedArrivals: number;
}

export interface LoadTestResult { result: 'passed' | 'failed' | 'not_run'; reason?: string; exitCode?: number; passed?: number; failed?: number; slotWaitMs?: number }

export interface LoadRunView {
  runId: string;
  pool: string;
  snapshotSha256: string;
  approvedAt: number;
  endsAt: number;
  window: LoadWindowParams;
  tasks: number;
  planned: number;
  started: number;
  runningNow: number;
  finishedCount: number;
  blocked: Record<LoadBlockReason, number>;
  blockedArrivals: Array<{ n: number; at: number; taskId: string; project: string; reason: LoadBlockReason; detail?: string }>;
  agents: Array<{ agentId: string; name: string; project: string; harness: LoadHarness; taskId?: string; split?: LoadSplit; capMin?: number; startedAt?: number }>;
  finished: Array<{ n: number; taskId: string; project: string; split: LoadSplit; end?: 'done' | 'at_cap' | 'stopped' | 'error'; startedAt?: number; endedAt?: number; test?: LoadTestResult }>;
  stop?: { reason: LoadStopReason; at: number; detail?: string };
}

export interface LoadWindowState { running?: LoadRunView; proposal?: LoadProposal; last?: LoadRunView }

export type LoadApproveAnswer =
  | { ok: true; runId: string }
  | { ok: false; reason: 'stale'; state: LoadWindowState }
  | { ok: false; error: string };

export interface UploadState {
  /** An address is set. */
  configured: boolean;
  consentAt?: string;
  /** The install is registered with the back-office (its token is in the private folder). */
  registered: boolean;
  /** The sessions an upload pass would send now: a change not sent, the trace gate as it is now (project and agent
   *  opted in, the endpoint there and approved, the pair on the list, closed models left out when that is on),
   *  started after the latest deletion's moment. Still counted while the consent, the address or an owed deletion
   *  stops every session. */
  pendingSessions: number;
  /** The sessions sent and still on the back-office: those started after the latest deletion's moment. */
  sentSessions: number;
  lastUploadAt?: number;
  lastError?: string;
  /** Waiting before the next try (offline, the server busy or full). */
  nextTryAt?: number;
  /** The settings could not be written after a change that already holds in memory (a withdrawn consent, a
   *  deletion's bookkeeping, a revoke of sharing): the reason, with "Tars tries again every minute". Uploads stay off
   *  meanwhile, unless the words say a restart would share again. Say it as a warning until it goes. */
  unsaved?: string;
  /** Which note `unsaved` carries, set with it and gone with it; key on this, never on the words:
   *  - 'consent-held': a revoke not yet saved holds the consent back, and nothing is shared meanwhile;
   *  - 'revoke-comes-back': a revoke or withdrawal not yet saved whose consent file stays, so a restart would share
   *    again what it stopped;
   *  - 'owed': any other write owed (a withdrawal whose file went, a deletion's bookkeeping). */
  unsavedKind?: 'consent-held' | 'revoke-comes-back' | 'owed';
  /** Say each plainly, not as an error:
   *  - 'registration_closed': "this back-office does not take new installs" (looked at again in 6 hours);
   *  - 'install_blocked': "this back-office blocked this install" (looked at again in 6 hours);
   *  - 'forgotten': "this back-office no longer knows this Tars" (the user's deletion, or its operator's). Uploads
   *    stop, the local traces stay, and the consent is withdrawn: sharing again is the user's own act (the switch,
   *    giveUploadConsent), which registers a new install. */
  notice?: 'registration_closed' | 'install_blocked' | 'forgotten';
  /** A deletion that waited for confirmation was cleared because this install's record is gone: say it ("sharing may
   *  start again; what was recorded before the deletion is still never sent") until traces.ackDeletionCleared(). */
  deletionCleared: boolean;
  /** A deletion asked for and not confirmed by the back-office: sharing stays off; offer "delete again". */
  deletionOwed: boolean;
  /**
   * Whether this install's id goes now (X-Install-Id) to the approved endpoints: main's own answer.
   * Read it rather than restate the rule: main has cases the window cannot see.
   */
  installIdSent: boolean;
  /**
   * Training's own note, beside the switch: its no (the switch turned off) holds for this run but could not be saved,
   * or the list of sessions that may be used to train models could not be saved or read. Say it as a warning.
   */
  trainingNote?: string;
  /** Whose the latest deletion is, while there is one: 'you' or 'start' (TraceSettings.uploadDeletionBy). */
  deletionBy?: 'you' | 'start';
}

export interface TraceStats {
  bytes: number;
  capBytes: number;
  retentionDays: number;
  sessions: number;
  requests: number;
  oldest?: number;
  /** Past the cap with only open sessions: metadata kept, bodies dropped. */
  bodiesDropped: boolean;
  byProject: Array<{ projectPath: string; sessions: number; bytes: number }>;
}

export interface TraceFilter {
  /** One session exactly (an export of a single session). */
  traceId?: string;
  project?: string;
  agentId?: string;
  harness?: string;
  model?: string;
  endpointId?: string;
  /** ms UTC, on the start. */
  from?: number;
  to?: number;
  cursor?: string;
  /** 1 to 200, 50 by default; newest first. */
  limit?: number;
}

export interface TraceTotals { count: number; bytes: number; tokensIn: number; tokensCached: number; tokensOut: number }

export interface TraceList {
  sessions: TraceSessionSummary[];
  nextCursor?: string;
  /** For the whole filter, not the page. */
  totals: TraceTotals;
  byProject: Array<TraceTotals & { projectPath: string }>;
}

export interface TraceSessionSummary {
  traceId: string;
  projectPath: string;
  agentId: string;
  agentName?: string;
  harness: string;
  harnessVersion?: string;
  endpointId: string;
  endpointName?: string;
  model: string;
  startedAt: number;
  endedAt?: number;
  finalStatus: 'done' | 'failed' | 'abandoned' | 'open';
  turnCount: number;
  requestCount: number;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  bytes: number;
  /** A closed model's words entered the session. */
  mixed: boolean;
  /** Turns whose author Tars could not attribute. */
  unknownTurns: number;
  /** Whether the session may be used to train models: false once the switch was off at any moment while it ran. */
  consent: { training: boolean };
}

/** What Tars knows of how a session ended: what is not known is absent. */
export interface TraceOutcome {
  task?: { id: string; status: string; from?: string; endedAt?: number };
  branch?: string;
  head?: string;
  tests?: { command?: string; passed?: number; failed?: number; at?: number };
  gates?: Array<{ kind: string; verdict: string; at?: number }>;
  heldRequests?: number;
  requestErrors?: number;
}

export interface TraceRequestView {
  requestId: string;
  upstreamRequestId?: string;
  seq: number;
  surface: string;
  /** A side call (a title, a memory summary): no turn of its own. */
  side: boolean;
  startedAt: number;
  /** The model's first token: for a stream, the first chunk with text, reasoning or a tool call (a chunk with only a
   *  role, or empty, is not one; none when the stream carried no content); not streamed, the first byte. */
  ttftMs?: number;
  totalMs?: number;
  status: number;
  finishReason?: string;
  error?: string;
  tokensIn?: number;
  tokensCached?: number;
  tokensOut?: number;
  reqBytes: number;
  respBytes: number;
  newMessages: number;
  attempts: number;
  heldMs: number;
  bodiesDropped: boolean;
}

export interface TraceTurnView {
  turnId: string;
  index: number;
  startedAt: number;
  endedAt?: number;
  gapBeforeMs?: number;
  /** user | orchestrator | agent | chat | relay | tars | unknown */
  author: string;
  authorDetail?: string;
  finalStatus?: string;
  toolCalls: number;
  toolErrors: number;
  modelMs: number;
  toolMs: number;
  requests: TraceRequestView[];
}

export interface TraceMessageView {
  hash: string;
  role: string;
  parts: Array<{ kind: 'text' | 'thinking' | 'tool_call' | 'tool_result' | 'image'; text?: string; toolName?: string; toolCallId?: string; isError?: boolean; size: number }>;
}

/** services/api-server.ts ApiServerState, as the window reads it. */
export interface ApiServerState {
  phase: 'stopped' | 'starting' | 'retrying' | 'listening' | 'failed';
  port: number;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  nextRetryInMs: number | null;
  listeningSince: number | null;
  holder: { pid: number | null; name: string | null; user: string | null } | null;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
