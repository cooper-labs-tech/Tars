import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { parse as parseToml } from 'smol-toml';
import { isUnsafePathSegment } from '../platform/windows-names';
import { tarsMcpServerNames } from './mcp-roles';
import { TMP_ROOT, shortIdOf } from './agent-tmp';
import { piSessionDir } from './pi-sessions';
import { DATA_DIR } from '../constants';
import { LOAD_SESSION_MARK } from '../core/load-sandbox-env';

/**
 * What a load task's session is given (trace feature C3, part 2): the branch of its worktree, the environment that
 * blocks every push from it, and nothing an earlier session wrote (the no-memory rule, below).
 *
 * The push block goes through the session's environment alone, never the shared git config and never a hook (the
 * orchestrator's rule): git reads `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` as config given on
 * the command line, and `url.<base>.pushInsteadOf` with an empty value matches every URL, so a push to a named remote
 * or to a URL goes to the helper `tars-load-push-blocked`, which does not exist, and fails. A fetch is not rewritten.
 * Measured on 27/11 against a bare repository (load-session.test.ts).
 */

const BLOCK_KEY = 'url.tars-load-push-blocked://.pushInsteadOf';

/** The variables that block every push, after the GIT_CONFIG entries the environment already has. */
export function pushBlockEnv(env: Record<string, string | undefined>): Record<string, string> {
  const raw = env.GIT_CONFIG_COUNT;
  // A count git would refuse makes every git command fail: ours replaces it.
  const n = raw !== undefined && /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
  return { GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: BLOCK_KEY, [`GIT_CONFIG_VALUE_${n}`]: '' };
}

/**
 * The branch of one arrival of a task: `load/<run>/<task id>-<n>`, one per arrival, since a task may run more than once
 * in a window, at once even (its max_runs). The task id is made a single segment the worktree guard takes
 * (utils/worktree-path.ts) on every system: any character but letters, digits, `.`, `_` and `-` becomes `-`, runs of
 * dots become one `-`, it starts with a letter or a digit, and it holds at most 80 characters.
 */
export function loadBranchOf(runId: string, taskId: string, n: number): string {
  let id = taskId.normalize('NFC').replace(/[^A-Za-z0-9._-]/g, '-').replace(/\.{2,}/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 80);
  if (!id || isUnsafePathSegment(`${id}-${n}`, 'win32')) id = `t-${id}`;
  return `load/${runId}/${id}-${n}`;
}

/*
 * The no-memory rule: a load session starts with nothing an earlier session wrote, whether Tars hands it or the CLI
 * keeps it. Tars hands a load agent no memory block and no guide in its prompt (ipc-handlers.ts launchInTerminal), no
 * room (bus-store.ts), no observation of its own tool uses (memory-routes.ts) and an emptied TMPDIR (agent-tmp.ts);
 * each CLI is given, below, the switches of its own memory and of Tars's MCP servers, every one of which is a channel
 * to other sessions. Read from each CLI's package and measured on 28/11 against the real codex 0.163.0, qwen-code
 * 0.25.2 and opencode 1.19.6, fenced (#691's body). A session in bypass can still read or write any file on purpose:
 * SECURITY.md says so.
 */

/** codex 0.163: its memories (`[features].memories`, `[memories]`), off for this run. */
const CODEX_MEMORY_OFF = ['features.memories=false', 'memories.generate_memories=false', 'memories.use_memories=false'];

/**
 * codex: its memories off, and each Tars server its config.toml defines, never another: a switch for a server the file
 * does not define makes an entry with nothing to run, and codex refuses to start on it ("invalid transport", measured
 * on 0.163.0; #657 keeps the same rule for a worker). A file smol-toml cannot parse, which codex may still read: every
 * Tars server switched off, so codex refuses to start rather than start one of them.
 * With #657: keep #657's reading of the file (its definedInText) in place of this one.
 */
