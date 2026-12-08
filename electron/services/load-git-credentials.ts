import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The keys of a project's git config that hold a credential a load session could read (the sandbox plan's I-6, the
 * Audit's second read, and its M1 and M2 on #733). The session's sandbox reads the project's `.git` whole, its config
 * included, so a project is refused at the window's start when its config holds:
 * - a URL with credentials in it, anywhere (a remote's url or pushurl, an insteadOf's base, which git keeps in the key,
 *   a proxy, a submodule's url);
 * - any http.*.extraHeader;
 * - a credential helper other than the system's stores (osxkeychain, manager, manager-core, wincred, libsecret, with
 *   no argument) or the empty value that resets the list: an inline one holds its secret as text, `store` and `cache`
 *   keep theirs in a file or a socket, a script of its own may hold one;
 * - git's own keys for a password in clear (sendemail.smtpPass, an identity's, imap.pass), and any key whose name holds
 *   pass, pwd, token, secret, api-key, access-key or private-key with a value that is more than yes or no;
 * - under any key, a value that starts as a token of a known kind (GitHub's, GitLab's, Slack's, AWS's, Google's,
 *   Anthropic's, OpenAI's, npm's, Hugging Face's).
 *
 * Read: every config file git keeps under the project's common dir: `config`, the main worktree's `config.worktree`,
 * each linked worktree's, each submodule's own (`modules/<path>/config` and its `config.worktree`, nested ones under
 * its `modules`, a linked worktree's under `worktrees/<name>/modules`), and every file they include, by include.path or
 * by an includeIf.*.path whatever its condition (git's own --includes would skip one false where Tars reads it; the
 * session reads the file), each path resolved as git resolves it, and one Tars cannot resolve so refused. git parses
 * each file alone, never Tars, through the caller's runner (safeGit: no program of the repository's runs).
 *
 * Named: the key, never its value, and its subsection only when plain (`remote.origin.url`, `url.*.insteadof`). Throws
 * when a file is there but cannot be read or parsed, or when there are more than any repository keeps: nothing then
 * tells it holds none, and the caller refuses.
 */

export type GitRun = (cwd: string, args: string[]) => Promise<string>;

/** A URL's user part: `scheme://<user>@`. */
const URL_USER = /([a-z][a-z0-9+.-]*):\/\/([^/?#@\s]*)@/gi;
/** Where a user alone names no secret: ssh's (`ssh://git@host`). */
const SSH = new Set(['ssh', 'git+ssh', 'ssh+git']);
/** A subsection shown as it is: a remote's or a branch's name. */
const PLAIN = /^[A-Za-z0-9._-]{1,64}$/;
/** The credential stores outside the repository, named alone. */
const STORES = new Set(['osxkeychain', 'manager', 'manager-core', 'wincred', 'libsecret']);
/** A key's name that says a secret is its value (a git name holds letters, digits and dashes). */
const SECRET_NAME = /pass|pwd|token|secret|api-?key|access-?key|private-?key/;
/** A value that starts as a token of a known kind, whatever its key. */
const TOKEN = new RegExp(`(?<![A-Za-z0-9])(${[
  'gh[pousr]_[A-Za-z0-9]{20,}', 'github_pat_[A-Za-z0-9_]{20,}', 'glpat-[A-Za-z0-9_-]{20,}', 'xox[abpr]-[A-Za-z0-9-]{10,}',
  '(AKIA|ASIA)[A-Z0-9]{16}', 'AIza[A-Za-z0-9_-]{30,}',
  // Anthropic's and OpenAI's keys, in their own shapes: a branch or a repository named sk-... is none of them.
  'sk-ant-[a-z]+\\d*-[A-Za-z0-9_-]{40,}', 'sk-(proj|svcacct|admin)-[A-Za-z0-9_-]{40,}', 'sk-[A-Za-z0-9]{40,}',
  // npm's and Hugging Face's tokens.
  'npm_[A-Za-z0-9]{36}', 'hf_[A-Za-z0-9]{30,}',
].join('|')})`);
/** A value that only says yes or no. */
const YES_OR_NO = /^(true|false|yes|no|on|off|1|0)$/i;
/** More config files than any repository keeps, or folders walked to find them: refused rather than read in part. */
const MAX_FILES = 1000;
const MAX_FOLDERS = 5000;

/** A URL with credentials in `text`: a password on any scheme, or a user on any but ssh (a token alone goes there). */
function holdsCredential(text: string): boolean {
  for (const [, scheme, user] of text.matchAll(URL_USER)) {
    if (user && (user.includes(':') || !SSH.has(scheme.toLowerCase()))) return true;
  }
  return false;
}

/** Whether a key holds a credential the session could read, by its name and its value. */
function holdsSecret(key: string, value: string): boolean {
  const section = key.slice(0, key.indexOf('.'));
  const name = key.slice(key.lastIndexOf('.') + 1);
  if (section === 'http' && name === 'extraheader') return true;
  if (section === 'credential' && name === 'helper' && value !== '' && !STORES.has(value)) return true;
  // git's own clear passwords (sendemail.smtpPass, imap.pass) among them.
  if (SECRET_NAME.test(name) && value !== '' && !YES_OR_NO.test(value)) return true;
  if (TOKEN.test(value)) return true;
  return holdsCredential(key) || holdsCredential(value);
}

/** `section.name`, or `section.<subsection>.name` with the subsection shown only when plain. */
function named(key: string): string {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  if (first === last) return key;
  const sub = key.slice(first + 1, last);
  return `${key.slice(0, first)}.${PLAIN.test(sub) ? sub : '*'}.${key.slice(last + 1)}`;
}

/** Whether a file is there; a missing one (or a folder's entry that is no folder) is not, anything else throws. */
function there(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw err;
  }
}

/** A folder's sub-folders (never through a link); none when it is not there. */
function foldersIn(dir: string, walked: { n: number }): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw err;
  }
  walked.n += entries.length;
  if (walked.n > MAX_FOLDERS) throw new Error('more entries under the git dir than Tars reads');
  return entries.filter(e => e.isDirectory()).map(e => path.join(dir, e.name));
}

