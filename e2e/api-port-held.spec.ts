import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Another process holds Tars's port: no agent starts, the window says who holds it, and Retry gets the port back once
 * it is free (the Audit's sign-off of the design review's chapter 1, frame "the local API port is held"; #541's gate
 * kept the token from the holder, this makes it visible and recoverable).
 *
 * How it can fail, written before the code:
 * E1. An agent's CLI starts while another process holds the port, or the holder gets a request carrying a token.
 * E2. The window cannot read the API's state, or the state names no holder (this test runner's pid and name).
 * E3. The agent's card says nothing, or says the refusal without naming the holder.
 * E4. Once the holder is gone, Retry does not get the port back, or the agent still cannot start.
 * E5. An uncaught error in the page.
 * The holder is a plain HTTP server in this test's own process, so its pid is known. DOROTHY_API_RETRY_MS=200 (a test
 * build only) gives the port up in under two seconds instead of ninety. Red on main 58f2863b44: E2 (no localApi.state), E3
 * (the agent is left idle, the refusal a rejected promise) and E4 (no localApi.retry). The artefact: values.json (the
 * states, the card's words, what the holder received), screenshots.
 */

type ApiState = { phase: string; holder: { pid: number | null; name: string | null; user: string | null } | null };
type Api = { electronAPI: {
  localApi: { state(): Promise<ApiState>; retry(): Promise<ApiState> };
  agent: { start(o: { id: string; prompt: string }): Promise<unknown>; get(id: string): Promise<{ status: string; error?: string } | null> };
} };

test('a port held by another process: no agent starts, the window names the holder, and Retry gets the port back', async () => {
  test.setTimeout(240_000);
  const port = Number(apiPort(31650));
  const received: Array<{ url?: string; authorization: boolean }> = [];
  const holder = http.createServer((req, res) => { received.push({ url: req.url, authorization: !!req.headers.authorization }); res.end('not tars'); });
  await new Promise<void>((resolve) => holder.listen(port, '127.0.0.1', resolve));
  let holderOpen = true;

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-port-held-'));
  const project = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(project, { recursive: true });
  const cli = writeNodeCli(path.join(home, 'stand-in-claude.cjs'), [
    "const fs = require('fs');",
    "if (process.argv.includes('--version')) { console.log('2.1.312 (Claude Code)'); process.exit(0); }",
    `fs.writeFileSync(${JSON.stringify(path.join(home, 'cli-started.json'))}, JSON.stringify({ token: !!process.env.CLAUDE_MGR_API_TOKEN, url: process.env.CLAUDE_MGR_API_URL }));`,
    "process.stdout.write('stand-in ready\\r\\n');",
    'process.stdin.resume();',
    '',
  ].join('\n'));
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: 'w', name: 'Harbor Worker', character: 'robot', provider: 'claude', role: 'worker', status: 'idle', projectPath: project,
    skills: [], cliPath: cli, permissionMode: 'normal', createdAt: '2026-12-08T08:00:00.000Z', lastActivity: '2026-12-08T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const values: Record<string, unknown> = { holderPid: process.pid };
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: String(port), DOROTHY_E2E: '1', DOROTHY_API_RETRY_MS: '200' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    const api = () => page.evaluate(() => (window as unknown as Api).electronAPI.localApi.state());

    // E2. Tars gives the port up, and its state names this process.
    await expect.poll(async () => (await api()).phase, { timeout: 60_000 }).toBe('failed');
    await expect.poll(async () => (await api()).holder?.pid ?? null, { timeout: 20_000 }).toBe(process.pid);
    const failed = await api();
    keep({ failed });

    // E1. A start is refused: the CLI never runs, and the holder hears no token.
    const answer = await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'w', prompt: '' }));
    keep({ answer });
    expect(answer).toMatchObject({ success: false, code: 'port_held' });
    await page.waitForTimeout(1_500);
    expect(fs.existsSync(path.join(home, 'cli-started.json'))).toBe(false);
    expect(received.filter(r => r.authorization)).toEqual([]);

    // E3. The agent says why, naming the holder, and its card shows it.
    const agent = await page.evaluate(() => (window as unknown as Api).electronAPI.agent.get('w'));
    keep({ agent: { status: agent?.status, error: agent?.error } });
    expect(agent?.status).toBe('error');
    expect(agent?.error).toContain(`(pid ${process.pid})`);
    expect(agent?.error).toMatch(/no agent starts or resumes/);
    await expect(page.locator('main').getByText(`(pid ${process.pid})`, { exact: false }).first()).toBeVisible({ timeout: 20_000 });
    await stepShot(page, 'port-held-card');

    // E4. The holder goes, Retry gets the port back, and the agent starts with its token on Tars's own port.
    await new Promise<void>((resolve) => holder.close(() => resolve()));
    holderOpen = false;
    const retried = await page.evaluate(() => (window as unknown as Api).electronAPI.localApi.retry());
    keep({ retried });
    await expect.poll(async () => (await api()).phase, { timeout: 30_000 }).toBe('listening');
    expect((await api()).holder).toBeNull();
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'w', prompt: '' }));
    await expect.poll(() => fs.existsSync(path.join(home, 'cli-started.json')), { timeout: 30_000 }).toBe(true);
    const started = JSON.parse(fs.readFileSync(path.join(home, 'cli-started.json'), 'utf8'));
    keep({ started, received });
    expect(started).toEqual({ token: true, url: `http://127.0.0.1:${port}` });
    await stepShot(page, 'port-back-agent-started');

    expect(errors).toEqual([]);
  } finally {
    await app.close();
    if (holderOpen) holder.close();
    await removeHome(home);
  }
});
