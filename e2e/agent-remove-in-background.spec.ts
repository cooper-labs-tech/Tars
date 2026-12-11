import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues, removeHome, sandboxPath, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Deleting an agent no longer holds Tars while git deletes its worktree (BAC-647, 2.0.8). `git worktree remove
 * --force` ran in the main process through execFileSync: for a large worktree, the window and the local API answered
 * nothing until git was done.
 *
 * A sandbox HOME with one project in git, and Backend Engineer on its own worktree. git is a stand-in first on the
 * app's PATH that waits 6 s on `worktree remove`, then runs the real git: a node_modules of a hundred thousand files,
 * without the disk.
 * 1. The window deletes Backend Engineer (agent:remove). While git deletes, the local API's /api/health and another
 *    IPC call (agent:list) answer within a second each. Red on 2.0.7: both wait for git, about 6 s.
 * 2. Delete answers before git is done, with where git is still deleting (worktreeRemoving).
 * 3. Tars quits while git deletes: git goes on, in a process group of its own, and the worktree is gone after.
 *
 * POSIX only: the stand-in is a shell script, and on Windows Tars runs the git.exe it finds on the PATH. The code is
 * the same on Windows (spawn's `detached`); __tests__/electron/core/agent-remove-in-background.test.ts holds the rest.
 * The artefact: a screenshot of the Agents page while git deletes, and values.json with the timings and the answer.
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';
const GIT_WAITS_S = 6;

function health(port: number): Promise<{ status: number; ms: number }> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 20_000 }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, ms: Date.now() - t0 }));
    });
    req.on('error', () => resolve({ status: 0, ms: Date.now() - t0 }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, ms: Date.now() - t0 }); });
  });
}

test.skip(process.platform === 'win32', 'the slow git stand-in is a shell script; Windows runs the git.exe on its PATH');

test('deleting an agent leaves Tars answering while git deletes its worktree, and git finishes after a quit', async () => {
  test.setTimeout(180_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-remove-bg-'));
  const project = path.join(home, 'projects', 'demo');
  const dir = path.join(home, '.tars');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.email', 't@t.example');
  git(project, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(project, 'a.txt'), 'one\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'init');
  const wt = path.join(project, '.worktrees', 'feat-backend');
  git(project, 'worktree', 'add', '-q', wt, '-b', 'feat/backend');

  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const slow = path.join(home, 'slow-git');
  fs.mkdirSync(slow);
  fs.writeFileSync(path.join(slow, 'git'), [
    '#!/bin/sh',
    `case " $* " in *" worktree remove "*) sleep ${GIT_WAITS_S};; esac`,
    `exec "${realGit}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });

  const cli = path.join(home, 'waiting-cli.cjs');
  fs.writeFileSync(cli, [`#!${process.execPath}`, "process.stdout.write('ready\\n');", 'process.stdin.resume();', ''].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: 'be', name: 'Backend Engineer', character: 'robot', provider: 'claude', status: 'idle', role: 'worker',
    projectPath: project, worktreePath: wt, branchName: 'feat/backend', skills: [], cliPath: cli,
    createdAt: '2026-12-11T08:00:00.000Z', lastActivity: '2026-12-11T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));

  const port = Number(apiPort(31661));
  const app = await launchSandboxed(electron, home, {
    env: {
      NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: String(port), DOROTHY_E2E: '1',
      PATH: `${slow}${path.delimiter}${sandboxPath(home)}`,
    },
  });
  const pageErrors: string[] = [];
  const seen: Record<string, unknown> = {};
  let closed = false;
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('[data-agent-card="be"]')).toBeVisible({ timeout: 60_000 });
    expect((await health(port)).status, 'the API answers before the deletion').toBe(200);

    // 1. Delete, not awaited; then the API and the window, while git deletes.
    const t0 = Date.now();
    await page.evaluate(() => {
      const w = window as unknown as { __removed?: unknown; electronAPI: { agent: { remove: (id: string) => Promise<unknown> } } };
      void w.electronAPI.agent.remove('be').then(r => { w.__removed = { at: Date.now(), result: r }; });
    });
    await page.waitForTimeout(500);
    const api = await health(port);
    const ipcMs = await page.evaluate(async () => {
      const t = Date.now();
      await (window as unknown as { electronAPI: { agent: { list: () => Promise<unknown> } } }).electronAPI.agent.list();
      return Date.now() - t;
    });
    seen.whileGitDeletes = { apiHealth: api, agentListMs: ipcMs };
    await stepShot(page, '01-while-git-deletes');
    expect(api.status).toBe(200);
    expect(api.ms, 'the local API answers while git deletes').toBeLessThan(1_000);
    expect(ipcMs, 'the window\'s calls are answered while git deletes').toBeLessThan(1_000);

    // 2. Delete's answer, before git is done.
    await expect.poll(() => page.evaluate(() => !!(window as unknown as { __removed?: unknown }).__removed), { timeout: 20_000 }).toBe(true);
    const removed = await page.evaluate(() => (window as unknown as { __removed: { at: number; result: unknown } }).__removed);
    seen.answer = { ...removed, afterMs: removed.at - t0 };
    expect(removed.result).toEqual({ success: true, worktreeRemoving: wt });
    expect(removed.at - t0, 'Delete answers before git is done').toBeLessThan(GIT_WAITS_S * 1000);
    expect(fs.existsSync(wt), 'git is still deleting when Delete answers').toBe(true);

    // 3. Tars quits; git finishes.
    await app.close();
    closed = true;
    const quitAt = Date.now();
    await expect.poll(() => fs.existsSync(wt), { timeout: 30_000, intervals: [250] }).toBe(false);
    seen.afterQuit = { goneAfterMs: Date.now() - quitAt, worktreeList: git(project, 'worktree', 'list', '--porcelain') };
    expect(git(project, 'worktree', 'list', '--porcelain')).not.toContain(wt);

    recordValues(seen);
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    if (!closed) await app.close().catch(() => {});
    await removeHome(home);
  }
});
