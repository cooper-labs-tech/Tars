import { expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// Run by env-isolation.test.ts with git's variables set in the environment it starts vitest in, all naming a
// throwaway repository of its own, as a git hook in a worktree starts the suite.
const GITS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];

it('starts without git\'s variables, and a git run in its own repository writes that repository', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'own-repo-'));
  // As safe-git.test.ts G10 and G11 do: the suite's environment, the test's own repository as the cwd. Git first, so
  // that where it wrote is what the run shows, not only that a variable was set.
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'core.isolationprobe', 'own'], { cwd: repo });
  const seen = execFileSync('git', ['config', '--list'], { cwd: repo, encoding: 'utf8' });
  const own = spawnSync('git', ['config', '--file', path.join(repo, '.git', 'config'), 'core.isolationprobe'], { encoding: 'utf8' }).stdout.trim();
  expect(own, 'the key in the test\'s own repository').toBe('own');
  expect(seen).not.toMatch(/fromparameters|fromcount/);
  for (const name of GITS) expect(process.env[name], name).toBeUndefined();
});

it('may still set one of git\'s variables itself, and git takes it', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'own-repo-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  process.env.GIT_AUTHOR_NAME = 'Set by the test';
  process.env.GIT_AUTHOR_EMAIL = 'test@example.invalid';
  process.env.GIT_COMMITTER_NAME = 'Set by the test';
  process.env.GIT_COMMITTER_EMAIL = 'test@example.invalid';
  try {
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'one'], { cwd: repo });
    expect(execFileSync('git', ['log', '-1', '--format=%an'], { cwd: repo, encoding: 'utf8' }).trim()).toBe('Set by the test');
  } finally {
    for (const name of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete process.env[name];
  }
});
