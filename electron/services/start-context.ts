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
 * - `user:` the CLI's own file, named from `~` (`user:~/.codex/AGENTS.md`), or by its variable whenever that is set,
 *   under the home or not (`user:$CODEX_HOME/AGENTS.md`): the folder's name is then the user's choice;
 * - `tars:` what Tars has the CLI read (`tars:CLAUDE.md`, `tars:orchestrator-instructions`) or injects itself
 *   (`tars:agent-guide`, `tars:memory`, `tars:bootstrap`), hashed as Tars injects it;
 * - `#` after a label names what a file holds rather than where it is: a config key (`user:~/.codex/config.toml#developer_instructions`),
 *   or a file another imports (`repo:QWEN.md#import-1`), so a file outside these folders is hashed without its path.
 *
 * What a label does hold, past its type and the CLI's folder: the names of the files and folders inside the folders a
 * CLI reads, as the user or the project named them (a skill's folder, a rule's file and sub-folders, a fallback file
 * name a config gives), and qwen's project memory folder as `{project}`. Never a folder above the session's by name,
 * never a path of a link's target, never an absolute path.
 *
 * A hash is the SHA-256 of the file's bytes in hex; null when the file is absent (ENOENT, ENOTDIR); `unreadable` when
 * it is there and is not a regular file Tars can read (a folder, a FIFO or a device in its place, no permission, over
 * MAX_FILE_BYTES, a config that does not parse), for a skills or rules folder that could not be listed, and for one
 * whose walk stopped at WALK_LIMITS; `unresolved` for what a config names and Tars does not follow (opencode's
 * `instructions`, `skills.paths` and `skills.urls`). A reader takes neither for absent. A file is read through a
 * descriptor opened without blocking and checked on it: a FIFO in a file's place does not hold the main process.
 *
 * The files of the session's folder and of the CLI's own folder are always listed, a null hash for one that is absent;
 * a folder above the session's lists only the files it holds, so the list does not grow with the folder's depth. A
 * skill is its SKILL.md (the file the CLI reads to list it), never its folder or the files beside it.
 *
 * What each traced harness reads at its start, measured on 11/12 at its pinned version (HARNESS_SUPPORT,
 * handlers/traces-handlers.ts), launched as Tars launches it on an endpoint, a marker in every candidate file
 * (reports/start-context-instr/instr2.sh and results.txt in the project's folder):
 * - codex 0.163.0: AGENTS.override.md, else AGENTS.md, else config.toml's project_doc_fallback_filenames, one per
 *   folder from the repository's root to the session's; .agents/skills and .codex/skills in the same folders; in
 *   CODEX_HOME AGENTS.override.md, else AGENTS.md, and skills/, with skills/.system, where codex writes its embedded
 *   skills at its start (it empties the folder first: a skill put there is gone); ~/.agents/skills; config.toml's
 *   model_instructions_file (or experimental_instructions_file) and developer_instructions. A skill at any depth
 *   below its skills folder (group/name/SKILL.md). No @ import, no prompts/.
 * - qwen-code 0.25.2: QWEN.md and AGENTS.md (or settings' context.fileName) in each folder from the repository's root
 *   to the session's, and in ~/.qwen (QWEN_HOME), with what they import with @ inside their repository, five deep;
 *   every .md under .qwen/rules in those folders and under ~/.qwen/rules, conditional ones too, in folders at any depth,
 *   neither a linked rule file nor a linked folder under it (its walk reads the entries' own types); .qwen/skills and
 *   .agents/skills of the session's folder only, ~/.qwen/skills, ~/.agents/skills, one level (a skill in a group
 *   folder is not read); its auto memory's two MEMORY.md, the user's and the project's (qwenMemory), not the
 *   project folder's own .qwen/memory. Nothing below the session's folder.
 * - pi 1.5.2: AGENTS.md, else CLAUDE.md, in each folder up to the filesystem's root and in its agent folder
 *   (PI_CODING_AGENT_DIR, else ~/.pi/agent), with that folder's SYSTEM.md and APPEND_SYSTEM.md and skills/ at any
 *   depth; ~/.agents/skills at any depth. Not the project's .pi/ files, nor its skills.
 * - opencode 1.19.6: every AGENTS.md from the session's folder to the repository's root, or every CLAUDE.md there when
 *   there is none, or every CONTEXT.md when there is neither; OPENCODE_CONFIG_DIR's AGENTS.md when it is set (it
 *   replaces the config folder's), else its config folder's, else ~/.claude/CLAUDE.md; .opencode/skills,
 *   .opencode/skill, .agents/skills and .claude/skills in the same folders, skills and skill in its config folder, in
 *   ~/.opencode and in OPENCODE_CONFIG_DIR, ~/.agents/skills, ~/.claude/skills, each at any depth; the skills of a
 *   config's skills.paths. Not ~/.opencode/AGENTS.md. A config's `instructions`, `skills.paths` and `skills.urls` are
 *   listed `unresolved`.
 * Read from the CLIs' own code, not measured: codex's AGENTS.override.md and its experimental_instructions_file and
 * instructions keys; pi's CLAUDE.md fallback; qwen's QWEN_CODE_MEMORY_BASE_DIR and QWEN_RUNTIME_DIR (and, not listed,
 * QWEN_CODE_MEMORY_LOCAL, its project-scope switch and its team memory); a rules folder that is itself a link (read,
 * as qwen's readdir follows it); the configs in ~/.opencode and OPENCODE_CONFIG_DIR; opencode's skills.urls (fetched).
 * A skill codex keeps out of the model's list (agents/openai.yaml, allow_implicit_invocation false) is listed: codex
 * reads it, and it can be called by name. Listing more than a CLI reads is safe; listing less is not.
 * Not traced (no endpoint harness), from their docs and the load window's lists, not measured: claude (and every
 * provider on the claude binary): CLAUDE.md and CLAUDE.local.md in its folder and each one above, .claude/CLAUDE.md, the
 * user's CLAUDE.md in its config folder (CLAUDE_CONFIG_DIR, else ~/.claude), ~/.tars/CLAUDE.md when Tars has it read
 * (`--add-dir` with CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD), and the file of `--append-system-prompt-file`, the
 * orchestrator's instructions; gemini: GEMINI.md up to the repository's root, and ~/.gemini/GEMINI.md. Any other harness
 * lists none: what Tars injects is still listed.
 *
 * Read at the terminal's spawn, before the CLI reads them: a file changed between the two, or later in the session, is
 * not followed.
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { parse as parseToml } from 'smol-toml';
import { START_NOTE_MS } from '../core/session-start';

export interface StartContextFile { path: string; sha256: string | null }
export interface StartContext { sha256: string; files: StartContextFile[] }

/** A file that is there and could not be read, or a folder that could not be listed: never absent. */
export const UNREADABLE = 'unreadable';
/** What a config names and Tars does not follow: never absent. */
export const UNRESOLVED = 'unresolved';

/**
 * How far a walk of a skills or rules folder goes (walkFolder): folders below it, entries read, rows given. It runs on
 * the main process at a terminal's spawn, so it is bounded whatever the folder holds or links to.
 */
export const WALK_LIMITS = { depth: 8, entries: 4000, rows: 200 } as const;

/** A file over this size is `unreadable`, never read: no instruction file comes near it. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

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

/** A file to hash, a text to hash as it is, or a state already known; each under its label. */
interface Named { label: string; file?: string; text?: string; state?: typeof UNREADABLE | typeof UNRESOLVED }

/** Whether an error means the file is not there (null), rather than there and unreadable. */
const isAbsent = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException)?.code ?? '');