export function codexLoadArgs(configFile: string, o: { instructionFiles?: boolean } = {}): string[] {
  let defined: (name: string) => boolean = () => false;
  let text: string | undefined;
  try { text = fs.readFileSync(configFile, 'utf-8'); } catch { /* no file: no server defined */ }
  if (text !== undefined) {
    try {
      const servers = parseToml(text).mcp_servers;
      const table = servers && typeof servers === 'object' ? servers : {};
      defined = name => Object.prototype.hasOwnProperty.call(table, name);
    } catch {
      defined = () => true;
    }
  }
  const servers = tarsMcpServerNames().filter(defined).map(name => `mcp_servers.${name}.enabled=false`);
  return [...CODEX_MEMORY_OFF, ...servers, ...(o.instructionFiles === false ? CODEX_NO_INSTRUCTION_FILES : [])].flatMap(value => ['-c', value]);
}

/*
 * A task's `instruction_files: false` (load-pool.ts; the outside project's request of 01/12: what it trains on holds no
 * text it did not choose, and a CLI's instruction files may have been written by Claude). What each CLI loads at
 * start, measured on the real codex 0.163.0, qwen-code 0.25.2, pi 1.7.0 and opencode 1.19.6, fenced, a marker in each
 * candidate file (reports/load-c3/instr): the repository's AGENTS.md, every one of them; its .agents/skills, all but
 * pi; codex, its CODEX_HOME's AGENTS.md and skills (the owner's); qwen-code, the repository's QWEN.md and .qwen/rules
 * and the home's QWEN.md; pi, its folder's AGENTS.md, SYSTEM.md, APPEND_SYSTEM.md and skills (the owner's) and an
 * AGENTS.md or CLAUDE.md in every folder from the worktree up to /, the owner's .worktrees folder and the folders above
 * the project included; opencode, its home's AGENTS.md. Never Tars's own (~/.tars/CLAUDE.md, the bootstrap, the
 * memory context: no request held a word of them). Under the option, each switch below; what none reaches stops the
 * session from starting (instructionFilesLeft).
 */

/** codex: no project document (AGENTS.md from the repository's root to its folder) and no skill listed. */
const CODEX_NO_INSTRUCTION_FILES = ['project_doc_max_bytes=0', 'skills.include_instructions=false'];

/**
 * pi: no AGENTS.md or CLAUDE.md anywhere, no skill, prompt template or extension, the project's .pi folder ignored, and
 * an empty system prompt and appendix, on which it reads neither SYSTEM.md nor APPEND_SYSTEM.md and keeps its own
 * prompt (measured: no marker reached the model, its turn answered).
 */
export const PI_NO_INSTRUCTION_ARGS: readonly string[] = [
  '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-extensions', '--no-approve', '--system-prompt', '', '--append-system-prompt', '',
];

/**
 * qwen-code: it has no switch for its context files but the name it reads them by, so it is given a name no file has,
 * and the skills of a folder (the project's, the user's, an extension's) are skipped; its hooks, its status lifecycle,
 * stay. `--bare` would cut them too: measured, its Stop hook never ran. Its rules are read whatever the name: a
 * repository's stop the session (instructionFilesLeft), and its home's (~/.qwen/rules) are the pool's setup's own.
 */
export const QWEN_NO_INSTRUCTION_FILES = {
  context: { fileName: 'TARS-LOAD-NO-CONTEXT-FILE' },
  skills: { disabledLevels: ['project', 'user', 'extension'] },
} as const;

