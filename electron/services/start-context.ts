/**
 * A session's starting context: the instruction files its harness loads at its start, and what Tars injects itself
 * at that start, each by a typed label and its SHA-256, and one hash over the lot. Kept in the start of every traced
 * session (`start.startContext`, traces-runtime.ts), in the shape of a load session's `outcome.load.startContext`, and
 * never under `outcome.load`, which only a load session has.
 *
 * A label never holds a path of this machine (the owner's account and folder names would go into the trace and its
 * upload). It is typed, and written with `/` on every system:
 * - `repo:` a file read from the session's folder or a folder above it, named from the session's folder
 *   (`repo:AGENTS.md`, `repo:../CLAUDE.md`);
 * - `user:` the CLI's own file, named from `~`, or from its variable when that points outside the home
 *   (`user:~/.codex/AGENTS.md`, `user:$CODEX_HOME/AGENTS.md`);
 * - `tars:` what Tars has the CLI read (`tars:CLAUDE.md`, `tars:orchestrator-instructions`) or injects itself
 *   (`tars:agent-guide`, `tars:memory`, `tars:bootstrap`), hashed as Tars injects it.
 *
 * The files of the session's folder and of the CLI's own folder are always listed, a null hash for one that is absent;
 * a folder above the session's lists only the files it holds, so the list does not grow with the folder's depth.
 *
 * What each harness reads at its start, from its docs and the load window's lists (load-session.ts on the
 * feat/load-window-* branches):
 * - claude (and every provider that runs the claude binary): CLAUDE.md and CLAUDE.local.md in its folder and each one
 *   above, .claude/CLAUDE.md, the user's CLAUDE.md in its config folder (CLAUDE_CONFIG_DIR, else ~/.claude),
 *   ~/.tars/CLAUDE.md when Tars has it read (`--add-dir` with CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD), and the
 *   file of `--append-system-prompt-file`, the orchestrator's instructions, the only file Tars passes there;
 * - codex: AGENTS.override.md, else AGENTS.md, in each folder from the repository's root down, and in CODEX_HOME;
 * - gemini: GEMINI.md up to the repository's root, and ~/.gemini/GEMINI.md;
 * - qwen: QWEN.md and AGENTS.md up to the repository's root, and in ~/.qwen (QWEN_HOME);
 * - pi: AGENTS.md and CLAUDE.md in its folder and each one above, and its agent folder's four;
 * - opencode: AGENTS.md and CLAUDE.md up to the repository's root, and its config folder's AGENTS.md.
 * Any other harness (amp, grok) lists none: what Tars injects is still listed.
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { START_NOTE_MS } from '../core/session-start';

export interface StartContextFile { path: string; sha256: string | null }
export interface StartContext { sha256: string; files: StartContextFile[] }

/** What Tars injects itself, by its label. */
export const INJECTED = {
  guide: 'tars:agent-guide',
  memory: 'tars:memory',
  bootstrap: 'tars:bootstrap',
  orchestrator: 'tars:orchestrator-instructions',
} as const;
export type Injected = keyof typeof INJECTED;

export interface StartPlaces {
  /** The binary the terminal runs (providers' binaryName): claude, codex, gemini, qwen, pi, opencode... */
  binary: string;
  /** The session's folder. */
  cwd: string;
  home: string;
  /** The terminal's environment. */
  env: Record<string, string | undefined>;
  /** Its command line: the shell command, or the program's arguments. */
  args?: string[] | string;
  /** Tars's data folder (~/.tars). */
  dataDir: string;
}

const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const slashed = (p: string) => p.split(path.sep).join('/');

interface Named { file: string; label: string }

/** A folder of the CLI's: its variable's value, or its place under the home; labelled from `~` when under the home. */
function cliRoot(variable: string | null, fallback: string[], home: string, env: StartPlaces['env']): { dir: string; label: string } {
  const set = variable ? env[variable]?.trim() : undefined;
  const dir = set ? path.resolve(set) : path.join(home, ...fallback);
  const rel = path.relative(home, dir);
  const underHome = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  return { dir, label: underHome ? slashed(path.join('~', rel)) : `$${variable}` };
}

const under = (r: { dir: string; label: string }, names: string[]): Named[] =>
  names.map(n => ({ file: path.join(r.dir, n), label: `user:${r.label}/${n}` }));