/** A path's state: a file, absent, or there and not a file Tars can read (a folder, no permission). */
function presence(file: string): 'file' | 'absent' | 'other' {
  try {
    return fs.statSync(file).isFile() ? 'file' : 'other';
  } catch (err) {
    return isAbsent(err) ? 'absent' : 'other';
  }
}

/** A folder of the CLI's and its label: the folder its variable names, labelled by the variable whenever it is set
 * (its value is the user's choice of name, under the home or not), else its place under the home, from `~`. */
interface Root { dir: string; label: string }
const homeRoot = (home: string, ...parts: string[]): Root => ({ dir: path.join(home, ...parts), label: slashed(path.join('~', ...parts)) });
function cliRoot(variable: string | null, fallback: string[], home: string, env: StartPlaces['env']): Root {
  const set = variable ? env[variable]?.trim() : undefined;
  return set ? { dir: path.resolve(set), label: `$${variable}` } : homeRoot(home, ...fallback);
}
/** The folder the first of these variables that is set names, labelled by it; else none. */
function setRoot(variables: string[], env: StartPlaces['env']): Root | undefined {
  const variable = variables.find(v => env[v]?.trim());
  return variable ? { dir: path.resolve(env[variable]!.trim()), label: `$${variable}` } : undefined;
}

const under = (r: Root, names: string[]): Named[] =>
  names.map(n => ({ file: path.join(r.dir, n), label: `user:${r.label}/${n}` }));

