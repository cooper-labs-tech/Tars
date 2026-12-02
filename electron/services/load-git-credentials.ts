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
 *   pass, token, secret or apikey with a value that is more than yes or no.
 *
 * Read: every config file git keeps under the project's common dir: `config`, the main worktree's `config.worktree`,
 * each linked worktree's, each submodule's own (`modules/<path>/config` and its `config.worktree`, nested ones under
 * its `modules`, a linked worktree's under `worktrees/<name>/modules`), and every file they include, by include.path or
 * by an includeIf.*.path whatever its condition (git's own --includes would skip one false where Tars reads it; the
 * session reads the file). git parses each file alone, never Tars, through the caller's runner (safeGit: no program of
 * the repository's runs).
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
/** A key's name that says a secret is its value. */
const SECRET_NAME = /pass|token|secret|apikey/;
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

/** Where an include's path leads, as git resolves it: `~/` from the home, a relative one from its file's folder. */
function includeTarget(value: string, file: string): string | undefined {
  if (!value || value.startsWith('%(')) return undefined;
  if (value === '~' || value.startsWith('~/')) return path.join(os.homedir(), value.slice(1));
  return path.resolve(path.dirname(file), value);
}

export async function gitCredentialKeys(project: string, git: GitRun): Promise<string[]> {
  const dirs = (await git(project, ['rev-parse', '--git-common-dir', '--git-dir'])).split('\n').map(l => l.trim()).filter(Boolean);
  if (dirs.length !== 2) throw new Error('git named no git dir');
  const [common, own] = dirs.map(d => path.resolve(project, d));
  const queue: string[] = [];
  configsOf(common, { n: 0 }, queue);
  queue.push(path.join(own, 'config.worktree'));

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
      if (key === 'include.path' || (key.startsWith('includeif.') && key.endsWith('.path'))) {
        const target = includeTarget(value, file);
        if (target) queue.push(target);
      }
      if (holdsSecret(key, value)) keys.add(named(key));
    }
  }
  return [...keys];
}
