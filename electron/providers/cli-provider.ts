import type { AgentProvider, AppSettings, AgentPermissionMode, AgentEffort } from '../types';
import { loadSettingsWithSecrets } from '../services/settings-secrets';

/**
 * Synchronously read the persisted app settings. Providers use this in
 * command/script builders that don't receive live settings (the same pattern
 * initAgentPty and the automation handlers already use).
 */
export function readAppSettingsFromDisk(): Partial<AppSettings> {
  // With their secrets, from ~/.tars-private (services/settings-secrets.ts).
  return loadSettingsWithSecrets();
}

/**
 * Parameters for building an interactive (PTY) agent command.
 */
/** What a launch runs on, for getPtyEnvVars. */
export interface PtyLaunch {
  model?: string;
  effort?: string;
  /** The agent's role, for a CLI whose settings of Tars's say it (Qwen Code: a worker's cross-session messaging off). */
  orchestratorMode?: boolean;
}

export interface InteractiveCommandParams {
  /** The agent it launches: a CLI whose settings Tars writes for each agent (Qwen Code) writes them again for this launch. */
  agentId?: string;
  binaryPath: string;
  prompt: string;
  model?: string;
  verbose?: boolean;
  permissionMode?: AgentPermissionMode;
  effort?: AgentEffort;
  secondaryProjectPath?: string;
  obsidianVaultPaths?: string[];
  mcpConfigPath?: string;
  systemPromptFile?: string;
  skills?: string[];
  isSuperAgent?: boolean;
  chrome?: boolean;
  /** Orchestrator mode: disable Edit/Write/NotebookEdit/Task so the agent
   *  cannot do implementation work itself and must delegate. See BUG 5. */
  orchestratorMode?: boolean;
  /**
   * A session to pick up where it left off, already checked against the
   * transcript on disk (see utils/resume-session.ts). Only the providers that
   * run a binary with a verified resume flag act on it; the rest ignore it and
   * start fresh, which is what they did before.
   */
  resumeSessionId?: string;
  /**
   * Continue `resumeSessionId` under a new session id rather than its own. A
   * restart needs this: the session it resumes is the one it just killed, whose
   * id is the tombstone the hooks routes refuse posts from.
   */
  forkSession?: boolean;
  /** The settings the command is built with: read from disk when absent (codex's key, services/cli-keys.ts). */
  appSettings?: AppSettings;
}

/**
 * Parameters for building a quick one-shot command (e.g. kanban task generation).
 */
export interface OneShotCommandParams {
  binaryPath: string;
  prompt: string;
  model?: string;
  effort?: AgentEffort;
}

/**
 * Model definition for a provider.
 */
export interface ProviderModel {
  id: string;
  name: string;
  description: string;
}

/**
 * Hook configuration for a provider.
 */
export interface HookConfig {
  supportsNativeHooks: boolean;
  configDir: string;
  settingsFile: string;
  /**
   * The CLI's turns reach Tars by another way than hooks Tars installs: codex's session log, which Tars reads and
   * reports as the hooks would (services/codex-sessions.ts). A provider with either has an end of turn
   * (core/end-of-turn.ts).
   */
  turnsReported?: boolean;
}

/**
 * Strategy pattern interface for CLI providers.
 * Each provider (Claude, Codex, Gemini) implements this interface
 * to encapsulate all provider-specific behavior.
 */
export interface CLIProvider {
  readonly id: AgentProvider;
  readonly displayName: string;
  readonly binaryName: string;
  readonly configDir: string;

  /** Available models for this provider */
  getModels(): ProviderModel[];

  /** Resolve the binary path from app settings or defaults */
  resolveBinaryPath(appSettings: AppSettings): string;

  /**
   * What the line for this binary in this mode needs read from the CLI itself, read off the main thread: every launch
   * path awaits it before it calls buildInteractiveCommand (codex's own flags in auto, the Audit's L6 on #465).
   * Absent: nothing to read.
   */
  prepareLaunch?(binaryPath: string, permissionMode?: string): Promise<void>;

  /** Build command string for interactive PTY sessions */
  buildInteractiveCommand(params: InteractiveCommandParams): string;

  /**
   * The CLI has no interactive form that takes a starting prompt (amp): its
   * command never carries the task, and every launch with one types it in once
   * the CLI runs (core/typed-task.ts). Absent: the task is on the command line.
   */
  readonly taskTypedAfterLaunch?: boolean;
  /** With taskTypedAfterLaunch: the text a launch types in for this task ('' for none). */
  typedTask?(params: Pick<InteractiveCommandParams, 'prompt' | 'skills' | 'isSuperAgent'>): string;

