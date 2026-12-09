import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Tars quits on SIGTERM and SIGINT, as it quits from its menu, and on macOS still keeps running when its window is only
 * closed.
 *
 * Measured on 2.0.6 and on #864's build (09/12): SIGTERM left a packaged Tars running for good, windowless. Electron's
 * own signal handler starts the quit; Tars's first before-quit pass holds it while the terminals end, then calls
 * app.quit() again; that second quit closes the window, but Electron no longer counts itself quitting and emits
 * window-all-closed instead of will-quit, and on macOS Tars's window-all-closed keeps the app running, as a closed
 * window should. The same chain from app.quit() alone (the menu's Quit) goes through will-quit and exits in 2 s.
 *
 * How it can fail, written before the fix:
 * Q1. SIGTERM, or SIGINT (Ctrl+C in the terminal Tars was started from), leaves Tars running: no exit within 20 s.
 * Q2. It exits without its shutdown: the agents saved and every terminal ended (the first before-quit pass, which says
 *     "App quitting, saving agents and ending every terminal") did not run.
 * Q3. The second pass's steps (the vault closed, the OpenAI bridge stopped) run twice.
 * Q4. On macOS, closing the window alone now quits Tars: it must keep running, its API answering.
 * Windows has no POSIX signal: its gentle end, taskkill without /F, closes the window, which Tars hides to the tray by
 * design (core/desktop-lifecycle.ts), and the system's own end (log off, shut down) comes as the window's session-end,
 * covered by desktop-shell.win32.spec.ts. Q1 to Q3 run on macOS and Linux; on Linux window-all-closed already quits,
 * so they hold there on main too. The artefact: values.json (per signal: the exit, its code, the time, the log lines).
 */

test.skip(process.platform === 'win32', 'no POSIX signal on Windows: taskkill without /F closes the window, which Tars hides to the tray by design; the system\'s own end is the window\'s session-end, covered by desktop-shell.win32.spec.ts');

const health = (port: number) => new Promise<boolean>((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 1_000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  req.on('error', () => resolve(false));
  req.on('timeout', () => { req.destroy(); resolve(false); });
});

function sandbox(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-quit-signal-'));
  fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  return home;
}

const values: Record<string, unknown> = {};

for (const [signal, base] of [['SIGTERM', 31657], ['SIGINT', 31658]] as const) {
  test(`Q1 to Q3. ${signal} quits Tars, after its shutdown, once`, async () => {
    test.setTimeout(150_000);
    const home = sandbox();
    const port = Number(apiPort(base));
    const app = await launchSandboxed(electron, home, { env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: String(port), DOROTHY_E2E: '1' } });
    const child = app.process();
    let log = '';
    child.stdout?.on('data', (d) => { log += String(d); });
    child.stderr?.on('data', (d) => { log += String(d); });
    let exit: { code: number | null; signal: string | null; ms: number } | null = null;
    try {
      await app.firstWindow();
      await expect.poll(() => health(port), { timeout: 60_000 }).toBe(true);
      const t0 = Date.now();
      const exited = new Promise<void>((resolve) => child.once('exit', (code, sig) => { exit = { code, signal: sig, ms: Date.now() - t0 }; resolve(); }));
      process.kill(child.pid!, signal);
      await Promise.race([exited, new Promise((r) => setTimeout(r, 20_000))]);
      const lines = log.split('\n').filter((l) => /App quitting|closing what the terminals no longer need|Vault database closed|\[quit\]/.test(l));
      values[signal] = { exit, lines };
      recordValues(values);
      expect(exit, `${signal} left Tars running for 20 s`).not.toBeNull();
      expect(log).toContain('App quitting, saving agents and ending every terminal');
      expect(log.split('closing what the terminals no longer need').length - 1, 'the second pass ran once').toBe(1);
    } finally {
      if (!exit && child.pid) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
      await removeHome(home);
    }
  });
}

test('Q4. on macOS, closing the window alone keeps Tars running', async () => {
  test.skip(process.platform !== 'darwin', 'on Linux closing the last window quits Tars, as it always has (main.ts window-all-closed)');
  test.setTimeout(150_000);
  const home = sandbox();
  const port = Number(apiPort(31659));
  const app = await launchSandboxed(electron, home, { env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: String(port), DOROTHY_E2E: '1' } });
  const child = app.process();
  let exited = false;
  child.once('exit', () => { exited = true; });
  try {
    await app.firstWindow();
    await expect.poll(() => health(port), { timeout: 60_000 }).toBe(true);
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.getURL().includes('tray-panel')) w.close();
    });
    await new Promise((r) => setTimeout(r, 5_000));
    const answering = await health(port);
    values.Q4 = { exited, answering };
    recordValues(values);
    expect(exited, 'closing the window quit Tars').toBe(false);
    expect(answering).toBe(true);
  } finally {
    await app.close().catch(() => {});
    if (!exited && child.pid) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
    await removeHome(home);
  }
});
