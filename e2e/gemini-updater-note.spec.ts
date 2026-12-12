import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { writeFakeClis } from './fake-clis.mjs';

/**
 * A gemini agent starts even when Tars cannot write the settings file that turns gemini's updater off, and its
 * terminal says why (2.0.8, QA's NO-MERGE on #907 at e09921bdd0; the units are cli-updates-off.test.ts's case 14).
 *
 * How it fails, written before the code:
 * 1. The app's data folder cannot hold the file (here a file stands where its `gemini` folder would be), the write
 *    throws, and the start throws with it: the gemini agent no longer starts at all, where it started before 2.0.8.
 * 2. It starts, but nothing says its updater is on: gemini has no other switch for it, so the user is left to meet
 *    its update notice, or its install, with no word of why. The line is in the agent's terminal, which the window
 *    shows, not only in a log.
 *
 * The stand-in gemini (e2e/fake-clis.mjs) with a newer version out: it draws its update screen, since nothing turns
 * its updater off here, which is what the line says. No task is typed into it. Red at e09921bdd0 (no launch), green
 * once the start goes on. The artefact: values.json (the launch, the line as the window is handed it, the panel's
 * rows) and the panel's screenshot.
 */

type Rec = Record<string, unknown> & { agent?: string | null; launch?: boolean; argv?: string[]; updateScreen?: string };
type Api = { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown>; get(id: string): Promise<{ status?: string; output?: string[] } | null> } } };

const AGENT = { id: 'g-blocked', name: 'Gemini Worker' };
const LINE = '[Tars] Gemini\'s updater is on for this agent';

test.skip(process.platform === 'win32', 'the stand-in is a node script started through the shell, as cli-update-screen.spec.ts runs it; the start on every system is cli-updates-off.test.ts\'s');

test('a gemini agent starts when its settings file cannot be written, and its terminal says why its updater is on', async () => {
  test.setTimeout(3 * 60_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-gemini-note-'));
  const project = path.join(home, 'projects', 'demo');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir]) fs.mkdirSync(d, { recursive: true });
  // The app's data folder (launchSandboxed's --user-data-dir) with a file where Tars's `gemini` folder would be (1).
  const profile = path.join(home, 'electron-profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'gemini'), '');
  const fakes = writeFakeClis(home, ['gemini']) as Record<string, string>;
  fs.writeFileSync(path.join(home, 'fake-update.json'), JSON.stringify({ latest: '99.0.0' }));
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: AGENT.id, name: AGENT.name, character: 'robot', provider: 'gemini', status: 'idle', role: 'worker', projectPath: project,
    skills: [], permissionMode: 'bypass', cliPath: fakes.gemini, createdAt: '2026-12-12T08:00:00.000Z', lastActivity: '2026-12-12T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', geminiEnabled: true,
    cliPaths: { gemini: fakes.gemini, additionalPaths: [path.join(home, 'bin')] },
  }));
  const log = path.join(home, 'fake-cli.jsonl');
  const lines = (): Rec[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Rec; } catch { return {}; } }) : []);
  const launchOf = () => lines().find((r) => r.launch && r.agent === AGENT.id);

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31322), DOROTHY_E2E: '1' },
  });
  const values: Record<string, unknown> = {};
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    values.profileGemini = fs.statSync(path.join(profile, 'gemini')).isFile() ? 'a file' : 'a folder';

    values.start = await page.evaluate((id) => (window as unknown as Api).electronAPI.agent.start({ id, prompt: '' }).then((r) => r, (e: Error) => ({ threw: e.message })), AGENT.id);
    await expect.poll(() => !!launchOf(), { timeout: 30_000, message: 'the gemini agent\'s CLI never started (1)' }).toBe(true);
    values.launch = launchOf()?.argv;

    // What the window is handed of the terminal (2).
    const handed = async () => ((await page.evaluate((id) => (window as unknown as Api).electronAPI.agent.get(id), AGENT.id))?.output ?? []).join('');
    await expect.poll(async () => (await handed()).includes(LINE), { timeout: 15_000, message: 'nothing in the agent\'s terminal says its updater is on (2)' }).toBe(true);
    // The output Tars keeps (Logs, a panel mounted later), as the terminal gave it.
    const dist = path.resolve('electron', 'dist');
    const kept = await app.evaluate((_e, { dist, id }) => (process.mainModule!.require(`${dist}/core/agent-manager.js`).agents.get(id)?.output ?? []).join(''), { dist, id: AGENT.id }) as string;
    values.line = kept.split(/\r?\n/).find((l) => l.startsWith('[Tars] '));
    values.status = (await page.evaluate((id) => (window as unknown as Api).electronAPI.agent.get(id), AGENT.id))?.status;

    // And in the panel a person opens.
    await page.getByText(AGENT.name, { exact: true }).first().click();
    await expect(page.locator('.xterm')).toHaveCount(1, { timeout: 15_000 });
    const rows = page.locator('.xterm .xterm-rows > div');
    await expect.poll(async () => (await rows.allInnerTexts()).join('\n').replace(/ /g, ' ').includes('[Tars] Gemini\'s updater is on'), { timeout: 15_000, message: 'the panel does not show it (2)' }).toBe(true);
    values.panel = (await rows.allInnerTexts()).map((r) => r.replace(/ /g, ' ').trimEnd()).filter(Boolean);
    values.screens = lines().filter((r) => r.updateScreen).length;
    values.errors = errors;
    await stepShot(page, 'gemini-updater-note');

    expect(values.line, 'the line names the file Tars could not write and why').toContain(path.join(profile, 'gemini', 'system-settings.json'));
    expect(values.status, 'the agent was marked failed').not.toBe('error');
    expect(errors, 'the page reported errors').toEqual([]);
  } finally {
    recordValues(values);
    await app.close().catch(() => { /* gone */ });
    await removeHome(home).catch(() => { /* kept for a look */ });
  }
});