  /** Build command string for quick one-shot prompts */
  buildOneShotCommand(params: OneShotCommandParams): string;

  /**
   * Get environment variables to set for PTY sessions. `launch`: the model and
   * effort this launch runs on, for a CLI that takes them through its
   * environment (Qwen Code: its key's variable is its model's, its effort a
   * setting).
   */
  getPtyEnvVars(agentId: string, projectPath: string, skills: string[] | undefined, appSettings?: AppSettings, launch?: PtyLaunch): Record<string, string>;

  /** Get environment variable names to delete before spawning PTY */
  getEnvVarsToDelete(): string[];

  /** Get hook configuration for this provider */
  getHookConfig(): HookConfig;

  /** Configure hooks in the provider's settings */
  configureHooks(hooksDir: string): Promise<void>;

  /** MCP configuration strategy: 'flag' = pass via CLI flag, 'config-file' = write to config file */
  getMcpConfigStrategy(): 'flag' | 'config-file';

  /**
   * Register an MCP server with this provider's configuration. `envVars`: the names of variables the server is to
   * be handed from the CLI's own environment, for a CLI that hands its servers only what it is told to (codex);
   * the others hand theirs everything and ignore it.
   */
  registerMcpServer(name: string, command: string, args: string[], envVars?: readonly string[]): Promise<void>;

  /** Remove an MCP server from this provider's configuration */
  removeMcpServer(name: string): Promise<void>;

  /**
   * Check if an MCP server is registered with the expected server path (and, where the CLI needs them, `envVars`).
   * An absolute path is this install's, matched as written; a relative one is a bundle's last parts
   * (`mcp-telegram/dist/bundle.js`), matched wherever its install lives (servedPathMatches).
   */
  isMcpServerRegistered(name: string, expectedServerPath: string, envVars?: readonly string[]): boolean;

  /** Directories where this provider reads skills from */
  getSkillDirectories(): string[];

  /** List installed skill names by scanning skill directories */
  getInstalledSkills(): string[];

  /** Whether this provider supports native skill installation */
  supportsSkills(): boolean;

  /** Base path for project memory directories */
  getMemoryBasePath(): string;

  /** Get the Tars --add-dir equivalent flag for this provider */
  getAddDirFlag(): string;
}

/**
 * The reasoning-effort values a CLI accepts.
 *
 * This lands unquoted in a command string that is written to a shell, and it
 * arrives from an IPC message, so it is validated at the point of use rather
 * than trusted from the caller.
 */
const EFFORT_VALUES = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * The tools an orchestrator may not use, as a command fragment.
 *
 * Here rather than in each provider because thirteen of them run the same
 * `claude` binary and none of them applied this: an orchestrator on DeepSeek,
 * Venice or Ollama Cloud could edit files directly, which is the one thing
 * orchestrator mode exists to prevent. The restriction lived only in
 * claude-provider.ts, next to the twelve copies that had gone without it.
 *
 * `Task` is in the list because it spawns an ephemeral subagent: that looks
 * like delegating and is not. The work happens inside the orchestrator's own
 * session, so it never appears in list_agents, never reaches the specialist
 * whose project and permissions were set up for it, and cannot be watched or
 * stopped from Tars. An orchestrator asked for a security audit used it
 * instead of the Audit agent that already existed.
 *
 * Bash stays available: an orchestrator still has to run git, gh and read-only
 * inspection commands to know what it is delegating.
 */
/**
 * Claude Code's own computer use, which no agent of Tars gets (guard G10 of the computer-use security plan, F10.1).
 *
 * Claude Code has a built-in `computer-use` MCP server that sees and drives the user's whole screen. Turned on once,
 * "in all your projects", it is recorded in ~/.claude.json, which every agent can write, and it was on for the
 * maintainer's first account when measured (claude 2.1.345, 2026-12-11). An agent started with it would act on the
 * screen with none of Tars's guards: no session opened by the user, no consent, no journal, no Stop. So every agent's
 * line denies the server itself, `mcp__computer-use`, the rule that removes all its tools from the model's context
 * (a tool added by a later version included); a deny on the command line is not lifted by any file. It rides in each
 * role's own --disallowed-tools list rather than in a flag of its own, so a line carries one such flag.
 */
export const OWN_COMPUTER_USE_DENY = '"mcp__computer-use"';

