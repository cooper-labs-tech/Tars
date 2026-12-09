import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hideDevIndicator, launchSandboxed, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A read of the projects that fails is not a machine with no project (the Audit's N3 on #795, the same bug for the
 * projects). When `fs.listProjects()` failed, useElectronFS logged it and kept its list empty: Home, with no agent,
 * said "no project yet" and "Add a project, then give it an orchestrator" to someone whose projects were all there,
 * and a template's project picker said "No projects yet".
 *
 * The real app, a sandbox with one project, atlas-api, and no agent, nothing started. Home first reads the app's own
 * list: "No agent yet." and "Give a project an orchestrator", the one project counted. Then the app's main process
 * refuses fs:list-projects with what its file system says, a path in it (an fs:list-projects put in its place, which
 * answers with atlas-api once told to), and:
 *   1. Home: "Tars could not read your projects" and Retry; no title, no "no project yet", no Add a project; and
 *      nothing of what main rejected with: not Electron's "Error invoking remote method", not the path, not ENOENT
 *      (the Audit's M1 on #795);
 *   2. Retry while it still refuses: the list is asked again, and the error stays;
 *   3. Agents, Templates, use a built-in template: its project picker says Tars could not read the projects, not
 *      "No projects yet";
 *   4. Home again, fs:list-projects answering: Retry brings Home's own empty state back, the project counted.
 * And no uncaught page error anywhere.
 *
 * Red on bd01a82e64 (#795's head, the base): step 1 finds no alert, and "no project yet" with Add a project in its
 * place; step 3 says "No projects yet: pick a folder".
 *
 * The artefact: a screenshot per step and values.json with what each step read. Re-run:
 *   npx tsc -p electron/tsconfig.json && npx playwright test e2e/projects-read-failure.spec.ts
 */

/** The launch splash, over the page on every document load until its checks answer (4 s at most). */
const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';
const TITLE = 'Tars could not read your projects';

/**
 * Puts an fs:list-projects in the app's main process that refuses with `reason` while one is set, and otherwise
 * answers with `project`, as the app's own handler lists a project added by hand. Counts every ask. Called again,
 * it only changes the reason.
 */
async function listProjects(app: ElectronApplication, reason: string | null, project: string) {
  await app.evaluate(({ ipcMain }, { reason, project, name }) => {
    const g = globalThis as { e2eProjectsFail?: string | null; e2eProjectsAsks?: number; e2eProjectsPut?: boolean };
    g.e2eProjectsFail = reason;
    if (g.e2eProjectsPut) return;
    g.e2eProjectsPut = true;
    g.e2eProjectsAsks = 0;
    ipcMain.removeHandler('fs:list-projects');
    ipcMain.handle('fs:list-projects', async () => {
      g.e2eProjectsAsks = (g.e2eProjectsAsks ?? 0) + 1;
      if (g.e2eProjectsFail) throw new Error(g.e2eProjectsFail);
      return [{ id: `custom:${project}`, path: project, name, custom: true }];
    });
  }, { reason, project, name: path.basename(project) });
}

const asks = (app: ElectronApplication) => app.evaluate(() => (globalThis as { e2eProjectsAsks?: number }).e2eProjectsAsks ?? 0);

test('a read of the projects that fails says so with Retry, never that there is none', async () => {
  test.setTimeout(300_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-projects-read-failure-'));
  const dir = path.join(home, '.tars');
  const project = path.join(home, 'code', 'atlas-api');
  for (const d of [dir, project, path.join(home, '.claude', 'projects')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  // What the file system says when the folder is gone: a path, which is the user's and never the page's to show.
  const said = `ENOENT: no such file or directory, scandir '${path.join(home, '.claude', 'projects')}'`;
  const RAW = ['Error invoking remote method', 'ENOENT', home];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31545), DOROTHY_E2E: '1' },
  });
  const pageErrors: string[] = [];
  const seen: Record<string, unknown> = {};
  try {
    const page = await app.firstWindow();
    await hideDevIndicator(page);
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    const open = async (route: string) => {
      await page.goto(`${DEV_URL}${route}`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 30_000 });
    };
    const main = page.getByRole('main');
    const error = page.getByRole('alert').filter({ hasText: TITLE });
    const text = async (where: typeof main) => (await where.innerText()).replace(/\s+/g, ' ').trim();

    // 0. The app's own list: Home's empty state counts the one project.
    await open('/home');
    await expect(main.getByRole('heading', { level: 1, name: 'No agent yet.' })).toBeVisible({ timeout: 120_000 });
    await expect(main.getByText('Give a project an orchestrator', { exact: false })).toBeVisible();
    await expect(main.getByText('no project yet', { exact: false })).toHaveCount(0);
    seen.homeRead = await text(main);
    await stepShot(page, '00-home-read');

    // 1. fs:list-projects refuses: Home says so in Tars's words, with Retry, and nothing of no project.
    await listProjects(app, said, project);
    await open('/home');
    await expect(error).toBeVisible({ timeout: 60_000 });
    await expect(error.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(main.getByRole('heading', { level: 1 })).toHaveCount(0);
    await expect(main.getByText('no project yet', { exact: false })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Add a project' })).toHaveCount(0);
    seen.homeFailed = await text(main);
    for (const raw of RAW) expect.soft(seen.homeFailed as string, raw).not.toContain(raw);
    await stepShot(page, '01-home-failed');

    // 2. Retry while it still refuses: asked again, still the error.
    const before = await asks(app);
    await error.getByRole('button', { name: 'Retry' }).click();
    await expect.poll(() => asks(app), { timeout: 10_000 }).toBeGreaterThan(before);
    await expect(error).toBeVisible();
    seen.asksOnRetry = (await asks(app)) - before;

    // 3. A built-in template, used from Agents: its project picker.
    await open('/agents');
    await page.getByRole('button', { name: 'Templates', exact: true }).click();
    await page.getByRole('button', { name: 'use', exact: true }).first().click();
    const picker = page.getByRole('dialog').filter({ hasText: 'Pick another folder' }).last();
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await expect(picker.getByText('Tars could not read your projects: pick a folder')).toBeVisible();
    await expect(picker.getByText('No projects yet', { exact: false })).toHaveCount(0);
    seen.picker = await text(picker);
    for (const raw of RAW) expect.soft(seen.picker as string, raw).not.toContain(raw);
    await stepShot(page, '03-template-picker-failed');

    // 4. fs:list-projects answers again: Retry on Home brings its own empty state back.
    await open('/home');
    await expect(error).toBeVisible({ timeout: 60_000 });
    await listProjects(app, null, project);
    await error.getByRole('button', { name: 'Retry' }).click();
    await expect(error).toHaveCount(0, { timeout: 10_000 });
    await expect(main.getByRole('heading', { level: 1, name: 'No agent yet.' })).toBeVisible();
    await expect(main.getByText('Give a project an orchestrator', { exact: false })).toBeVisible();
    seen.homeAfterRetry = await text(main);
    await stepShot(page, '04-home-after-retry');

    seen.pageErrors = pageErrors;
    recordValues(seen);
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    recordValues(seen);
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