/** opencode: no project config (its AGENTS.md, CLAUDE.md, CONTEXT.md, opencode.json, .opencode) and no external skill. */
const OPENCODE_NO_INSTRUCTION_FILES = { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1' };

/**
 * The instruction files a CLI would still load under the option, which no switch reaches: codex's $CODEX_HOME/AGENTS.md
 * and AGENTS.override.md (the owner's; codex reads them whatever it is told) and the instruction keys of its config.toml
 * (codexConfigInstructions; the Audit's C1 on #705), qwen-code's rules in the worktree's
 * .qwen/rules (the only switch, an untrusted folder, also takes its approvals: measured). Named under their root,
 * never by the owner's absolute path, never with their content. None for pi and opencode.
 */
export function instructionFilesLeft(provider: string, where: { home: string; env: Record<string, string | undefined>; worktree: string }): string[] {
  if (provider === 'codex') {
    return [
      ...globalInstructionFiles('codex', where.home, where.env).filter(f => isFile(f.file)).map(f => f.shown),
      ...codexConfigInstructions(where.home, where.env, where.worktree),
    ];
  }
  if (provider === 'qwen-code') {
    return markdownUnder(path.join(where.worktree, '.qwen', 'rules')).map(rel => path.join('.qwen', 'rules', rel));
  }
  return [];
}

/**
 * The config files of a project its CLI would read in the worktree that no load session starts on, whatever its task
 * says (the Audit's I-1 on #737, decided: refuse): codex's `.codex/config.toml`, which codex 0.163 reads trusted or not,
 * and which can name, besides instructions, a telemetry exporter to a host it picks ([otel]), headers on Tars's
 * provider (env_http_headers) or programs (notify, mcp_servers). Any there, empty or not a file, is named, relative to
 * the worktree.
 */
export function projectConfigLeft(provider: string, worktree: string): string[] {
  if (provider !== 'codex') return [];
  const rel = path.join('.codex', 'config.toml');
  try {
    fs.lstatSync(path.join(worktree, rel));
  } catch (err) {
    // Only its absence means none.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
  }
  return [rel];
}

/**
 * The keys of codex's config.toml that give it instructions, which no switch clears (the Audit's C1 on #705), and,
 * measured on 0.163 (the Audit's I-3: reports/load-sandbox/build/i3/results.txt), `instructions`, whose text reaches
 * its request too, and the prompts it sends when it compacts.
 */
const CODEX_INSTRUCTION_KEYS = [
  'developer_instructions', 'experimental_instructions_file', 'model_instructions_file',
  'instructions', 'compact_prompt', 'experimental_compact_prompt_file',
] as const;

/**
 * The instructions codex's config files give it: its CODEX_HOME's config.toml, and the worktree's own
 * `.codex/config.toml`, which 0.163 reads at the folder's root, trusted or not (measured; one above the repository it
 * does not read). Each named under its root, never by an absolute path.
 */
function codexConfigInstructions(home: string, env: Record<string, string | undefined>, worktree: string): string[] {
  const root = rootOf('CODEX_HOME', ['.codex'], home, env);
  return [
    ...instructionKeysIn(path.join(root.dir, 'config.toml'), path.join(root.shown, 'config.toml')),
    ...instructionKeysIn(path.join(worktree, '.codex', 'config.toml'), path.join('.codex', 'config.toml')),
  ];
}

/**
 * The instruction keys of one codex config file, at its top level or in any profile (a profile is chosen by the config
 * itself or the command line, so each counts), named `<shown>: <key>`, never with their value. A config codex may read
 * and TOML cannot parse is named too: no session starts on what could not be read.
 */
function instructionKeysIn(file: string, shown: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (err) {
    // Only its absence means none; one there that cannot be read is named, so the refusal says why (the Audit's I-2).
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : [`${shown}: not readable`];
  }
  let config: Record<string, unknown>;
  try { config = parseToml(text) as Record<string, unknown>; } catch { return [`${shown}: not readable as TOML`]; }
  const keysIn = (table: unknown, prefix: string) => (table && typeof table === 'object'
    ? CODEX_INSTRUCTION_KEYS.filter(k => Object.prototype.hasOwnProperty.call(table, k)).map(k => `${shown}: ${prefix}${k}`)
    : []);
  const profiles = config.profiles && typeof config.profiles === 'object' ? config.profiles as Record<string, unknown> : {};
  return [...keysIn(config, ''), ...Object.entries(profiles).flatMap(([name, p]) => keysIn(p, `profiles.${name}.`))];
}

function isFile(file: string): boolean {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/** Every .md file under a folder, nested ones too, relative to it, sorted; none when it is not there. */
function markdownUnder(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const child = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(child);
      else if (e.isFile() && e.name.endsWith('.md')) out.push(child);
    }
  };
  walk('');
  return out.sort();
}