export function orchestratorToolFlags(orchestratorMode: boolean | undefined): string {
  if (!orchestratorMode) return '';
  // No MultiEdit: claude has no tool by that name any more. 2.1.268, 2.1.273
  // and 2.1.280 all print `Permission deny rule "MultiEdit" matches no known
  // tool` at every orchestrator start (measured 2026-09-23), and Edit covers
  // what it did.
  // Grep, Glob, WebFetch and WebSearch: searching the code and the web is an
  // investigation or a research, its agents' work (2.0.7, the owner's rule of
  // 10/11). Asked why something was broken, a fresh orchestrator read the code
  // itself and delegated nothing. Read and Bash stay: its agents' reports, and
  // gh and git to merge. Workflow runs subagents as Task does, and LSP reads
  // code as Grep does (claude 2.1.321's own tool list, the Audit's L2 on #579).
  return ` --disallowed-tools "Edit" "Write" "NotebookEdit" "Task" "Workflow" "Grep" "Glob" "LSP" "WebFetch" "WebSearch" ${OWN_COMPUTER_USE_DENY}`;
}

/**
 * What a worker's claude starts without: the door other sessions of the
 * machine have into it, and the tools that reach them (the owner's decision of
 * 2026-11-26; SECURITY.md, "What other sessions can send an agent").
 *
 * Claude Code (2.1.224 and later) gives each session an inbox socket any
 * process of the user's can post to, and the tools ListAgents and
 * SendMessage to list and reach every other session. Between two sessions in
 * bypass a post is delivered with no review (measured on 2.1.332). A worker
 * refuses every post (`crossSessionInbound` "refuse": no dialog, the sender
 * told it was declined), its own MCP servers' posts included, and loses the
 * two tools. The setting rides on the command line, a settings source of
 * Tars's for this launch alone, never a file of the user's; inline flag
 * settings outrank the user's and the project's own. An orchestrator gets
 * nothing of it: what its CLI and the user's settings give it stays.
 *
 * Measured on 2.1.332 and 2.1.280: the setting is taken without a word, and
 * the tools named exist in both, so no warning is printed at start.
 */
export function workerPeerFlags(orchestratorMode: boolean | undefined): string {
  if (orchestratorMode) return '';
  return ` --settings '${JSON.stringify({ crossSessionInbound: 'refuse' })}' --disallowed-tools "SendMessage" "ListAgents" ${OWN_COMPUTER_USE_DENY}`;
}

/** The flags of an agent's role on the claude binary: an orchestrator's restriction, or a worker's, each with Claude Code's own computer use denied. */
export function roleToolFlags(orchestratorMode: boolean | undefined): string {
  return orchestratorToolFlags(orchestratorMode) + workerPeerFlags(orchestratorMode);
}

/**
 * The task, as the CLI's positional argument, after `--`.
 *
 * Several of claude's options are variadic (`--add-dir <directories...>`,
 * `--mcp-config`, `--allowed-tools`, `--disallowed-tools`, `--betas`, `--file`),
 * and one written just before the prompt takes the prompt as one more of its
 * values. Tars ends its command line with `--add-dir ~/.tars`, so every task
 * handed over as an argument was being read as a second directory: the CLI came
 * up with no task at all, registered its session about a second later, and Tars
 * marked the agent as working. Measured on claude 2.1.241 through 2.1.268, and
 * on every spawn path here.
 *
 * `--` rather than `--add-dir=<path>`: it ends option parsing outright, so it
 * also covers a task that begins with a dash and any variadic option added
 * later, wherever it lands in the line.
 *
 * No task, no operand. The skills directive on its own is not a task, and an
 * agent started without one should not spend a turn being told what it may use.
 */
export function promptOperand(prompt: string | undefined): string {
  if (!prompt || !prompt.trim()) return '';
  return ` -- ${shellQuote(prompt)}`;
}

/**
 * A value as one POSIX shell word: wrapped in single quotes, each `'` in it
 * written `'\''`. Inside single quotes nothing is special, so spaces, `$`,
 * backticks and line breaks reach the program as they are.
 *
 * Every folder a command hands its CLI (`--add-dir`, `--include-directories`)
 * goes through this. They used to be written `'${DATA_DIR}'`, and DATA_DIR carries the home folder's own name:
 * a home such as `/Users/o'neil` closed the quote early and the command did
 * not run, and a name built to close it could add arguments of its own.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Whether orchestrator mode is enforced for a binary, or only asked for.
 *
 * `--disallowed-tools` is Claude Code's flag. Fourteen providers run that
 * binary, so for them the restriction is real: the tools are not there.
 *
 * The five CLIs with their own syntax (codex, gemini, grok, opencode, pi) have
 * no verified equivalent. None of them is installed on the machine this was
 * written on, so a flag could not be checked against `--help`, and a guessed
 * flag is worse than none: it would look enforced and silently do nothing.
 * Until one is verified against the real binary, an orchestrator on those runs
 * on its persona alone, and the app says so rather than implying otherwise.
 * Qwen Code (qwen 0.25.2) has one, verified: `--exclude-tools edit write_file
 * agent` takes its edit, write and sub-agent tools away.
 */