/**
 * One file per folder (codex, pi): the names up to the first one there, the absent ones before it listed null, the
 * ones after it left out (the CLI does not read them); each of them, absent, when none is there.
 */
function upToFirst(all: Named[]): Named[] {
  const i = all.findIndex(n => presence(n.file!) !== 'absent');
  return i < 0 ? all : all.slice(0, i + 1);
}

/** The repository's root above a folder (a `.git` folder or file), or null. */
function repoRoot(cwd: string): string | null {
  for (let d = cwd; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/** The folders from the session's up to `stop` (the filesystem's root for 'root'; the session's alone for null). */
function foldersUp(cwd: string, stop: string | null | 'root'): string[] {
  const out = [cwd];
  if (stop === null || stop === cwd) return out;
  for (let d = path.dirname(cwd); ; d = path.dirname(d)) {
    out.push(d);
    if (d === stop || path.dirname(d) === d) break;
  }
  return out;
}

const repoLabel = (cwd: string, file: string) => `repo:${slashed(path.relative(cwd, file))}`;

/**
 * The project's files: each name in the session's folder, then, in each folder above up to `stop`, those present.
 * `oneOf`: only the first of the names present in a folder counts (codex, pi), as upToFirst in the session's folder.
 */
function projectFiles(cwd: string, names: string[], stop: string | null | 'root', oneOf = false): Named[] {
  const out: Named[] = [];
  for (const d of foldersUp(cwd, stop)) {
    const all = names.map(n => ({ file: path.join(d, n), label: repoLabel(cwd, path.join(d, n)) }));
    if (d === cwd) out.push(...(oneOf ? upToFirst(all) : all));
    else {
      const there = all.filter(n => presence(n.file) !== 'absent');
      out.push(...(oneOf ? there.slice(0, 1) : there));
    }
  }
  return out;
}

/** The entries of a folder, sorted; null when it is absent; UNREADABLE when it cannot be listed. */
function entriesOf(dir: string): fs.Dirent[] | null | typeof UNREADABLE {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch (err) {
    return isAbsent(err) ? null : UNREADABLE;
  }
}

const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/**
 * A walk of a rules or skills folder, on the main process at a terminal's spawn:
 * - `rules`: every regular .md file, in folders at any depth; a link, to a file or a folder, is neither read nor
 *   followed, as qwen's collectMdFiles reads neither (its readdir's entry types; measured: a linked rules folder and a
 *   linked rule file are not sent). The rules folder itself may be a link: it is read, as qwen reads it.
 * - `skills`: each folder's SKILL.md (the file the CLI reads to list it, never the files beside it), and below it at
 *   any depth (codex, pi, opencode); a link to a folder gives its SKILL.md, and is walked below only when its real
 *   path stays inside the skills folder.
 * - `skills-one-level`: each folder's SKILL.md, a linked one's too, nothing below (qwen).
 * Past WALK_LIMITS' entries or rows it stops, and past its depth it leaves that branch: the rows found are kept, and
 * one `unreadable` row under the folder's label says the rest was not read. A folder below that cannot be listed is one `unreadable` row under its own label.
 */
function walkFolder(top: string, label: string, kind: 'rules' | 'skills' | 'skills-one-level'): Named[] {
  const first = entriesOf(top);
  if (first === null) return [];
  if (first === UNREADABLE) return [{ label, state: UNREADABLE }];
  const out: Named[] = [];
  let read = 0;
  let over = false; // past the entries or the rows: the walk stops
  let cut = false; // past the depth: that branch is left, the rest is read
  let realTop: string | undefined;
  const staysInside = (dir: string) => {
    try {
      realTop ??= fs.realpathSync(top);
      const rel = path.relative(realTop, fs.realpathSync(dir));
      return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
    } catch {
      return false;
    }
  };
  const add = (n: Named) => { if (out.length >= WALK_LIMITS.rows) over = true; else out.push(n); };
  const visit = (dir: string, dirLabel: string, entries: fs.Dirent[], depth: number): void => {
    for (const e of entries) {
      if (over) return;
      if (++read > WALK_LIMITS.entries) { over = true; return; }
      const file = path.join(dir, e.name);
      const fileLabel = `${dirLabel}/${e.name}`;
      if (kind === 'rules') {
        if (e.isFile() && e.name.endsWith('.md')) add({ file, label: fileLabel });
        else if (e.isDirectory()) descend(file, fileLabel, depth + 1);
        continue;
      }
      const linked = e.isSymbolicLink();
      if (!e.isDirectory() && !(linked && isDir(file))) continue;
      const skill = path.join(file, 'SKILL.md');
      if (presence(skill) !== 'absent') add({ file: skill, label: `${fileLabel}/SKILL.md` });
      if (kind === 'skills' && (!linked || staysInside(file))) descend(file, fileLabel, depth + 1);
    }
  };
  const descend = (dir: string, dirLabel: string, depth: number): void => {
    if (over) return;
    const entries = entriesOf(dir);
    if (entries === null || (entries !== UNREADABLE && entries.length === 0)) return;
    if (depth > WALK_LIMITS.depth) { cut = true; return; }
    if (entries === UNREADABLE) add({ label: dirLabel, state: UNREADABLE });
    else visit(dir, dirLabel, entries, depth);
  };
  visit(top, label, first, 0);
  if (over || cut) out.push({ label, state: UNREADABLE });
  return out;
}

/** The project's skills folders in each folder from the session's to `stop`. */
const projectSkills = (cwd: string, stop: string | null, folders: string[], kind: 'skills' | 'skills-one-level' = 'skills'): Named[] =>
  foldersUp(cwd, stop).flatMap(d => folders.flatMap(f => walkFolder(path.join(d, f), repoLabel(cwd, path.join(d, f)), kind)));

const userSkills = (r: Root, folder = 'skills', kind: 'skills' | 'skills-one-level' = 'skills'): Named[] =>
  walkFolder(path.join(r.dir, folder), `user:${r.label}/${folder}`, kind);

/** A JSON file that may hold comments (opencode.jsonc, qwen's settings): parsed, or undefined. */
function parseJsonc(text: string): unknown {
  try { return JSON.parse(text); } catch { /* comments, below */ }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) return undefined;
      i++;
    } else out += c;
  }
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')); } catch { return undefined; }
}