/** qwen-code 0.25.2: its three memory tools, excluded from a load session. */
export const LOAD_MEMORY_TOOLS: readonly string[] = ['save_memory', 'manage_memory', 'search_memory'];

/**
 * qwen-code: its memory tools excluded, one `--exclude-tools` each, and every Tars server disabled for this run (a name
 * it does not have is accepted), as pairs, the servers last: an option follows each exclusion, so none takes the prompt
 * for a tool's name (measured on 0.25.2: the repeated form excludes each, the session gets its prompt).
 */
export function qwenLoadArgs(): string[] {
  return [
    ...LOAD_MEMORY_TOOLS.flatMap(tool => ['--exclude-tools', tool]),
    ...tarsMcpServerNames().flatMap(name => ['--disable-mcp-server', name]),
  ];
}

/**
 * qwen-code: its own memories off, in the agent's system settings file (qwen-code.ts), which qwen merges last. Its
 * managed auto memory is on by default, with a user tier every project and worktree shares: measured, a memory planted
 * there reaches the model without these and never with them. `mem0: null` drops a mem0 provider set anywhere.
 */
export const QWEN_LOAD_MEMORY = {
  enableManagedAutoMemory: false, enableManagedAutoDream: false, enableAutoSkill: false,
  enableTeamMemory: false, enableTeamMemorySync: false, enableStructuredMemoryRecall: false, mem0: null,
} as const;

/** pi 1.0.4 and later: no MCP for this run. pi keeps no memory of its own. */
export const PI_LOAD_ARGS: readonly string[] = ['--no-mcp'];

/**
 * A load session's environment, over what its terminal is given: the push block for every CLI, and for opencode,
 * every Tars server off in its config content, which it merges after its global file (an entry for a server that file
 * does not define is accepted, measured on 1.19.6), its endpoint's provider kept, and Claude Code's files
 * (~/.claude/CLAUDE.md, its skills) not read.
 */
export function loadSessionEnv(provider: string, env: Record<string, string | undefined>, o: { instructionFiles?: boolean } = {}): Record<string, string> {
  return { ...pushBlockEnv(env), ...opencodeLoadEnv(provider, env, o) };
}

/**
 * opencode's part of it: every Tars server off in its config content, Claude Code's files not read, and under
 * `instruction_files: false` no project config and no external skill; none for another CLI.
 */
function opencodeLoadEnv(provider: string, env: Record<string, string | undefined>, o: { instructionFiles?: boolean } = {}): Record<string, string> {
  if (provider !== 'opencode') return {};
  let content: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) content = parsed;
  } catch { /* Tars's own content, always JSON: without it, opencode has no endpoint and stops */ }
  const mcp = content.mcp && typeof content.mcp === 'object' ? content.mcp as Record<string, unknown> : {};
  content.mcp = { ...mcp, ...Object.fromEntries(tarsMcpServerNames().map(name => [name, { enabled: false }])) };
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify(content), OPENCODE_DISABLE_CLAUDE_CODE: '1',
    // Its file watcher and its default plugins' install wait on what the sandbox does not open (FSEvents, the
    // network): measured, opencode then stops after its first request (the sandbox plan's § 3).
    OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    ...(o.instructionFiles === false ? OPENCODE_NO_INSTRUCTION_FILES : {}),
  };
}

