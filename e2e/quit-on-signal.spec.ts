import { test, expect, _electron as electron } from '@playwright/test';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Tars quits on SIGTERM and SIGINT with no agent terminal open, as it does with one and as it does on the system's quit,
 * and on macOS still keeps running when its window is only closed.
 *
 * Measured on 2.0.6 and on #864's build (09/12), then in a development build of main: SIGTERM with no terminal open left
 * Tars running for good, windowless. With an agent's terminal open, main already quit (the Audit's A1 of #868, Q5 here).
 * The condition is a quit Electron begins on a signal while no terminal is open:
 * - Electron emits before-quit for it; the first pass holds it and asks endAllTerminals, which with no terminal resolves
 *   at once, so the pass's own app.quit() ran before Electron was done with its quit;
 * - that inner quit closed the window; then Electron, its quit held, stopped counting itself quitting, and emitted
 *   window-all-closed instead of will-quit, which on macOS keeps Tars running, as a closed window should;
 * - app.quit() from Tars's code (the tray's Quit) returns before that call is made, and a terminal's end comes in a
 *   later turn: both went through. The system's quit Apple Event went through on main 6 times of 7 (Q6) and left Tars
 *   running once: the same race, rarer. Deferring the call by one turn (setImmediate) is the fix.
 *
 * How it can fail, written before the fix:
 * Q1. SIGTERM, or SIGINT (Ctrl+C in the terminal Tars was started from), with no terminal open, leaves Tars running: no
 *     exit within 20 s.
 * Q2. It exits without its shutdown: the first before-quit pass ("App quitting, saving agents and ending every
 *     terminal") did not run.
 * Q3. The second pass (the vault closed, the OpenAI bridge stopped) runs twice, or not at all.
 * Q4. On macOS, closing the window alone now quits Tars: it must keep running, its API answering.
 * Q5. With an agent's terminal open (a CLI deaf to the hangup, and its child), SIGTERM makes Tars exit before that tree
 *     is gone, leaves a process of it, or exits without writing agents.json. Green on main too: it guards the shutdown
 *     the fix must keep, it does not witness the defect.
 * Q6. On macOS, the system's quit (the quit Apple Event: the Dock's Quit, a logout) with no terminal open leaves Tars
 *     running, or quits it without its shutdown or with the second pass twice. Sent to this one process by its pid.
 *     On main it exited 6 times of 7: it guards the fix more than it witnesses the defect. Cmd+Q is not driven here.
 *
 * Windows has no POSIX signal: its gentle end, taskkill without /F, closes the window, which Tars hides to the tray by
 * design (core/desktop-lifecycle.ts), and the system's own end (log off, shut down) comes as the window's session-end,
 * covered by desktop-shell.win32.spec.ts. Linux: Q1 to Q3 and Q5 can run there, where window-all-closed already quit
 * on main, but nothing runs them there today (CI's ubuntu job runs no Playwright), so that half is unmeasured.
 * The artefact: values.json (per case: the exit, its code, the time, the log lines, and Q5's process tree).
 */

test.skip(process.platform === 'win32', 'no POSIX signal on Windows: taskkill without /F closes the window, which Tars hides to the tray by design; the system\'s own end is the window\'s session-end, covered by desktop-shell.win32.spec.ts');

type Api = { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown>; list(): Promise<Array<{ id: string; cliRunning?: boolean }>> } } };

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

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

const launch = (home: string, port: number) => launchSandboxed(electron, home, { env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: String(port), DOROTHY_E2E: '1' } });

/** The quit Apple Event, to this one process: what the Dock's Quit and a logout send. */
const appleEventQuit = (pid: number) => new Promise<string>((resolve) => {
  const script = `ObjC.import('AppKit'); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); a.isNil() ? 'no such application' : (a.terminate ? 'sent' : 'refused')`;
  execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], (err, out) => resolve(err ? `error: ${err.message}` : out.trim()));
});

const values: Record<string, unknown> = {};

const quitCases: Array<[string, number, (pid: number) => Promise<unknown>]> = [
  ['SIGTERM', 31657, async (pid) => process.kill(pid, 'SIGTERM')],
  ['SIGINT', 31658, async (pid) => process.kill(pid, 'SIGINT')],
  ['the quit Apple Event', 31663, appleEventQuit],
];