/**
 * The config files of a git dir: its own, each linked worktree's, and each submodule's below it. A submodule's git dir
 * is `modules/<its path>`, a path that may hold slashes: a folder with a HEAD is one, any other is walked into.
 */
function configsOf(gitDir: string, walked: { n: number }, out: string[]): void {
  out.push(path.join(gitDir, 'config'), path.join(gitDir, 'config.worktree'));
  for (const w of foldersIn(path.join(gitDir, 'worktrees'), walked)) {
    out.push(path.join(w, 'config.worktree'));
    modulesOf(path.join(w, 'modules'), walked, out);
  }
  modulesOf(path.join(gitDir, 'modules'), walked, out);
}

function modulesOf(dir: string, walked: { n: number }, out: string[]): void {
  for (const sub of foldersIn(dir, walked)) {
    if (there(path.join(sub, 'HEAD'))) configsOf(sub, walked, out);
    else modulesOf(sub, walked, out);
  }
}

/**
 * Where an include's path leads, as git resolves it: `~/` and `~<the account's own name>/` from the home, a relative one
 * from its file's folder; on Windows, a backslash is a separator too, as git there reads it (`~\x.inc`). One Tars cannot
 * resolve so (another account's home, git's `%(prefix)/`) throws: the file it names is unread, and nothing then tells it
 * holds no credential. `o` stands in for this machine in tests.
 */
export function includeTarget(value: string, file: string, o: { platform?: NodeJS.Platform; home?: string; user?: string } = {}): string {
  const win = (o.platform ?? process.platform) === 'win32';
  const p = win ? path.win32 : path.posix;
  if (value.startsWith('%(')) throw new Error('an include from git\'s prefix, which Tars does not resolve');
  if (value.startsWith('~')) {
    const sep = (win ? /[\\/]/ : /\//).exec(value);
    const user = sep ? value.slice(1, sep.index) : value.slice(1);
    if (user !== '' && user !== (o.user ?? os.userInfo().username)) throw new Error('an include from another account\'s home');
    return p.join(o.home ?? os.homedir(), sep ? value.slice(sep.index + 1) : '');
  }
  return p.resolve(p.dirname(file), value);
}

/** An include's key, as git lists it: include.path, or includeIf.<condition>.path whatever its condition. */
const isInclude = (key: string) => key === 'include.path' || (key.startsWith('includeif.') && key.endsWith('.path'));

/**
 * The files git applies as includes of `files` (an arrival's `config` and its worktree's `config.worktree`), followed
 * in turn, a missing one listed too (git looks it up, so an arrival's sandbox must let it see the file is not there;
 * load-sandbox.ts): what that sandbox reads besides `config`. The window's start has already refused a project whose
 * files hold a credential (gitCredentialKeys). `run` is git, synchronous (`config --file <f> --no-includes`); one
 * include Tars cannot resolve as git does throws (includeTarget), and so does a list longer than any repository's.
 */
export function gitConfigIncludes(files: string[], run: (args: string[]) => string, o: { home?: string; user?: string } = {}): string[] {
  const queue = [...files];
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    if (seen.has(file)) continue;
    seen.add(file);
    if (seen.size > MAX_FILES) throw new Error('more config files than Tars reads');
    if (!there(file)) continue;
    for (const entry of run(['config', '--file', file, '--no-includes', '--null', '--list']).split('\0')) {
      const cut = entry.indexOf('\n');
      if (cut < 0 || !isInclude(entry.slice(0, cut))) continue;
      const target = includeTarget(entry.slice(cut + 1), file, o);
      if (!out.includes(target)) out.push(target);
      queue.push(target);
    }
  }
  return out;
}

export async function gitCredentialKeys(project: string, git: GitRun): Promise<string[]> {
  // The common dir: a linked worktree's own folder is under its worktrees, read with the rest.
  const said = (await git(project, ['rev-parse', '--git-common-dir'])).trim();
  if (!said) throw new Error('git named no git dir');
  const common = path.resolve(project, said);
  const queue: string[] = [];
  configsOf(common, { n: 0 }, queue);

  const keys = new Set<string>();
  const read = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    if (!there(file)) continue;
    const real = fs.realpathSync(file);
    if (read.has(real)) continue;
    read.add(real);
    if (read.size > MAX_FILES) throw new Error('more config files than Tars reads');
    const out = await git(project, ['config', '--file', file, '--no-includes', '--null', '--list']);
    for (const entry of out.split('\0')) {
      if (!entry) continue;
      const cut = entry.indexOf('\n');
      const key = cut < 0 ? entry : entry.slice(0, cut);
      const value = cut < 0 ? '' : entry.slice(cut + 1);
      // Every include, whatever its condition: the session reads the file it names.
      if (key === 'include.path' || (key.startsWith('includeif.') && key.endsWith('.path'))) queue.push(includeTarget(value, file));
      if (holdsSecret(key, value)) keys.add(named(key));
    }
  }
  return [...keys];
}