/**
 * A regular file's bytes; null when it is absent; UNREADABLE when it is there and is anything else (a folder, a FIFO,
 * a device), cannot be read, or is over MAX_FILE_BYTES. Opened without blocking (a FIFO's open waits for a writer) and
 * checked on its descriptor, so a file swapped for a FIFO between a check and the read cannot block the main process.
 */
function readRegular(file: string): Buffer | null | typeof UNREADABLE {
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch (err) {
    return isAbsent(err) ? null : UNREADABLE;
  }
  try {
    const stat = fs.fstatSync(fd);
    return stat.isFile() && stat.size <= MAX_FILE_BYTES ? fs.readFileSync(fd) : UNREADABLE;
  } catch {
    return UNREADABLE;
  } finally {
    fs.closeSync(fd);
  }
}

/** A file's text; null when absent; false when it is there and cannot be read (readRegular). */
function textOf(file: string): string | null | false {
  const bytes = readRegular(file);
  return bytes === null ? null : bytes === UNREADABLE ? false : bytes.toString('utf8');
}

/**
 * What qwen imports with @ into a context file it loads (its findImports): an @ at the start or after a space, then
 * a path up to the next space, starting with `.`, `/` or a letter, resolved from the importing file's folder, kept
 * inside its repository (or its folder when it is in none), five deep, each file once. One that is not there is left.
 */
