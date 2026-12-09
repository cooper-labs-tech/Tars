import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hideDevIndicator, launchSandboxed, recordValues, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A read of the agents that fails is not an empty fleet (board 3 of the design review, `3-accueil.html`, "Les
 * états de la page"). Until this fix, when `agent.list()` failed, useElectronAgents logged it and kept its list
 * empty: Home, which Tars opens on since #779, said "No agent yet. Add a project, then give it an orchestrator" to
 * someone whose projects and agents were all there.
 *
 * The real app, a sandbox with atlas-api and two agents, Main (its orchestrator) and Frontend, idle, nothing
 * started. Home first lists both, from the app's own list. Then the app's main process refuses agent:list with what
 * its file system says, the sandbox's path in it (an agent:list put in its place, which answers with the app's own
 * agents once told to), and every page that reads the list is opened again:
 *   1. Home: "Tars could not read your agents" and Retry; no title, no "No agent yet", no Add a project; and nothing of
 *      what main rejected with: not Electron's "Error invoking remote method", not the path, not ENOENT (the Audit's
 *      M1 on #795);
 *   2. Retry while it still refuses, the refusal slowed down: the button says Retrying… and is disabled until main
 *      answers (the Audit's N2), the list is asked again, and the error stays;
 *   3. Agents: the error, not "No agents yet" and Create your first agent;
 *   4. the Workspace: the error, not "No agents for this project";
 *   5. a project's page: the error, not "No project yet";
 *   6. Hermes, /chat: "Nothing said yet", not "Hermes has nothing to watch yet"; and no page error (the room's own
 *      read of the list was an uncaught rejection);
 *   6b. New chat, /chats?new=1: the error, not a project marked "no orchestrator" and Create chat off (the Audit's S2);
 *   7. Home again, agent:list answering: Retry brings Main and Frontend back.
 * And no uncaught page error anywhere.
 *
 * Red on a98caca7e5 (feat/b-launch-home, the base): step 1 finds no alert and "No agent yet." in its place; step 6
 * says "Hermes has nothing to watch yet" and the room's read throws. Red on bd01a82e64 (#795 before the Audit's
 * gate): step 1 shows the raw error under the sentence; step 2 never says Retrying…; step 6b shows the record.
 *
 * The artefact: a screenshot per step and values.json with what each read. Re-run:
 *   npx tsc -p electron/tsconfig.json && npx playwright test e2e/agents-read-failure.spec.ts
 */

/** The launch splash, over the page on every document load until its checks answer (4 s at most). */
const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';
const TITLE = 'Tars could not read your agents';

/**
 * Puts an agent:list in the app's main process that refuses with `reason` while one is set, and otherwise answers
 * with the app's own agents (core/agent-manager.ts), without their output as the app's own handler does. Counts
 * every ask. Called again, it only changes the reason.
 */
async function agentList(app: ElectronApplication, reason: string | null, delayMs = 0) {
  const dist = path.resolve(process.cwd(), 'electron', 'dist');
  await app.evaluate(({ ipcMain }, { dist, reason, delayMs }) => {
    const g = globalThis as { e2eAgentListFails?: string | null; e2eAgentListAsks?: number; e2eAgentListPut?: boolean; e2eAgentListDelay?: number };
    g.e2eAgentListFails = reason;
    g.e2eAgentListDelay = delayMs;
    if (g.e2eAgentListPut) return;
    g.e2eAgentListPut = true;
    g.e2eAgentListAsks = 0;
    const { agents } = process.mainModule!.require(`${dist}/core/agent-manager.js`) as { agents: Map<string, Record<string, unknown>> };
    ipcMain.removeHandler('agent:list');
    ipcMain.handle('agent:list', async () => {
      g.e2eAgentListAsks = (g.e2eAgentListAsks ?? 0) + 1;
      if (g.e2eAgentListDelay) await new Promise(resolve => setTimeout(resolve, g.e2eAgentListDelay));
      if (g.e2eAgentListFails) throw new Error(g.e2eAgentListFails);
      return Array.from(agents.values(), agent => ({ ...agent, output: [] }));
    });
  }, { dist, reason, delayMs });
}

const asks = (app: ElectronApplication) => app.evaluate(() => (globalThis as { e2eAgentListAsks?: number }).e2eAgentListAsks ?? 0);

test('a read of the agents that fails says so with Retry on every page that reads them, never that there is none', async () => {
  test.setTimeout(300_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-agents-read-failure-'));
  const dir = path.join(home, '.tars');
  const project = path.join(home, 'code', 'atlas-api');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const agent = (id: string, name: string, role: string) => ({
    id, name, character: 'robot', provider: 'claude', model: 'opus', status: 'idle', role, permissionMode: 'normal',
    projectPath: project, skills: [], createdAt: '2026-12-06T08:00:00.000Z', lastActivity: '2026-12-06T08:00:00.000Z',
  });
  // What the file system says when the list cannot be read: a path, which is the user's and never the page's to show.
  const said = `ENOENT: no such file or directory, open '${path.join(dir, 'agents.json')}'`;
  const RAW = ['Error invoking remote method', 'ENOENT', home];
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('main', 'Main', 'orchestrator'), agent('fe', 'Frontend', 'worker')], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  // Nothing is started: the Workspace would resume both agents on sight.
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31453), DOROTHY_E2E: '1' },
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

    // 0. The app's own list: Home lists both agents.
    await open('/home');
    await expect(main.locator('[data-home-agent="main"]')).toBeVisible({ timeout: 120_000 });
    await expect(main.locator('[data-home-agent="fe"]')).toBeVisible();
    seen.homeRead = (await main.innerText()).replace(/\s+/g, ' ').trim();
    await stepShot(page, '00-home-read');

    // 1. agent:list refuses: Home says so in Tars's words, with Retry, and nothing of an empty fleet.
    await agentList(app, said);
    await open('/home');
    await expect(error).toBeVisible({ timeout: 60_000 });
    for (const raw of RAW) await expect(error, raw).not.toContainText(raw);
    await expect(error.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(main.getByRole('heading', { level: 1 })).toHaveCount(0);
    await expect(main.getByText('No agent yet')).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Add a project' })).toHaveCount(0);
    seen.homeFailed = (await error.innerText()).replace(/\s+/g, ' ').trim();
    await stepShot(page, '01-home-failed');

    // 2. Retry while it still refuses, slowed down: it says so until main answers, then the error stays.
    await agentList(app, said, 1500);
    const before = await asks(app);
    await error.getByRole('button', { name: 'Retry' }).click();
    const pending = error.getByRole('button', { name: 'Retrying…' });
    await expect(pending).toBeVisible({ timeout: 1_000 });
    await expect(pending).toBeDisabled();
    await expect.poll(() => asks(app), { timeout: 10_000 }).toBeGreaterThan(before);
    await expect(error.getByRole('button', { name: 'Retry' })).toBeEnabled({ timeout: 10_000 });
    await expect(error).toBeVisible();
    seen.asksOnRetry = (await asks(app)) - before;
    await agentList(app, said, 0);

    // 3. Agents.
    await open('/agents');
    await expect(error).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('No agents yet')).toHaveCount(0);
    await expect(page.getByText('Create your first agent')).toHaveCount(0);
    await stepShot(page, '03-agents-failed');

    // 4. The Workspace.
    await open('/');
    await expect(error).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('No agents for this project')).toHaveCount(0);
    await expect(page.getByText('Add agents using the toolbar')).toHaveCount(0);
    await stepShot(page, '04-workspace-failed');

    // 5. A project's page, with no project named.
    await open('/project');
    await expect(error).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/No project yet/)).toHaveCount(0);
    await stepShot(page, '05-project-failed');

    // 6. Hermes: it has said nothing yet, which is true; that it has nothing to watch is not known.
    await open('/chat');
    await expect(page.getByText('Nothing said yet', { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Hermes has nothing to watch yet')).toHaveCount(0);
    await stepShot(page, '06-hermes-failed');

    // 6b. New chat: which project has an orchestrator is not known.
    await open('/chats?new=1');
    await expect(error).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('no orchestrator')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create chat' })).toHaveCount(0);
    await stepShot(page, '06b-new-chat-failed');

    // 7. agent:list answers again: Retry on Home brings both agents back.
    await open('/home');
    await expect(error).toBeVisible({ timeout: 60_000 });
    await agentList(app, null, 0);
    await error.getByRole('button', { name: 'Retry' }).click();
    await expect(error).toHaveCount(0, { timeout: 10_000 });
    await expect(main.locator('[data-home-agent="main"]')).toBeVisible();
    await expect(main.locator('[data-home-agent="fe"]')).toBeVisible();
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
    seen.homeAfterRetry = (await main.innerText()).replace(/\s+/g, ' ').trim();
    await stepShot(page, '07-home-after-retry');

    recordValues(seen);
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
  }
});