for (const [how, base, quit] of quitCases) {
  const title = how.startsWith('SIG') ? `Q1 to Q3. ${how} with no terminal open quits Tars, after its shutdown, once` : `Q6. on macOS, ${how} with no terminal open quits Tars, after its shutdown, once`;
  test(title, async () => {
    test.skip(!how.startsWith('SIG') && process.platform !== 'darwin', 'an Apple Event is macOS only');
    test.setTimeout(150_000);
    const home = sandbox();
    const port = Number(apiPort(base));
    const app = await launch(home, port);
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
      const sent = await quit(child.pid!);
      await Promise.race([exited, new Promise((r) => setTimeout(r, 20_000))]);
      const lines = log.split('\n').filter((l) => /App quitting|closing what the terminals no longer need|Vault database closed|\[quit\]/.test(l));
      values[how] = { sent, exit, lines };
      recordValues(values);
      expect(exit, `${how} left Tars running for 20 s`).not.toBeNull();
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
  const app = await launch(home, port);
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

test('Q5. SIGTERM with an agent terminal open: the CLI tree ends, agents.json is written, then Tars exits', async () => {
  test.setTimeout(240_000);
  const home = sandbox();
  const dir = path.join(home, '.tars');
  const project = path.join(home, 'projects', 'demo');
  fs.mkdirSync(project, { recursive: true });
  const pidsFile = path.join(home, 'cli-pids');
  const cli = path.join(home, 'deaf-cli.cjs');
  fs.writeFileSync(cli, [
    `#!${process.execPath}`,
    "process.on('SIGHUP', () => {}); process.on('SIGTERM', () => {});",
    "const { spawn } = require('child_process');",
    "const child = spawn('/bin/sh', ['-c', 'trap \"\" HUP TERM; exec sleep 300'], { stdio: 'ignore' });",
    `require('fs').appendFileSync(${JSON.stringify(pidsFile)}, process.pid + '\\n' + child.pid + '\\n');`,
    "process.stdout.write('stand-in ready\\n');",
    'process.stdin.resume();',
    '',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: 'q5', name: 'Deaf One', character: 'robot', provider: 'claude', status: 'idle', role: 'worker',
    projectPath: project, skills: [], cliPath: cli,
    createdAt: '2026-10-01T08:00:00.000Z', lastActivity: '2026-10-01T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  const readPids = () => (fs.existsSync(pidsFile) ? fs.readFileSync(pidsFile, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  const port = Number(apiPort(31660));
  const app = await launch(home, port);
  const child = app.process();
  let log = '';
  child.stdout?.on('data', (d) => { log += String(d); });
  child.stderr?.on('data', (d) => { log += String(d); });
  let exitedAt: number | null = null;
  let exitCode: number | null = null;
  child.once('exit', (code) => { exitedAt = Date.now(); exitCode = code; });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'q5', prompt: '' }));
    await expect.poll(() => readPids().length, { timeout: 30_000 }).toBe(2);
    const savedBefore = fs.statSync(path.join(dir, 'agents.json')).mtimeMs;
    const quitAt = Date.now();
    process.kill(child.pid!, 'SIGTERM');
    let endedAt: number | null = null;
    for (const until = Date.now() + 8_000; Date.now() < until; await new Promise((r) => setTimeout(r, 50))) {
      if (!readPids().some(alive)) { endedAt = Date.now(); break; }
    }
    for (const until = Date.now() + 20_000; exitedAt === null && Date.now() < until; await new Promise((r) => setTimeout(r, 100))) { /* wait */ }
    const left = readPids().filter(alive);
    const savedAfter = fs.statSync(path.join(dir, 'agents.json')).mtimeMs;
    const lines = log.split('\n').filter((l) => /App quitting|closing what the terminals no longer need|\[quit\]/.test(l));
    values.Q5 = {
      cliTreeEndedMs: endedAt === null ? null : endedAt - quitAt,
      exitedMs: exitedAt === null ? null : (exitedAt as number) - quitAt,
      exitCode, left, agentsJsonWrittenAfterSignal: savedAfter > savedBefore, lines,
    };
    recordValues(values);
    expect(endedAt, 'the CLI tree was still alive 8 s after the signal').not.toBeNull();
    expect(exitedAt, 'Tars still running 20 s after SIGTERM').not.toBeNull();
    expect(exitedAt!, 'Tars exited before the CLI tree was gone').toBeGreaterThanOrEqual(endedAt!);
    expect(left).toEqual([]);
    expect(savedAfter, 'agents.json was not written after the signal').toBeGreaterThan(savedBefore);
  } finally {
    for (const pid of readPids()) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    if (exitedAt === null && child.pid) { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } }
    await removeHome(home);
  }
});
