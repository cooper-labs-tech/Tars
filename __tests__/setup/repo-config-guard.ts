import { afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { configChange, linkedCheckoutConfig, sharedGitConfig } from './repo-config';

/**
 * A test file never changes the git configuration of the repository the suite runs in.
 *
 * Found on 2026-10-28 in the main checkout's .git/config: a remote `a` with the URL `testx::foo` and
 * `protocol.testx.allow=always`, which together run a program named git-remote-testx on that
 * repository's next fetch. Every worktree shares that file, so a git a test starts with no cwd, or
 * with one inside the checkout, writes into it, and the run passed. A rule each file has to remember
 * is how home-isolation.ts's class got three members, so this reads the file as the test file starts
 * and again when it ends, and fails the file when anything but a tracking branch changed in it
 * (another agent's `git push -u` adds those while the suite runs). It names the file, the
 * configuration and the entries, and it puts nothing back: what to undo is for whoever reads it.
 *
 * Outside any checkout, in a source archive made to test in when no worktree can be made, it watches
 * the checkout the archive's node_modules links to (2026-12-10: the real checkout's configuration
 * held what safe-git.test.ts G10 and G11 write, and no run had failed). env-isolation.ts removes the
 * GIT_DIR that sent those writes there.
 *
 * What it cannot tell: which file of those running at once wrote it, when several do (each one that
 * ran across the write fails, the writer among them), nor a write into another repository of the
 * user's. See repo-config-guard.test.ts for the ways it was written against.
 */

const read = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};
const real = (file: string): string => {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
// The suite's own checkout, and the one its node_modules links to when the suite runs outside any: the same file twice
// in a checkout or a worktree, read once.
const watched = [...new Set([sharedGitConfig(process.cwd()), linkedCheckoutConfig(process.cwd())]
  .filter((file): file is string => file !== null)
  .map(real))]
  .map(file => ({ file, before: read(file) }));

afterAll(() => {
  const changed = watched.flatMap(({ file, before }) => {
    const change = configChange(before, read(file));
    return change ? [{ file, change }] : [];
  });
  if (changed.length === 0) return;
  throw new Error(changed.map(({ file, change }) =>
    `This test file changed the git configuration of the repository the suite runs in, ${file}, which every worktree shares:`
    + `${change.added.length ? `\n  added: ${change.added.join(', ')}` : ''}`
    + `${change.removed.length ? `\n  removed: ${change.removed.join(', ')}` : ''}`).join('\n')
    + '\nA test writes into a repository of its own, made in its temporary folder (fixtures/hostile-repo.ts does), and runs every git with that repository as its cwd.');
});