export function enforcesOrchestratorMode(binaryName: string): boolean {
  // Qwen Code's --exclude-tools, its ToolNames read in 0.25.2 (services/qwen-code.ts).
  return binaryName === 'claude' || binaryName === 'qwen';
}

/**
 * Extra environment for a CLI that Tars launched, as opposed to one the user is
 * driving themselves.
 *
 * This is NOT what loses a dispatch. Claude Code's auto-updater is a
 * fire-and-forget effect inside its footer component: it is started without
 * being awaited and re-runs on a thirty minute interval, and a real agent here
 * has been observed finishing a four minute task while the updater cycled and
 * failed underneath it. An agent that looks stopped on "Checking for updates"
 * is not stopped by it.
 *
 * It stays off in a managed PTY because Tars updates claude itself, once, in
 * services/cli-updater.ts. Measured from 2.1.273 to 2.1.280: the updater in each
 * session made its own 217 MB download, three for three sessions started
 * together, and left every footer reading "Update installed · Restart to
 * update", a restart the user is not the one performing. It does not replace
 * the binary under a running session, as this comment used to say: the native
 * installer gives each version its own file, and a session keeps running the
 * one it started from. Its thirty minute redraw was also, on 2026-09-02, the
 * only output idle agents had left in their buffers.
 *
 * DISABLE_AUTOUPDATER rather than DISABLE_UPDATES. Both stop the background
 * updater. DISABLE_UPDATES is the administrator lockdown: it is checked first,
 * and it also makes an explicitly typed `claude update` refuse with a message
 * about contacting your IT team. These are real terminals the user can take
 * over at any time, so a command they type themselves stays theirs. Tars only
 * takes back what it started.
 *
 * CLAUDE_CODE_DISABLE_MOUSE_CLICKS because a Tars terminal hands Claude Code
 * the wheel and never a click, which stays local for selecting text. Measured
 * with Claude Code 2.1.273 in fullscreen, same answers, same wheel reports: it
 * asks for 1000 and 1006 instead of 1000, 1002, 1003 and 1006, scrolls line for
 * line the same, and its hint reads "Jump to bottom: fn+↓ to scroll" instead of
 * offering a click that does nothing here.
 *
 * Only for the binary that reads them. The fourteen providers that re-point the
 * claude binary get them; codex, gemini, grok, opencode and pi have their own
 * updaters and would silently ignore them.
 */
export function managedCliEnv(binaryName: string): Record<string, string> {
  if (binaryName !== 'claude') return {};
  return { DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_MOUSE_CLICKS: '1' };
}

/**
 * What points the claude binary at a key provider's endpoint: its URL, and the
 * key as ANTHROPIC_AUTH_TOKEN, which Claude Code sends as `Authorization:
 * Bearer`. Never as ANTHROPIC_API_KEY: an interactive Claude Code asks before
 * it uses an API key it finds in its environment ("Detected a custom API key
 * in your environment. Do you want to use this API key?", No preselected), and
 * nothing answers that in an agent's terminal, so no key-provider agent ever
 * started by itself. The first Enter typed there, Tars's own included,
 * answered No: the key was then refused for good in that folder's
 * .claude.json, and a session with a subscription signed in went on with its
 * OAuth token, sent to the vendor's URL. An auth token is never asked about,
 * whichever Claude account folder the CLI reads, and is written nowhere
 * (measured on claude 2.1.302). Every key provider's endpoint takes the
 * Bearer: their own instructions for Claude Code say this variable.
 *
 * ANTHROPIC_API_KEY is blanked: a key the user's shell exports, inherited,
 * would bring the question back, about itself, and go out as `x-api-key` to a
 * vendor it has nothing to do with.
 */
export function keyProviderEnv(baseUrl: string, key: string): Record<string, string> {
  return { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_API_KEY: '' };
}

export function safeEffort(effort: string | undefined): string | undefined {
  if (!effort) return undefined;
  return EFFORT_VALUES.has(effort) ? effort : undefined;
}

