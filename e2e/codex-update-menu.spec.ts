import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { writeFakeClis } from './fake-clis.mjs';

/**
 * codex's update menu never opens in an agent's terminal: a message Tars types there must not start a global npm
 * install (the measures of 2026-12-08, t-06586365, made its own PR by t-a5da46ed).
 *
 * Measured on codex-cli 0.163 that day, started bare in a terminal with a newer version out: in 2 starts of 3 it
 * first drew "Update available · 0.163.0 → <new>", "› 1. Update now (runs `npm install -g @openai/codex`)" selected,
 * 2. Skip, 3. Skip until next version, "enter continue · esc skip", before any session. With
 * `-c check_for_update_on_startup=false` it drew no update at all, menu or notice (measured).
 *
 * How it fails, written before the code (2026-12-09):
 * 1. A codex agent Tars starts on a task opens on the menu: the task on its command line waits behind it, and the
 *    agent never begins (Tars shows it starting, then running, and nothing runs).
 * 2. A message sent to a codex agent while it starts is typed into the menu: its Enter takes "Update now", and codex
 *    runs `npm install -g @openai/codex` from the agent's terminal, with the user's npm, then exits.
 * 3. Only the first start is covered: a session resumed (`codex resume`, a wake), forked (`codex fork`, a restart)
 *    or started bare (the window's Start, autostart) still opens on the menu.
 * 4. The update is turned off for good in the user's ~/.codex/config.toml, rather than for the runs Tars makes.
 *
 * Two codex agents, the stand-in of e2e/fake-codex.mjs, whose home's version.json names a newer version none
 * dismissed (its menu is drawn unless the check is off, as measured): one started from the window on a task, the
 * other started bare and sent a message at once by its project's orchestrator. The resumed and forked lines are
 * codex-commands.test.ts's (9). The artefact: values.json (each launch's line, what the stand-in logged).
 */

type Rec = Record<string, unknown> & { pid?: number; launch?: boolean; argv?: string[]; turn?: boolean; text?: string; head?: string; updateRun?: boolean; updateMenu?: string };
type Api = { electronAPI: { agent: {
  start(p: { id: string; prompt: string }): Promise<unknown>;
  get(id: string): Promise<{ id: string; status: string; cliRunning?: boolean } | null>;
} } };

test.skip(process.platform === 'win32', 'the stand-in is a node script started through the shell, as cli-matrix.spec.ts runs it on macOS and Linux; the line codex is started with is codex-commands.test.ts\'s on every system');

test('a codex agent never opens on codex\'s update menu, started on a task or messaged while it starts', async () => {
  test.setTimeout(4 * 60_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-codex-update-'));
  const project = path.join(home, 'projects', 'demo');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir, path.join(home, '.codex')]) fs.mkdirSync(d, { recursive: true });
  const fakes = writeFakeClis(home, ['codex']) as Record<string, string>;
  const bin = path.join(home, 'bin');
  // Its last update check found a newer version, none dismissed.
  fs.writeFileSync(path.join(home, '.codex', 'version.json'), JSON.stringify({ latest_version: '0.174.0', last_checked_at: new Date().toISOString(), dismissed_version: null }));
  const agent = (id: string, name: string, role: string) => ({
    id, name, character: 'robot', provider: 'codex', status: 'idle', role, projectPath: project, skills: [], permissionMode: 'bypass',
    cliPath: fakes.codex, createdAt: '2026-12-09T08:00:00.000Z', lastActivity: '2026-12-09T08:00:00.000Z',
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    agent('c-lead', 'Project Lead', 'orchestrator'), agent('c-task', 'Codex On A Task', 'worker'), agent('c-msg', 'Codex Messaged', 'worker'),
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', codexEnabled: true,
    cliPaths: { codex: fakes.codex, additionalPaths: [bin] },
  }));
  const port = apiPort(31301);
  const dist = path.resolve('electron', 'dist');
  const log = path.join(home, 'fake-codex.jsonl');
  const lines = (): Rec[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Rec; } catch { return {}; } }) : []);
  const launches = () => lines().filter((r) => r.launch);
  const ranIn = (pid: number | undefined, words: string) => lines().some((r) => r.pid === pid && r.turn && (String(r.text ?? '').includes(words) || String(r.head ?? '').includes(words)));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    const token = await app.evaluate((_e, { dist }) => process.mainModule!.require(`${dist}/core/agent-tokens.js`).mintRunToken('c-lead').token as string, { dist });

    // ── Started from the window on a task (1) ──
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'c-task', prompt: 'TASK>> ECHO started' }));
    await expect.poll(() => launches().length, { timeout: 30_000, message: 'its codex started' }).toBe(1);
    const onTask = launches()[0];

    // ── Started bare, and messaged at once by its orchestrator (2) ──
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'c-msg', prompt: '' }));
    const sent = await fetch(`http://127.0.0.1:${port}/api/agents/c-msg/message`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Tars-Caller-Id': 'c-lead' },
      body: JSON.stringify({ message: 'MSG>> ECHO messaged' }),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    await expect.poll(() => launches().length, { timeout: 30_000, message: 'the second codex started' }).toBe(2);
    const bare = launches()[1];

    // Both given the time to run what they were given, or to show they will not.
    const until = Date.now() + 30_000;
    while (Date.now() < until && !(ranIn(onTask.pid, 'TASK>> ECHO started') && ranIn(bare.pid, 'MSG>> ECHO messaged'))) await new Promise((r) => setTimeout(r, 500));
    const values = {
      sent,
      launches: launches().map((l) => ({ pid: l.pid, argv: l.argv })),
      menus: lines().filter((r) => r.updateMenu).map((r) => ({ pid: r.pid, version: r.updateMenu })),
      updateRuns: lines().filter((r) => r.updateRun).map((r) => r.pid),
      ignoredOnTheMenu: lines().filter((r) => r.ignoredOnUpdateMenu).length,
      taskRan: ranIn(onTask.pid, 'TASK>> ECHO started'),
      messageRan: ranIn(bare.pid, 'MSG>> ECHO messaged'),
    };
    recordValues(values);

    expect(values.updateRuns, 'a message\'s Enter took "Update now": codex ran npm install -g from an agent\'s terminal (2)').toEqual([]);
    expect(values.menus, 'codex opened on its update menu (1, 2)').toEqual([]);
    expect(values.taskRan, 'the task on its command line never ran (1)').toBe(true);
    expect(values.messageRan, 'the message never ran (2)').toBe(true);
    // The check is off for these runs, on the command line, never in the user's config (3, 4).
    for (const l of [onTask, bare]) {
      const argv = l.argv ?? [];
      expect(argv[argv.indexOf('check_for_update_on_startup=false') - 1], JSON.stringify(argv)).toBe('-c');
    }
    expect(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).not.toMatch(/check_for_update_on_startup/);
  } finally {
    await app.close().catch(() => { /* gone */ });
    await removeHome(home).catch(() => { /* kept for a look */ });
  }
});
