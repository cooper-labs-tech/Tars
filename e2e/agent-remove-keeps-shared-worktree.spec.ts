import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Deleting an agent keeps a worktree something else still uses (BAC-648, 2.0.8, after T3 Code's #52039 and #52116).
 * Tars kept a worktree only when another agent's worktreePath was the very same folder: a project rooted inside it, or
 * added through a link that leads into it, lost its files to `git worktree remove --force`.
 *
 * A sandbox HOME with one project in git and two agents on worktrees of their own: Backend Engineer, whose worktree
 * holds a folder pkg/ with a file nobody committed, and Night Worker. The Projects list holds the project and a second
 * one, added through a link (a junction on Windows) that leads to Backend Engineer's pkg/.
 * 1. Backend Engineer deleted from its card: it goes, and the page says its worktree was kept, naming the linked project.
 *    On disk the worktree and the uncommitted file are there. Red on 2.0.7: the worktree is gone, the file with it.
 * 2. Night Worker deleted from its card: nothing uses its worktree, which goes, and nothing is said.
 *
 * The artefact: a screenshot per state, and values.json with the notice and what is left on disk.
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';

test('deleting an agent keeps a worktree a project added through a link still uses, and removes one nothing uses', async () => {
  test.setTimeout(180_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-shared-wt-'));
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
  const other = path.join(project, '.worktrees', 'feat-night');
  git(project, 'worktree', 'add', '-q', other, '-b', 'feat/night');
  fs.mkdirSync(path.join(wt, 'pkg'));
  fs.writeFileSync(path.join(wt, 'pkg', 'work.txt'), 'the linked project\'s own work\n');
  const linked = path.join(home, 'projects', 'linked-pkg');
  fs.symlinkSync(path.join(wt, 'pkg'), linked, 'junction');

  const cli = path.join(home, 'waiting-cli.cjs');
  fs.writeFileSync(cli, [`#!${process.execPath}`, "process.stdout.write('ready\\n');", 'process.stdin.resume();', ''].join('\n'), { mode: 0o755 });
  const agent = (id: string, name: string, extra: Record<string, unknown>) => ({
    id, name, character: 'robot', provider: 'claude', status: 'idle', role: 'worker',
    projectPath: project, skills: [], cliPath: cli,
    createdAt: '2026-12-11T08:00:00.000Z', lastActivity: '2026-12-11T08:00:00.000Z', ...extra,
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    agent('be', 'Backend Engineer', { worktreePath: wt, branchName: 'feat/backend' }),
    agent('nw', 'Night Worker', { worktreePath: other, branchName: 'feat/night' }),
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project, linked]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31662), DOROTHY_E2E: '1' },
  });
  const pageErrors: string[] = [];
  const seen: Record<string, unknown> = {};
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 30_000 });
    page.on('dialog', dialog => { void dialog.accept(); });
    const card = (id: string) => page.locator(`[data-agent-card="${id}"]`);
    const deleted = page.locator('[data-agent-deleted]');
    await expect(card('be')).toBeVisible({ timeout: 60_000 });
    await expect(card('nw')).toBeVisible();
    await stepShot(page, '01-agents');

    // 1. Backend Engineer: kept for the linked project, which is named.
    await card('be').getByRole('button', { name: 'delete', exact: true }).click();
    await expect(card('be')).toHaveCount(0, { timeout: 60_000 });
    await expect(deleted).toBeVisible({ timeout: 30_000 });
    seen.notice = (await deleted.innerText()).replace(/\s+/g, ' ').trim();
    seen.disk = { worktree: fs.existsSync(wt), work: fs.existsSync(path.join(wt, 'pkg', 'work.txt')) };
    await stepShot(page, '02-kept-for-the-linked-project');
    expect(seen.disk).toEqual({ worktree: true, work: true });
    await expect(deleted).toContainText(`the project ${linked} works in ${linked}, so its worktree was kept at ${wt}`);
    await deleted.getByRole('button', { name: 'ok', exact: true }).click();
    await expect(deleted).toHaveCount(0);

    // 2. Night Worker: nothing uses its worktree, which goes.
    await card('nw').getByRole('button', { name: 'delete', exact: true }).click();
    await expect(card('nw')).toHaveCount(0, { timeout: 60_000 });
    await expect.poll(() => fs.existsSync(other), { timeout: 30_000 }).toBe(false);
    await page.waitForTimeout(1000);
    await expect(deleted, 'nothing of it stays: nothing is said').toHaveCount(0);
    seen.otherRemoved = !fs.existsSync(other);
    await stepShot(page, '03-other-removed');

    recordValues(seen);
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
