import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * What the Review page reads when the scan of a project cannot open one of its folders
 * (electron/services/review-repositories.ts, scanProject's skipped list). RepositoryColumn shows each one as
 * "Could not open <folder>: <why>. It was skipped; ...".
 *
 * How this can fail, written before the code:
 * 1. the why is an errno code (EMFILE, ELOOP) or the error's whole message, a path under the home included;
 * 2. a cause Tars has words for (the system refusing, a folder gone during the scan) is said in other words than
 *    the rest of Tars says it;
 * 3. a cause Tars has no words for leaves the why empty, or not a clause the page's sentence can end on;
 * 4. the error is not in the log;
 * 5. the folder is not named, or the rest of the scan stops at it.
 *
 * The project and its repositories are real folders; reading one of them throws what a test plants.
 */

import { scanProject } from '../../../electron/services/review-repositories';

let project: string;
let locked: string;
let warned: ReturnType<typeof vi.spyOn>;
let errored: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.homedir(), 'review-skipped-'));
  // A repository before the folder that fails, one inside it, and two after it, in name order: zeta is found with
  // the project's own folder, vendor/public/lib only once the scan has gone past the folder that fails.
  for (const repo of ['alpha', 'vendor/private/hidden', 'vendor/public/lib', 'zeta']) {
    fs.mkdirSync(path.join(project, repo), { recursive: true });
    fs.writeFileSync(path.join(project, repo, '.git'), 'gitdir: elsewhere\n');
  }
  locked = path.join(project, 'vendor', 'private');
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(project, { recursive: true, force: true });
});
/** Everything Tars logged, as text. */
const logged = () => [...warned.mock.calls, ...errored.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');

/** Scans the project while reading `locked` throws `err`. */
async function scanFailingAt(err: unknown) {
  const readdir = fs.promises.readdir.bind(fs.promises);
  vi.spyOn(fs.promises, 'readdir').mockImplementation((async (dir: fs.PathLike, opts: unknown) => {
    if (dir === locked) throw err;
    return readdir(dir, opts as never);
  }) as never);
  return scanProject(project);
}

type Carrier = [string, () => Error, string, string[]];
const errno = (code: string, words: string) => () => Object.assign(new Error(`${code}: ${words}, scandir '${locked}'`), { code, syscall: 'scandir', path: locked });
/** [what, the error, the why the page reads, words it must not hold]. */
const WORDS: Carrier[] = [
  ['the system refusing', errno('EACCES', 'permission denied'), 'the system did not allow it', ['EACCES', 'permission denied', 'scandir']],
  ['a folder gone during the scan', errno('ENOENT', 'no such file or directory'), 'it was not found', ['ENOENT', 'no such file', 'gone']],
  // Named since QA's F1 on #847.
  ['too many files open', errno('EMFILE', 'too many open files'), 'too many files were open, so try again in a moment', ['EMFILE', 'too many open files']],
  ['a loop of links', errno('ELOOP', 'too many symbolic links encountered'), 'a link in its path could not be followed', ['ELOOP', 'symbolic links']],
];
const NO_WORDS: Carrier[] = [
  ['an argument the scan passed wrongly', errno('EINVAL', 'invalid argument'), 'it could not be read', ['EINVAL', 'invalid argument']],
  ['an error with no code, naming a path under the home', () => new Error(`cannot list ${os.homedir()}/.ssh while reading the project`), 'it could not be read', ['.ssh', 'cannot list']],
];

describe('what the Review page reads for a folder the scan could not open', () => {
  it.each([...WORDS, ...NO_WORDS])('on %s: the folder, a clause of Tars\'s, the rest listed, the error in the log (1 to 5)',
    async (_what, planted, why, words) => {
      const err = planted();
      const scan = await scanFailingAt(err);
      expect(scan.skipped).toEqual([{ path: locked, why }]);
      expect(scan.skipped[0].why).not.toContain(os.homedir());
      for (const word of words) expect(scan.skipped[0].why).not.toContain(word);
      expect(scan.repos.map(r => path.relative(project, r))).toEqual(['alpha', 'zeta', path.join('vendor', 'public', 'lib')]);
      expect(scan.state).toBe('repositories');
      expect(logged()).toContain(err.message);
    });
});