function qwenImports(importer: Named, seen: Set<string>, depth = 0): Named[] {
  if (!importer.file || depth >= 5) return [];
  const text = textOf(importer.file);
  if (typeof text !== 'string') return [];
  const base = path.dirname(importer.file);
  const top = repoRoot(base) ?? base;
  const out: Named[] = [];
  let rank = 0;
  for (const m of text.matchAll(/(?:^|[ \t\r\n])@([^ \t\r\n]+)/g)) {
    const ref = m[1];
    if (!/^[./A-Za-z]/.test(ref) || /^(file|https?):\/\//.test(ref)) continue;
    const file = path.resolve(base, ref);
    const rel = path.relative(top, file);
    if (rel.startsWith('..') || path.isAbsolute(rel) || seen.has(file) || presence(file) === 'absent') continue;
    seen.add(file);
    const named: Named = { file, label: `${importer.label}#import-${++rank}` };
    out.push(named, ...qwenImports(named, seen, depth + 1));
  }
  return out;
}

/** qwen's context file names: its settings' context.fileName (the last of user, workspace, system that sets one). */
function qwenFileNames(cwd: string, qwenHome: Root, env: StartPlaces['env']): { names: string[]; unresolved: Named[] } {
  let names = ['QWEN.md', 'AGENTS.md'];
  const unresolved: Named[] = [];
  const settings: Array<{ file: string; label: string }> = [
    { file: path.join(qwenHome.dir, 'settings.json'), label: `user:${qwenHome.label}/settings.json` },
    { file: path.join(cwd, '.qwen', 'settings.json'), label: 'repo:.qwen/settings.json' },
  ];
  const system = env.QWEN_CODE_SYSTEM_SETTINGS_PATH?.trim();
  if (system) settings.push({ file: system, label: 'user:$QWEN_CODE_SYSTEM_SETTINGS_PATH' });
  for (const s of settings) {
    const text = textOf(s.file);
    if (text === null) continue;
    if (text === false) { unresolved.push({ label: `${s.label}#context.fileName`, state: UNREADABLE }); continue; }
    if (!text.includes('fileName')) continue;
    const parsed = parseJsonc(text) as { context?: { fileName?: unknown } } | undefined;
    if (parsed === undefined) { unresolved.push({ label: `${s.label}#context.fileName`, state: UNREADABLE }); continue; }
    const set = parsed?.context?.fileName;
    const list = typeof set === 'string' ? [set] : Array.isArray(set) ? set.filter((n): n is string => typeof n === 'string' && n.length > 0) : [];
    if (list.length) names = list;
  }
  return { names, unresolved };
}

/** codex's config.toml: its fallback names, and the instructions it names or holds, each under the config's label. */
function codexConfig(codexHome: Root, home: string): { fallbacks: string[]; named: Named[] } {
  const file = path.join(codexHome.dir, 'config.toml');
  const label = `user:${codexHome.label}/config.toml`;
  const text = textOf(file);
  if (text === null) return { fallbacks: [], named: [] };
  if (text === false) return { fallbacks: [], named: [{ label, state: UNREADABLE }] };
  let config: Record<string, unknown>;
  try {
    config = parseToml(text) as Record<string, unknown>;
  } catch {
    return { fallbacks: [], named: [{ label, state: UNREADABLE }] };
  }
  const profiles = config.profiles as Record<string, Record<string, unknown>> | undefined;
  const profile = typeof config.profile === 'string' ? profiles?.[config.profile] : undefined;
  const value = (key: string) => (profile && key in profile ? profile[key] : config[key]);
  const fallbacks = Array.isArray(value('project_doc_fallback_filenames'))
    ? (value('project_doc_fallback_filenames') as unknown[]).filter((n): n is string => typeof n === 'string' && n.length > 0) : [];
  const named: Named[] = [];
  for (const key of ['model_instructions_file', 'experimental_instructions_file']) {
    const v = value(key);
    if (typeof v !== 'string' || !v) continue;
    const resolved = v.startsWith('~/') ? path.join(home, v.slice(2)) : path.resolve(codexHome.dir, v);
    named.push({ file: resolved, label: `${label}#${key}` });
  }
  for (const key of ['developer_instructions', 'instructions']) {
    const v = value(key);
    if (typeof v === 'string') named.push({ text: v, label: `${label}#${key}` });
  }
  return { fallbacks, named };
}

/**
 * qwen's auto memory, on unless its settings turn it off (Tars leaves it on): the user's MEMORY.md and the project's,
 * which it sends in every request. Under QWEN_CODE_MEMORY_BASE_DIR, else QWEN_RUNTIME_DIR, else its home. The
 * project's folder is its repository's root (else its folder), every character other than a letter or a digit made a
 * dash, lower case on Windows (qwen's sanitizeCwd): named `{project}` in the label, never by the path it is made of.
 */
function qwenMemory(cwd: string, qwenHome: Root, env: StartPlaces['env']): Named[] {
  const base = setRoot(['QWEN_CODE_MEMORY_BASE_DIR', 'QWEN_RUNTIME_DIR'], env) ?? qwenHome;
  let real = cwd;
  try { real = fs.realpathSync(cwd); } catch { /* the folder as given */ }
  const project = repoRoot(real) ?? path.resolve(real);
  const key = (process.platform === 'win32' ? project.toLowerCase() : project).replace(/[^a-zA-Z0-9]/g, '-');
  return [
    { file: path.join(base.dir, 'memories', 'MEMORY.md'), label: `user:${base.label}/memories/MEMORY.md` },
    { file: path.join(base.dir, 'projects', key, 'memory', 'MEMORY.md'), label: `user:${base.label}/projects/{project}/memory/MEMORY.md` },
  ];
}

/**
 * What opencode's configs name and Tars does not follow, each `unresolved` under the config's label: `instructions`,
 * and the skills of `skills.paths` and `skills.urls`. A config that cannot be read is `unreadable`.
 */
function opencodeConfigs(cwd: string, stop: string | null, config: Root, others: Root[], env: StartPlaces['env']): Named[] {
  const candidates: Array<{ file: string; label: string }> = [];
  for (const n of ['opencode.json', 'opencode.jsonc', 'config.json']) {
    candidates.push({ file: path.join(config.dir, 'opencode', n), label: `user:${config.label}/opencode/${n}` });
  }
  for (const r of others) {
    for (const n of ['opencode.json', 'opencode.jsonc']) candidates.push({ file: path.join(r.dir, n), label: `user:${r.label}/${n}` });
  }
  for (const d of foldersUp(cwd, stop)) {
    for (const n of ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc']) {
      const file = path.join(d, ...n.split('/'));
      candidates.push({ file, label: repoLabel(cwd, file) });
    }
  }
  const set = env.OPENCODE_CONFIG?.trim();
  if (set) candidates.push({ file: path.resolve(set), label: 'user:$OPENCODE_CONFIG' });
  const out: Named[] = [];
  for (const c of candidates) {
    const text = textOf(c.file);
    if (text === null) continue;
    if (text === false) { out.push({ label: `${c.label}#instructions`, state: UNREADABLE }); continue; }
    if (/"instructions"\s*:/.test(text)) out.push({ label: `${c.label}#instructions`, state: UNRESOLVED });
    if (!/"skills"\s*:/.test(text)) continue;
    const skills = (parseJsonc(text) as { skills?: Record<string, unknown> } | undefined)?.skills;
    if (skills === undefined) { out.push({ label: `${c.label}#skills`, state: UNREADABLE }); continue; }
    for (const key of ['paths', 'urls']) {
      const v = skills?.[key];
      if (Array.isArray(v) && v.length > 0) out.push({ label: `${c.label}#skills.${key}`, state: UNRESOLVED });
    }
  }
  return out;
}

/** The instruction files a harness loads at its start, each with its label. */
export function instructionFilesOf(p: StartPlaces): Named[] {
  const { cwd, home, env } = p;
  const upToRepo = repoRoot(cwd);
  const agentsSkills = (kind: 'skills' | 'skills-one-level' = 'skills') => userSkills(homeRoot(home, '.agents'), 'skills', kind);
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
    case 'codex': {
      const codexHome = cliRoot('CODEX_HOME', ['.codex'], home, env);
      const config = codexConfig(codexHome, home);
      return [
        ...projectFiles(cwd, ['AGENTS.override.md', 'AGENTS.md', ...config.fallbacks], upToRepo, true),
        ...projectSkills(cwd, upToRepo, ['.agents/skills', '.codex/skills']),
        ...upToFirst(under(codexHome, ['AGENTS.override.md', 'AGENTS.md'])),
        // Its own skills too: the embedded ones it writes into skills/.system at its start.
        ...userSkills(codexHome),
        ...agentsSkills(),
        ...config.named,
      ];
    }
    case 'gemini':
      return [...projectFiles(cwd, ['GEMINI.md'], upToRepo), ...under(cliRoot(null, ['.gemini'], home, env), ['GEMINI.md'])];
    case 'qwen': {
      const qwenHome = cliRoot('QWEN_HOME', ['.qwen'], home, env);
      const { names, unresolved } = qwenFileNames(cwd, qwenHome, env);
      const seen = new Set<string>();
      const withImports = (files: Named[]) => {
        for (const f of files) seen.add(path.resolve(f.file!));
        return files.flatMap(f => [f, ...qwenImports(f, seen)]);
      };
      return [
        ...withImports(projectFiles(cwd, names, upToRepo)),
        ...foldersUp(cwd, upToRepo).flatMap(d => walkFolder(path.join(d, '.qwen', 'rules'), repoLabel(cwd, path.join(d, '.qwen', 'rules')), 'rules')),
        ...projectSkills(cwd, null, ['.qwen/skills', '.agents/skills'], 'skills-one-level'),
        ...withImports(under(qwenHome, names)),
        ...walkFolder(path.join(qwenHome.dir, 'rules'), `user:${qwenHome.label}/rules`, 'rules'),
        ...userSkills(qwenHome, 'skills', 'skills-one-level'),
        ...agentsSkills('skills-one-level'),
        ...qwenMemory(cwd, qwenHome, env),
        ...unresolved,
      ];
    }
    case 'pi': {
      const agentDir = cliRoot('PI_CODING_AGENT_DIR', ['.pi', 'agent'], home, env);
      return [
        ...projectFiles(cwd, ['AGENTS.md', 'CLAUDE.md'], 'root', true),
        ...upToFirst(under(agentDir, ['AGENTS.md', 'CLAUDE.md'])),
        ...under(agentDir, ['SYSTEM.md', 'APPEND_SYSTEM.md']),
        ...userSkills(agentDir),
        ...agentsSkills(),
      ];
    }
    case 'opencode': {
      const config = cliRoot('XDG_CONFIG_HOME', ['.config'], home, env);
      const ocConfig: Root = { dir: path.join(config.dir, 'opencode'), label: `${config.label}/opencode` };
      const configDir = setRoot(['OPENCODE_CONFIG_DIR'], env);
      const dotOpencode = homeRoot(home, '.opencode');
      // AGENTS.md in each folder up to the repository's root, else CLAUDE.md, else CONTEXT.md.
      const project: Named[] = [];
      for (const name of ['AGENTS.md', 'CLAUDE.md', 'CONTEXT.md']) {
        const files = projectFiles(cwd, [name], upToRepo);
        project.push(...files);
        if (files.some(n => presence(n.file!) !== 'absent')) break;
      }
      // OPENCODE_CONFIG_DIR's AGENTS.md replaces its config folder's (measured), else ~/.claude/CLAUDE.md.
      const globalAgents: Named = configDir
        ? { file: path.join(configDir.dir, 'AGENTS.md'), label: `user:${configDir.label}/AGENTS.md` }
        : { file: path.join(ocConfig.dir, 'AGENTS.md'), label: `user:${ocConfig.label}/AGENTS.md` };
      const skillRoots = [ocConfig, dotOpencode, ...(configDir ? [configDir] : [])];
      return [
        ...project,
        ...projectSkills(cwd, upToRepo, ['.opencode/skills', '.opencode/skill', '.agents/skills', '.claude/skills']),
        globalAgents,
        ...(presence(globalAgents.file!) !== 'absent' ? [] : under(homeRoot(home, '.claude'), ['CLAUDE.md'])),
        ...skillRoots.flatMap(r => [...userSkills(r, 'skills'), ...userSkills(r, 'skill')]),
        ...agentsSkills(),
        ...userSkills(homeRoot(home, '.claude')),
        ...opencodeConfigs(cwd, upToRepo, config, [dotOpencode, ...(configDir ? [configDir] : [])], env),
      ];
    }
    default:
      return [];
  }
}

/** Each file's label and its hash: the hash of its bytes; null when absent; UNREADABLE when there and not a regular
 * file it can read (readRegular). */
export function hashedFiles(named: Named[]): StartContextFile[] {
  return named.map(({ file, text, state, label }) => {
    if (state) return { path: label, sha256: state };
    if (text !== undefined) return { path: label, sha256: sha256(Buffer.from(text, 'utf8')) };
    const bytes = readRegular(file!);
    return { path: label, sha256: bytes === null || bytes === UNREADABLE ? bytes : sha256(bytes) };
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
