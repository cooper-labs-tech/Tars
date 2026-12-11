import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { writeFakeClis } from './fake-clis.mjs';

/**
 * No CLI Tars starts opens on its update screen, where a task Tars types would answer it (2.0.8, t-aa6cf2e9, the
 * lesson of the permissions measure's incident: a key typed into codex's update screen installed a new codex into
 * the shared global prefix of nvm, reports/permissions-all-clis/AUDIT.md §4).
 *
 * How it fails, written before the code (the units are cli-updates-off.test.ts's):
 * 1. A CLI Tars starts keeps its updater on, and opens on an update screen with "Update now" selected.
 * 2. A task Tars types into it while it starts (its orchestrator's message) is typed into that screen: its Enter takes
 *    "Update now", the CLI updates itself from the agent's terminal and exits, and the task never runs.
 * 3. Only some CLIs are covered: each CLI of the matrix but codex (#863's own spec, codex-update-menu.spec.ts) is here.
 *
 * The CLIs of the matrix, as e2e/fake-clis.mjs stands in for them, each with a newer version out
 * (<home>/fake-update.json): a stand-in draws the screen unless the switch its real CLI reads is set
 * (reports/cli-autoupdate/SOURCES.md). Each agent is started bare, then sent a task at once by its project's
 * orchestrator over the local API, which Tars types into its terminal. Red on main (gemini, opencode, pi and grok
 * open on the screen, and the task's Enter runs their update), green once each starts with its updater off.
 * The artefact: values.json (each launch's line, the screens drawn, the updates run, the tasks that ran).
 */

type Rec = Record<string, unknown> & { pid?: number; agent?: string | null; kind?: string; launch?: boolean; argv?: string[]; turn?: boolean; text?: string; head?: string; updateRun?: string; updateScreen?: string };
type Api = { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } };

const CLIS = [
  { id: 'u-claude', provider: 'claude', fake: 'claude' },
  { id: 'u-qwen', provider: 'qwen-code', fake: 'qwen-code' },
  { id: 'u-gemini', provider: 'gemini', fake: 'gemini' },
  { id: 'u-opencode', provider: 'opencode', fake: 'opencode' },
  { id: 'u-pi', provider: 'pi', fake: 'pi' },
  { id: 'u-amp', provider: 'amp', fake: 'amp' },
  { id: 'u-grok', provider: 'grok', fake: 'grok' },
];

test.skip(process.platform === 'win32', 'the stand-ins are node scripts started through the shell, as cli-matrix.spec.ts runs them on macOS and Linux; what each CLI is started with is cli-updates-off.test.ts\'s on every system');

test('no cli tars starts opens on an update screen that a task typed by tars would answer', async () => {
  test.setTimeout(5 * 60_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-cli-update-'));
  const project = path.join(home, 'projects', 'demo');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir]) fs.mkdirSync(d, { recursive: true });
  const fakes = writeFakeClis(home, CLIS.map((c) => c.fake)) as Record<string, string>;
  const bin = path.join(home, 'bin');
  // Each CLI's last check found a newer version.
  fs.writeFileSync(path.join(home, 'fake-update.json'), JSON.stringify({ latest: '99.0.0' }));
  const record = (id: string, name: string, provider: string, cliPath: string, role: string) => ({
    id, name, character: 'robot', provider, status: 'idle', role, projectPath: project, skills: [], permissionMode: 'bypass',
    cliPath, createdAt: '2026-12-11T08:00:00.000Z', lastActivity: '2026-12-11T08:00:00.000Z',
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    record('u-lead', 'Project Lead', 'claude', fakes.claude, 'orchestrator'),
    ...CLIS.map((c) => record(c.id, `${c.provider} worker`, c.provider, fakes[c.fake], 'worker')),
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9',
    cliPaths: { claude: fakes.claude, gemini: fakes.gemini, opencode: fakes.opencode, pi: fakes.pi, amp: fakes.amp, grok: fakes.grok, qwencode: fakes['qwen-code'], additionalPaths: [bin] },
    geminiEnabled: true, opencodeEnabled: true, piEnabled: true, ampEnabled: true, grokEnabled: true, qwenEnabled: true,
  }));
  const port = apiPort(31305);
  const dist = path.resolve('electron', 'dist');
  const log = path.join(home, 'fake-cli.jsonl');
  const lines = (): Rec[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Rec; } catch { return {}; } }) : []);
  const launchOf = (id: string) => lines().find((r) => r.launch && r.agent === id);
  // The task heads what Tars types (a CLI without Claude Code's hooks gets Tars's own words after it): it ran when the
  // line typed with it at its head became a turn, the next line of that CLI's, and not an update.
  const ran = (id: string) => {
    const mine = lines().filter((r) => r.agent === id);
    return mine.some((r, i) => typeof r.head === 'string' && r.head.includes(`TASK>> ECHO ${id}`) && !!mine[i + 1]?.turn);
  };

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    const token = await app.evaluate((_e, { dist }) => process.mainModule!.require(`${dist}/core/agent-tokens.js`).mintRunToken('u-lead').token as string, { dist });

    const sent: Record<string, unknown> = {};
    for (const c of CLIS) {
      // Started bare, as the window's Start does, and sent a task at once by its orchestrator (1, 2).
      await page.evaluate((id) => (window as unknown as Api).electronAPI.agent.start({ id, prompt: '' }), c.id);
      sent[c.id] = await fetch(`http://127.0.0.1:${port}/api/agents/${c.id}/message`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Tars-Caller-Id': 'u-lead' },
        body: JSON.stringify({ message: `TASK>> ECHO ${c.id}` }),
      }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
      await expect.poll(() => !!launchOf(c.id), { timeout: 30_000, message: `${c.provider}'s CLI started` }).toBe(true);
    }

    // Each given the time to run its task, or to show it will not.
    const until = Date.now() + 45_000;
    while (Date.now() < until && !CLIS.every((c) => ran(c.id) || lines().some((r) => r.agent === c.id && r.updateRun))) await new Promise((r) => setTimeout(r, 500));
    const all = lines();
    const values = {
      sent,
      launches: CLIS.map((c) => ({ provider: c.provider, argv: launchOf(c.id)?.argv })),
      screens: all.filter((r) => r.updateScreen).map((r) => r.kind),
      updateRuns: all.filter((r) => r.updateRun).map((r) => r.kind),
      ran: Object.fromEntries(CLIS.map((c) => [c.provider, ran(c.id)])),
      // What each stand-in logged, launch to last line, for a look at a red cell.
      records: Object.fromEntries(CLIS.map((c) => [c.provider, all.filter((r) => r.agent === c.id).map((r) => ({ t: r.t, launch: r.launch, question: r.question, typed: r.typed, head: r.head, turn: r.turn, text: r.text, answered: r.answered, updateScreen: r.updateScreen, updateRun: r.updateRun, lost: r.lost, hook: r.hook, exit: r.exit, crashed: r.crashed, exited: r.exited }))])),
    };
    recordValues(values);

    expect(values.updateRuns, 'a task\'s Enter took "Update now": the CLI updated itself from an agent\'s terminal (2)').toEqual([]);
    expect(values.screens, 'a CLI opened on its update screen (1, 3)').toEqual([]);
    expect(values.ran, 'a task Tars typed never ran (2)').toEqual(Object.fromEntries(CLIS.map((c) => [c.provider, true])));
  } finally {
    await app.close().catch(() => { /* gone */ });
    await removeHome(home).catch(() => { /* kept for a look */ });
  }
});
