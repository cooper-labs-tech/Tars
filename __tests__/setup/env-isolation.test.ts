import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

/**
 * What Tars hands its agents never reaches the code under test, and the
 * suite's own opt-ins still do.
 *
 * How it can fail, written on 2026-10-19 before the fix:
 * 1. A variable Tars puts in an agent's terminal outside the product's
 *    prefixes (TARS_CLAUDE_ACCOUNT, TARS_CHATS_READ, TARS_INSTANCE_ID) is still
 *    set when a test file starts, since the suite was run from that terminal:
 *    QA and every agent run it there. acp-account-env.test.ts read
 *    TARS_CLAUDE_ACCOUNT=default and failed under every Tars agent, and passed
 *    in a plain shell.
 * 2. The suite's own opt-ins, named TARS_ too (TARS_STRESS, TARS_REAL_CLAUDE,
 *    TARS_HERMES_TREE, TARS_HERMES_PYTHON), go with them, and the tests they
 *    enable are skipped without a word.
 *
 * Written on 2026-12-10, before the fix, after the Audit found the real
 * checkout's .git/config holding core.sshCommand, core.askPass, a credential
 * helper, protocol.tarstestx.allow and the remotes viahelper and viavcs, each
 * naming a program in an agent's temporary folder: safe-git.test.ts G10 and
 * G11 run `git config` in their own throwaway repository with the suite's
 * environment, and that environment named the real repository.
 * 3. A variable git reads to find a repository, its work tree or its index
 *    (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE), exported by whatever started the
 *    suite (git exports GIT_DIR to its hooks, `rebase --exec`, `bisect run` and
 *    `submodule foreach` run their commands under it, an agent may export it),
 *    is still set when a test file starts, so a git a test runs in its own
 *    repository reads and writes the repository it names instead.
 * 4. The configuration git takes from the environment (GIT_CONFIG_PARAMETERS,
 *    GIT_CONFIG_COUNT with GIT_CONFIG_KEY_<n> and GIT_CONFIG_VALUE_<n>) reaches
 *    every git a test runs.
 * 5. A test that sets one of git's variables itself (worktree.test.ts its
 *    author, safe-git.test.ts G6 a GIT_DIR of its own) no longer can.
 */

const FIXTURES = '__tests__/setup/fixtures/tmpdir-guard';
const VITEST = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

describe('the environment a test file starts in', () => {
  it('1, 2. holds none of what Tars hands its agents, and every opt-in of the suite\'s own', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'child-run-'));
    // The child is a run of its own, not a worker of this one, started from an agent's terminal.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('VITEST')));
    const child = spawnSync(process.execPath, [VITEST, 'run', '--config', `${FIXTURES}/vitest.config.mts`, '--reporter=default', 'env-from-tars'], {
      cwd: process.cwd(),
      env: {
        ...env, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
        TARS_CLAUDE_ACCOUNT: 'default', TARS_CHATS_READ: '1', TARS_INSTANCE_ID: 'an-agent-s-tars',
        TARS_STRESS: 'kept', TARS_REAL_CLAUDE: 'kept', TARS_HERMES_TREE: 'kept', TARS_HERMES_PYTHON: 'kept',
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    const output = stripVTControlCharacters(`${child.stdout}${child.stderr}`);

    expect(output).toMatch(/Test Files {2}1 passed \(1\)/);
    expect(child.status, output).toBe(0);
  }, 90_000);

  it('3, 4, 5. holds none of git\'s, so a git a test runs in its own repository never reaches the one the suite was started from', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'child-run-'));
    // The repository the suite is started from, as a hook in a worktree starts it: a throwaway one here, never the real
    // one. Made with a git that takes nothing from this process's environment.
    const launcher = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-repo-'));
    const plain = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? os.homedir(), GIT_CONFIG_NOSYSTEM: '1' };
    spawnSync('git', ['init', '-q'], { cwd: launcher, env: plain });
    const config = path.join(launcher, '.git', 'config');
    const before = fs.readFileSync(config, 'utf8');
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('VITEST')));
    const child = spawnSync(process.execPath, [VITEST, 'run', '--config', `${FIXTURES}/vitest.config.mts`, '--reporter=default', 'env-from-git'], {
      cwd: process.cwd(),
      env: {
        ...env, TMPDIR: tmp, TMP: tmp, TEMP: tmp,
        GIT_DIR: path.join(launcher, '.git'), GIT_WORK_TREE: launcher, GIT_INDEX_FILE: path.join(launcher, '.git', 'index'),
        GIT_CONFIG_PARAMETERS: "'core.fromparameters'='on'",
        GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fromcount', GIT_CONFIG_VALUE_0: 'on',
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    const output = stripVTControlCharacters(`${child.stdout}${child.stderr}`);

    expect(fs.readFileSync(config, 'utf8'), 'the launcher\'s repository configuration').toBe(before);
    expect(output).toMatch(/Test Files {2}1 passed \(1\)/);
    expect(child.status, output).toBe(0);
  }, 90_000);
});