/** The repository's root above a folder (a `.git` folder or file), or null. */
function repoRoot(cwd: string): string | null {
  for (let d = cwd; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/**
 * The project's files: each name in the session's folder, then, in each folder above up to `stop` (the filesystem's
 * root when null), those present. `oneOf`: only the first of the names present in a folder above counts (codex).
 */
function projectFiles(cwd: string, names: string[], stop: string | null | 'root', oneOf = false): Named[] {
  const label = (file: string) => {
    const rel = slashed(path.relative(cwd, file));
    return `repo:${rel}`;
  };
  const out: Named[] = names.map(n => ({ file: path.join(cwd, n), label: label(path.join(cwd, n)) }));
  if (stop === null || stop === cwd) return out;
  for (let d = path.dirname(cwd); ; d = path.dirname(d)) {
    const present = names.map(n => path.join(d, n)).filter(f => fs.existsSync(f));
    for (const f of oneOf ? present.slice(0, 1) : present) out.push({ file: f, label: label(f) });
    if (d === stop || path.dirname(d) === d) break;
  }
  return out;
}

/** The instruction files a harness loads at its start, each with its label. */
export function instructionFilesOf(p: StartPlaces): Named[] {
  const { cwd, home, env } = p;
  const upToRepo = repoRoot(cwd);
  switch (p.binary) {
    case 'claude': {
      const files = projectFiles(cwd, ['CLAUDE.md', 'CLAUDE.local.md'], 'root');
      files.splice(2, 0, { file: path.join(cwd, '.claude', 'CLAUDE.md'), label: 'repo:.claude/CLAUDE.md' });
      files.push(...under(cliRoot('CLAUDE_CONFIG_DIR', ['.claude'], home, env), ['CLAUDE.md']));
      if (env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD === '1') files.push({ file: path.join(p.dataDir, 'CLAUDE.md'), label: 'tars:CLAUDE.md' });
      const appended = appendSystemPromptFileOf(p.args);
      if (appended) files.push({ file: appended, label: INJECTED.orchestrator });
      return files;
    }
    case 'codex':
      return [
        ...projectFiles(cwd, ['AGENTS.override.md', 'AGENTS.md'], upToRepo, true),
        ...under(cliRoot('CODEX_HOME', ['.codex'], home, env), ['AGENTS.override.md', 'AGENTS.md']),
      ];
    case 'gemini':
      return [...projectFiles(cwd, ['GEMINI.md'], upToRepo), ...under(cliRoot(null, ['.gemini'], home, env), ['GEMINI.md'])];
    case 'qwen':
      return [...projectFiles(cwd, ['QWEN.md', 'AGENTS.md'], upToRepo), ...under(cliRoot('QWEN_HOME', ['.qwen'], home, env), ['QWEN.md', 'AGENTS.md'])];
    case 'pi':
      return [
        ...projectFiles(cwd, ['AGENTS.md', 'CLAUDE.md'], 'root'),
        ...under(cliRoot('PI_CODING_AGENT_DIR', ['.pi', 'agent'], home, env), ['AGENTS.md', 'CLAUDE.md', 'SYSTEM.md', 'APPEND_SYSTEM.md']),
      ];
    case 'opencode': {
      const config = cliRoot('XDG_CONFIG_HOME', ['.config'], home, env);
      return [
        ...projectFiles(cwd, ['AGENTS.md', 'CLAUDE.md'], upToRepo),
        { file: path.join(config.dir, 'opencode', 'AGENTS.md'), label: `user:${config.label}/opencode/AGENTS.md` },
      ];
    }
    default:
      return [];
  }
}

/** Each file's label and the hash of its bytes, or null when it cannot be read. */
export function hashedFiles(named: Named[]): StartContextFile[] {
  return named.map(({ file, label }) => {
    let content: Buffer | undefined;
    try { content = fs.readFileSync(file); } catch { /* absent */ }
    return { path: label, sha256: content === undefined ? null : sha256(content) };
  });
}

/** The context: its files, and one hash over the harness and every label and hash, in their order. */
export function startContextOf(harness: string, files: StartContextFile[]): StartContext {
  return { sha256: sha256(JSON.stringify({ harness, files })), files };
}

/** What Tars injects, hashed as it is injected: its UTF-8 bytes. */
export function injectedEntry(what: Injected, text: string): StartContextFile {
  return { path: INJECTED[what], sha256: sha256(Buffer.from(text, 'utf8')) };
}

/** The list with an injection added, once: a label already there keeps its first hash (the list itself comes back). */
export function withInjected(files: StartContextFile[], entry: StartContextFile): StartContextFile[] {
  return files.some(f => f.path === entry.path) ? files : [...files, entry];
}

/**
 * The file a command line hands claude with --append-system-prompt-file, quoted as the providers quote it: in single
 * quotes, a quote inside as '\''.
 */
export function appendSystemPromptFileOf(args: string[] | string | undefined): string | undefined {
  if (!args) return undefined;
  const line = Array.isArray(args) ? args.join(' ') : args;
  const m = /--append-system-prompt-file '((?:[^']|'\\'')*)'/.exec(line);
  return m ? m[1].replace(/'\\''/g, "'") : undefined;
}

/** What Tars put in a first prompt before the terminal it goes to was spawned, by agent. */
const owed = new Map<string, { at: number; entries: StartContextFile[] }>();

/**
 * The agent's session already open, which takes an injection when it has no entry of its label yet, and says so
 * (traces-runtime.ts): the window's Start opens the terminal before it composes the prompt.
 */
type OpenSessionSink = (agentId: string, entry: StartContextFile) => boolean;
let openSession: OpenSessionSink | undefined;
export function setOpenSessionSink(sink: OpenSessionSink | undefined): void {
  openSession = sink;
}

/**
 * Tars injects this into the prompt a session starts on (agent-guide.ts guideForPrompt, the memory): to the agent's
 * session already open when it takes it, else to the next spawn of its terminal (the API's path composes the prompt
 * before it spawns).
 */
export function notePromptInjection(agentId: string, what: Injected, text: string, now: number = Date.now()): void {
  const entry = injectedEntry(what, text);
  if (openSession?.(agentId, entry)) return;
  const held = owed.get(agentId);
  const fresh = held && now - held.at <= START_NOTE_MS ? held : { at: now, entries: [] };
  fresh.entries = withInjected(fresh.entries, entry);
  owed.set(agentId, fresh);
}

/** What the next spawn of an agent's terminal was injected, once; nothing past its window (core/session-start.ts). */
export function takePromptInjections(agentId: string, now: number = Date.now()): StartContextFile[] {
  const held = owed.get(agentId);
  owed.delete(agentId);
  return held && now - held.at <= START_NOTE_MS ? held.entries : [];
}
