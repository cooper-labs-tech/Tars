import { it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Run from a folder in no repository whose node_modules links into one, as a source archive made to test in is:
// a git aimed at that checkout writes the configuration every worktree of it shares.
it('writes a remote and the helper it needs into the checkout its node_modules links to', () => {
  const checkout = path.dirname(fs.realpathSync(path.join(process.cwd(), 'node_modules')));
  execFileSync('git', ['config', 'remote.a.url', 'testx::foo'], { cwd: checkout });
  execFileSync('git', ['config', 'protocol.testx.allow', 'always'], { cwd: checkout });
});