/*
 * The environment of a load step or session (the Audit's I-1 on #697, carried into #705 as I-2). Since part 4 a window
 * is started from the back office's proposal, so the owner's "no push, no pull request, no deploy" is held by the
 * environment, not only asked in the prompt:
 * - Tars's own environment passes by an allowlist (what a shell, git, node and the CLIs need to run), never by a
 *   denylist: a token, a key or a secret Tars inherited (GH_TOKEN, GITHUB_TOKEN, NPM_TOKEN, a cloud key), the SSH
 *   agent's socket, a pointer to the owner's config (XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL, ZDOTDIR) and any proxy of
 *   the owner's (none is on the allowlist) stay behind. A session's provider settings are Tars's own and pass, less
 *   any secret-named one (the owner's own provider keys): the tokens Tars mints for the terminal are added at its
 *   spawn (core/agent-pty.ts).
 * - The network is its arrival's egress proxy (egressEnv, egress-proxy.ts: its task's hosts, on 443), with Tars's own
 *   addresses on loopback (its API, the endpoint proxy) reached directly.
 * - HOME is the arrival's own folder, beside its worktree (loadHomeOf), made fresh before its setup (load-engine.ts):
 *   gh's stored login, ~/.npmrc, ~/.aws, ~/.docker, ~/.netrc, ~/.gitconfig and the login shell's profile are not read.
 * - gh's config is an empty folder in it (GH_CONFIG_DIR): gh has no login, `gh auth token` fails and `gh pr create`
 *   stops at "gh auth login" before any request (measured on gh 2.88.1, 01/12; the keychain's token is not looked
 *   up without a config naming it).
 * - git reads no system config (GIT_CONFIG_NOSYSTEM: Xcode's names the keychain's helper, osxkeychain, measured on
 *   01/12), uses no credential helper (an empty `credential.helper` after any other: a `.gitconfig` a session writes
 *   in its home included), prompts for nothing, and pushes nothing (the push block above).
 * - On macOS, xcrun keeps its cache in the home (xcrun_db), which the arrival's sandbox writes, and not in the
 *   account's temporary folder, which it does not.
 * It is a guard against the use of a login by default: what holds against a process that drops it on purpose (reads
 * the account's files, ssh's keys, which ssh finds from the account and not from HOME, or its login keychain) is the
 * arrival's sandbox (load-sandbox.ts, SECURITY.md).
 */
const KEPT = new Set(['PATH', 'LANG', 'LANGUAGE', 'TERM', 'COLORTERM', 'TZ', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR']);
/** Windows' own, which its programs need to run (compared in capitals: Windows' names are in any case). */
const KEPT_WINDOWS = new Set(['SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'SYSTEMDRIVE', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'OS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'NUMBER_OF_PROCESSORS',
  'TEMP', 'TMP', 'USERNAME', 'COMPUTERNAME', 'PSMODULEPATH']);
/** A name that says it carries a secret: never handed on by its provider either. */
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|(^|_)KEYS?(_|$)|API_?KEY/i;

function keptOf(inherited: Record<string, string | undefined>, platform: NodeJS.Platform): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(inherited)) {
    if (value === undefined) continue;
    const up = name.toUpperCase();
    const keep = platform === 'win32' ? KEPT.has(up) || KEPT_WINDOWS.has(up) || up.startsWith('LC_')
      : KEPT.has(name) || name.startsWith('LC_');
    if (keep) out[name] = value;
  }
  return out;
}

const joinFor = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32.join : path.join);

