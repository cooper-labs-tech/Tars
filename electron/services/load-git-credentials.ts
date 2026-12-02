import * as fs from 'fs';
import * as path from 'path';

/**
 * The keys of a project's git config that hold a credential a load session could read (the sandbox plan's I-6, the
 * Audit's second read). The session's sandbox reads the project's `.git` whole, its config included, so a project whose
 * config holds a URL with credentials in it, anywhere (a remote's url or pushurl, an insteadOf's base, which git keeps
 * in the key, a proxy, a submodule's url), or any http.*.extraHeader, is refused at the window's start.
 *
 * Read: each config file git keeps under the project's common dir, which the session reads: `config`, the main
 * worktree's `config.worktree` and each linked worktree's, git following their includes. git parses them, never Tars,
 * through the caller's runner (safeGit: no program of the repository's runs).
 *
 * Named: the key, never its value, and its subsection only when plain (`remote.origin.url`, `url.*.insteadof`). Throws
 * when a file is there but cannot be read or parsed: nothing then tells it holds none, and the caller refuses.
 */

export type GitRun = (cwd: string, args: string[]) => Promise<string>;

/** A URL's user part: `scheme://<user>@`. */
const URL_USER = /([a-z][a-z0-9+.-]*):\/\/([^/?#@\s]*)@/gi;
/** Where a user alone names no secret: ssh's (`ssh://git@host`). */
const SSH = new Set(['ssh', 'git+ssh', 'ssh+git']);
/** A subsection shown as it is: a remote's or a branch's name. */
const PLAIN = /^[A-Za-z0-9._-]{1,64}$/;

/** A URL with credentials in `text`: a password on any scheme, or a user on any but ssh (a token alone goes there). */
function holdsCredential(text: string): boolean {
  for (const [, scheme, user] of text.matchAll(URL_USER)) {
    if (user && (user.includes(':') || !SSH.has(scheme.toLowerCase()))) return true;
  }
  return false;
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

export async function gitCredentialKeys(project: string, git: GitRun): Promise<string[]> {
  const dirs = (await git(project, ['rev-parse', '--git-common-dir', '--git-dir'])).split('\n').map(l => l.trim()).filter(Boolean);
  if (dirs.length !== 2) throw new Error('git named no git dir');
  const [common, own] = dirs.map(d => path.resolve(project, d));
  const files = [path.join(common, 'config'), path.join(common, 'config.worktree'), path.join(own, 'config.worktree')];
  let worktrees: string[] = [];
  try {
    worktrees = fs.readdirSync(path.join(common, 'worktrees'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  for (const w of worktrees) files.push(path.join(common, 'worktrees', w, 'config.worktree'));

  const keys = new Set<string>();
  for (const file of new Set(files)) {
    if (!there(file)) continue;
    const out = await git(project, ['config', '--file', file, '--includes', '--null', '--list']);
    for (const entry of out.split('\0')) {
      if (!entry) continue;
      const cut = entry.indexOf('\n');
      const key = cut < 0 ? entry : entry.slice(0, cut);
      const value = cut < 0 ? '' : entry.slice(cut + 1);
      const extraHeader = key.startsWith('http.') && key.endsWith('.extraheader');
      if (extraHeader || holdsCredential(key) || holdsCredential(value)) keys.add(named(key));
    }
  }
  return [...keys];
}