/**
 * The agent's effort as the CLI's flag: every level Tars stores, medium too.
 *
 * Medium used to be left off, as if no flag meant medium. It means whatever the
 * CLI picks by itself, and Claude Code picks the effort last saved for that
 * model by `/effort` in any session on the machine. Measured on 2.1.280:
 * `/effort high` writes `modelSettings.<model>.effortLevel` into
 * ~/.claude/settings.json, and a later launch of that model without the flag
 * comes up at high. An agent set to medium therefore ran at whatever level
 * somebody last chose in another terminal. With the flag, each of low, medium,
 * high, xhigh and max comes up as passed, read back from the session header,
 * and the flag wins over the saved level.
 *
 * No effort on the agent, no flag: that one does mean the CLI's own. Shared by
 * the fourteen providers that run the claude binary, which each carried their
 * own copy of the medium exception.
 */
export function effortFlag(effort: string | undefined): string {
  const level = safeEffort(effort);
  return level ? ` --effort ${level}` : '';
}

/**
 * Pick a conversation up: `--resume <id>`, and with `--fork-session` continue
 * it under a new id. Verified against `claude --help`: `-r, --resume [value]`
 * takes a session id, and `--fork-session` is "When resuming, create a new
 * session ID instead of reusing the original". The caller passes only an id
 * whose transcript it has found (utils/resume-session.ts), because a missing
 * one makes the binary exit rather than start.
 *
 * Shared by the fourteen providers that run the claude binary. The thirteen
 * that point it at another vendor had no resume at all, so the restart that
 * applies a changed setting started them on a new conversation, silently (the
 * Audit's gate of #120). The binary resumes wherever it is pointed: measured
 * on 2.1.280 with ANTHROPIC_BASE_URL on a local Messages API, as those
 * providers set it, a session resumed with --fork-session sent the endpoint
 * its whole history under a new id, and a fresh one sent none.
 */
export function resumeFlags(resumeSessionId: string | undefined, forkSession: boolean | undefined): string {
  if (!resumeSessionId) return '';
  return ` --resume '${resumeSessionId}'${forkSession ? ' --fork-session' : ''}`;
}

/**
 * Whether a user-supplied string is a usable OpenAI-compatible base URL:
 * parses at all, and is http/https (not file:, not a bare host that `new
 * URL()` would otherwise reject, not a scheme fetch() cannot use). Used by
 * custom-openai-provider.ts to decide whether to wire the bridge up at all,
 * and by the Settings screen before it persists what was typed - the same
 * check on both sides of the IPC boundary rather than trusting the renderer.
 */
export function isValidOpenAIBaseUrl(value: string | undefined): boolean {
  if (!value || !value.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  // Credentials in the URL would be sent to whatever host it names, and end up
  // in logs and error messages. There is no OpenAI-compatible vendor that
  // authenticates this way - they all use the API key field beside this one.
  if (parsed.username || parsed.password) return false;

  // The link-local range is where every cloud provider parks its instance
  // metadata service (169.254.169.254 on AWS, GCP and Azure alike), and the
  // stored vendor key would be attached to the call. Nothing that serves
  // completions lives there.
  //
  // Loopback and the private LAN ranges are deliberately allowed: pointing
  // this at LM Studio on 127.0.0.1, or at a vLLM box on the LAN, is the main
  // reason the custom provider exists. Blocking them to say "SSRF" would
  // remove the feature and protect nothing the user did not choose.
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (/^169\.254\./.test(host)) return false;
  if (/^fe[89ab][0-9a-f]:/.test(host)) return false;
  if (host === 'metadata.google.internal') return false;

  return true;
}

/**
 * Whether the path a registration runs is the one asked for: equal to an absolute one, or, for a relative one (a
 * bundle's last parts, `mcp-telegram/dist/bundle.js`), ending in those parts, whichever separator either uses. How
 * the start of 2.0.5 recognises an mcp-telegram another install registered (Tars moved, Dorothy, a dev build, Tars on
 * Windows), to take it out (the Audit's L1 on #545).
 */
export function servedPathMatches(actual: unknown, expected: string): boolean {
  if (typeof actual !== 'string') return false;
  if (actual === expected) return true;
  if (/^([\\/]|[A-Za-z]:)/.test(expected)) return false;
  const want = expected.split(/[\\/]/).filter(Boolean);
  const have = actual.split(/[\\/]/).filter(Boolean);
  return want.length > 0 && have.length >= want.length && have.slice(-want.length).join('/') === want.join('/');
}