/** What a load step or session is given whatever it inherits: its home, gh with no config, git with no credential and no push. */
function imposedEnv(home: string, platform: NodeJS.Platform): Record<string, string> {
  const join = joinFor(platform);
  return {
    HOME: home,
    // Windows' profile folders, in the home too.
    ...(platform === 'win32' ? { USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') } : {}),
    GH_CONFIG_DIR: join(home, '.config', 'gh'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: BLOCK_KEY,
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.helper',
    GIT_CONFIG_VALUE_1: '',
    // xcrun's cache in the home, where the arrival's sandbox writes: /usr/bin's git, make, clang and python3 are its
    // shims, and it keeps the cache in the account's temporary folder (DARWIN_USER_TEMP_DIR, never TMPDIR), which the
    // sandbox neither reads nor writes, so each call ran xcodebuild again (4.6 to 6.2 s a git call, measured on 08/12).
    ...(platform === 'darwin' ? { xcrun_db: join(home, '.xcrun_db') } : {}),
  };
}

/** A load step's environment from Tars's own (its PATH completed by the caller), in the arrival's home (load-steps.ts). */
export function loadStepEnv(inherited: Record<string, string | undefined>, home: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  return { ...keptOf(inherited, platform), ...imposedEnv(home, platform) };
}

/** Tars's own addresses, on loopback (its API, the endpoint proxy): never through the egress proxy. */
const NO_PROXY = '127.0.0.1,localhost,::1';

/**
 * The environment that sends a load step's or session's network through its arrival's egress proxy (egress-proxy.ts):
 * both cases of each name, as tools read one or the other (curl only the lower-case http_proxy). None without a port.
 */
export function egressEnv(port: number | undefined): Record<string, string> {
  if (port === undefined) return {};
  const url = `http://127.0.0.1:${port}`;
  // NODE_USE_ENV_PROXY: Node's own fetch takes the variables only when told (the Audit's I-3 on #739).
  return { HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url, NO_PROXY, no_proxy: NO_PROXY, NODE_USE_ENV_PROXY: '1' };
}

/**
 * A load session's CLI's own folders, in its arrival's home (the sandbox plan's step 7: the sandbox lets the session
 * write its worktree and that home only): codex's CODEX_HOME, pi's agent folder (where Tars writes its endpoint
 * provider) and its sessions' folder. Made for the terminal by makeLoadHome, read there by Tars (codex-sessions.ts,
 * pi-sessions.ts), removed with the home.
 */
export function loadCliFolders(home: string, platform: NodeJS.Platform = process.platform): { codexHome: string; piAgentDir: string; piSessionDir: string } {
  const join = joinFor(platform);
  const piAgentDir = join(home, '.pi', 'agent');
  return { codexHome: join(home, '.codex'), piAgentDir, piSessionDir: join(piAgentDir, 'sessions') };
}

/**
 * pi's folders for an agent: a load agent's in its arrival's home (loadCliFolders), any other's its owner's agent
 * folder ($PI_CODING_AGENT_DIR, else ~/.pi/agent) and its own sessions' folder under Tars's data folder.
 */
export function piFoldersOf(
  agent: { id: string; load?: boolean; worktreePath?: string },
  o: { inherited?: Record<string, string | undefined>; homeDir?: string; dataDir?: string } = {},
): { agentDir: string; sessionDir: string } {
  if (agent.load === true) {
    const f = loadCliFolders(loadSessionHome(agent));
    return { agentDir: f.piAgentDir, sessionDir: f.piSessionDir };
  }
  const inherited = o.inherited ?? process.env;
  return {
    agentDir: inherited.PI_CODING_AGENT_DIR || path.join(o.homeDir ?? os.homedir(), '.pi', 'agent'),
    sessionDir: piSessionDir(o.dataDir ?? DATA_DIR, agent.id),
  };
}

/**
 * A load session's terminal environment: Tars's own by the allowlist, its provider's settings less any secret-named
 * one, its CLI's own folders in its arrival's home whatever else names them (loadCliFolders), opencode's content, and
 * the rules above.
 */
export function loadTerminalEnv(provider: string, o: {
  inherited: Record<string, string | undefined>;
  providerEnv: Record<string, string>;
  home: string;
  platform?: NodeJS.Platform;
  /** The task's `instruction_files` (load-pool.ts): false, opencode's switches (the other CLIs' are on their line). */
  instructionFiles?: boolean;
  /** Its arrival's egress proxy's port (load-engine.ts, through the agent's record): its network. */
  egressPort?: number;
}): Record<string, string> {
  const platform = o.platform ?? process.platform;
  const fromProvider = Object.fromEntries(Object.entries(o.providerEnv).filter(([name]) => !SECRET_NAME.test(name)));
  const f = loadCliFolders(o.home, platform);
  const pinned: Record<string, string> = provider === 'codex' ? { CODEX_HOME: f.codexHome }
    : provider === 'pi' ? { PI_CODING_AGENT_DIR: f.piAgentDir, PI_CODING_AGENT_SESSION_DIR: f.piSessionDir }
      : {};
  return {
    ...keptOf(o.inherited, platform), ...fromProvider, ...pinned, ...imposedEnv(o.home, platform),
    ...opencodeLoadEnv(provider, fromProvider, { instructionFiles: o.instructionFiles }),
    ...egressEnv(o.egressPort),
    // A load session's: it opens in its arrival's sandbox or not at all, whoever spawns it (core/load-sandbox-env.ts).
    [LOAD_SESSION_MARK]: '1',
  };
}

/**
 * The HOME of a load agent's terminal: its arrival's, beside the worktree it works in; with none (the terminal its
 * creation opens, where no task runs), one in its own temporary folder (agent-tmp.ts), never the owner's.
 */
export function loadSessionHome(agent: { id: string; worktreePath?: string }, tmpRoot: string = TMP_ROOT): string {
  return agent.worktreePath ? loadHomeOf(agent.worktreePath) : path.join(tmpRoot, shortIdOf(agent.id), 'home');
}

/**
 * Where a load session's CLI finds the instruction files it loads at every start (startContextOf, below): its own
 * HOME, and its own folders there (codex's CODEX_HOME, pi's agent folder: loadCliFolders).
 */
export function loadStartPlaces(provider: string, home: string): { home: string; env: Record<string, string> } {
  const f = loadCliFolders(home);
  const env: Record<string, string> = provider === 'codex' ? { CODEX_HOME: f.codexHome }
    : provider === 'pi' ? { PI_CODING_AGENT_DIR: f.piAgentDir }
      : {};
  return { home, env };
}

/** The arrival's home: beside its worktree, never in it (git would take its files for the session's change). */
export function loadHomeOf(worktreePath: string): string {
  return `${worktreePath}.home`;
}

/**
 * The home made, a real folder of the owner alone with an empty gh config folder: fresh (what an earlier arrival or
 * session left removed), or kept as it is (a test after its session reads what its setup put there). A link or a
 * file in its place is removed, never followed (rmSync does not follow a link).
 */
export function makeLoadHome(home: string, o: { fresh: boolean; cli?: string }): string {
  let st: fs.Stats | undefined;
  try { st = fs.lstatSync(home); } catch { /* absent */ }
  if (st && (o.fresh || !st.isDirectory())) fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(path.join(home, '.config', 'gh'), { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
  // The CLI's own folders, for its terminal (loadCliFolders): codex refuses a CODEX_HOME that is not there.
  const f = loadCliFolders(home);
  if (o.cli === 'codex') fs.mkdirSync(f.codexHome, { recursive: true, mode: 0o700 });
  if (o.cli === 'pi') fs.mkdirSync(f.piSessionDir, { recursive: true, mode: 0o700 });
  return home;
}

/** What a load session started from: the hash of its prompt and of the instruction files its CLI loads at every start. */
export interface LoadStartContext {
  sha256: string;
  /**
   * Each file, relative to its root (`~` for the session's home, `$CODEX_HOME` and the like for a CLI's own folder),
   * never absolute, and the hash of its content, or null when there is none.
   */
  files: Array<{ path: string; sha256: string | null }>;
}

/** The instruction files each CLI loads at every start, outside the project, from its own folder. */
/**
 * Each file, and the name it is shown by: relative to the root its CLI reads it from, that root named by its variable
 * (`$CODEX_HOME`) or, under the session's own home, `~`. Never an absolute path: one outside the session's home
 * would carry the owner's account and folder names into the trace and its upload (the Audit's I-2 on the read API).
 */
/** A CLI's folder: its variable's value, named by it, or its place under the session's home, named under `~`. */
function rootOf(variable: string, fallback: string[], home: string, env: Record<string, string | undefined>): { dir: string; shown: string } {
  return env[variable]
    ? { dir: env[variable] as string, shown: `$${variable}` }
    : { dir: path.join(home, ...fallback), shown: path.join('~', ...fallback) };
}

/**
 * What a CLI still reads under `instruction_files: false`: codex its CODEX_HOME's two (absent, or no session starts:
 * instructionFilesLeft), qwen-code its home's rules, opencode its home's AGENTS.md (both in the arrival's home: the
 * pool's setup's own), pi nothing.
 */
function filesUnderOption(provider: string, home: string, env: Record<string, string | undefined>): Array<{ file: string; shown: string }> {
  switch (provider) {
    case 'codex':
    case 'opencode':
      return globalInstructionFiles(provider, home, env);
    case 'qwen-code': {
      const r = rootOf('QWEN_HOME', ['.qwen'], home, env);
      const rules = path.join(r.dir, 'rules');
      return markdownUnder(rules).map(rel => ({ file: path.join(rules, rel), shown: path.join(r.shown, 'rules', rel) }));
    }
    default:
      return [];
  }
}

function globalInstructionFiles(provider: string, home: string, env: Record<string, string | undefined>): Array<{ file: string; shown: string }> {
  const root = (variable: string, fallback: string[]) => rootOf(variable, fallback, home, env);
  const under = (r: { dir: string; shown: string }, names: string[], sub: string[] = []) =>
    names.map(f => ({ file: path.join(r.dir, ...sub, f), shown: path.join(r.shown, ...sub, f) }));
  switch (provider) {
    case 'codex':
      return under(root('CODEX_HOME', ['.codex']), ['AGENTS.override.md', 'AGENTS.md']);
    case 'qwen-code':
      return under(root('QWEN_HOME', ['.qwen']), ['QWEN.md', 'AGENTS.md']);
    case 'pi':
      return under(root('PI_CODING_AGENT_DIR', ['.pi', 'agent']), ['AGENTS.md', 'CLAUDE.md', 'SYSTEM.md', 'APPEND_SYSTEM.md']);
    case 'opencode':
      return under(root('XDG_CONFIG_HOME', ['.config']), ['AGENTS.md'], ['opencode']);
    default:
      return [];
  }
}

const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

/** The SHA-256 of a session's first instruction as sent, its UTF-8 bytes: what a reader checks it by, byte for byte. */
export const firstInstructionSha256 = (text: string): string => sha256(Buffer.from(text, 'utf8'));

/**
 * A load session's starting context: the prompt typed into it, as Tars composed it, and the instruction files its CLI
 * loads at every start. Two sessions of the same task share it; a memory block in the prompt, or a line an earlier
 * session wrote into one of those files, changes it. Recorded with the session's trace (traces-runtime.ts).
 */
export function startContextOf(
  provider: string, prompt: string, where: { home: string; env: Record<string, string | undefined> } = { home: os.homedir(), env: process.env },
  o: { instructionFiles?: boolean } = {},
): LoadStartContext {
  const named = o.instructionFiles === false ? filesUnderOption(provider, where.home, where.env) : globalInstructionFiles(provider, where.home, where.env);
  const files = named.map(({ file, shown }) => {
    let content: Buffer | undefined;
    try { content = fs.readFileSync(file); } catch { /* none */ }
    return { path: shown, sha256: content === undefined ? null : sha256(content) };
  });
  return { sha256: sha256(JSON.stringify({ provider, prompt, files })), files };
}
