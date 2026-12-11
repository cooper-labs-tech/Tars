import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A command Tars runs outside an agent's terminal ends with the quit (BAC-670, the class), in the real app.
 *
 * Two `codex login status` left by a quit held, on the Linux VM, the pipes Playwright hands Electron, and app.close()
 * never ended (codex-probes-end-on-quit.spec.ts). Every command the main process started with a bare execFile, exec
 * or spawn could do the same: `gws auth status`, `claude mcp list` and `add`, git, gh, a login shell. They now go
 * through core/held-exec.ts, which the quit ends. This one drives `gws auth status`, which Settings > Google Workspace
 * asks: the stand-in gws, in the sandbox home's .local/bin where Tars looks for it (behind npm's .cmd shim on
 * Windows), writes down its start, starts a child, and answers nothing. The run asks, waits until both run, quits,
 * and asserts:
 * - app.close() ends in under 30 s (on Linux, before the fix, it never ended: the cap below says so);
 * - the stand-in and its child are gone 5 s after the quit.
 * The artefact: values.json (the pids, alive before and after, the close's time), starts.jsonl.
 */

const CLOSE_CAP_MS = 30_000;

/** A gws that writes its start and its child's pid down, and answers nothing. */
function writeStandIn(home: string, log: string): void {
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const script = [
    "const fs = require('fs'); const { spawn } = require('child_process');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });",
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, child: child.pid, argv: process.argv.slice(2) }) + '\\n');`,
    'setInterval(() => {}, 1 << 30);',
    '',
  ].join('\n');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, 'gws.js'), script);
    fs.writeFileSync(path.join(bin, 'gws.cmd'), [
      '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
      `SET "_prog=${process.execPath}"`, '',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\gws.js" %*', '',
    ].join('\r\n'));
    return;
  }
  fs.writeFileSync(path.join(bin, 'gws'), `#!${process.execPath}\n${script}`, { mode: 0o755 });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('a command Tars asks outside a terminal ends with the quit', async () => {
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-commands-quit-'));
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(home, 'starts.jsonl');
  writeStandIn(home, log);
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false }));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  const starts = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { pid: number; child: number; argv: string[] }) : []);
  const pids = () => starts().flatMap((s) => [s.pid, s.child]);
  const values: Record<string, unknown> = { home, platform: process.platform };
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31664), DOROTHY_E2E: '1' },
  });
  let closed = false;
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI);
    // Not awaited: the stand-in never answers.
    await page.evaluate(() => { void (window as unknown as { electronAPI: { gws: { authStatus(): Promise<unknown> } } }).electronAPI.gws.authStatus(); });

    await expect.poll(() => starts().filter((s) => s.argv.join(' ') === 'auth status --json' && alive(s.pid) && alive(s.child)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    keep({ beforeQuit: starts().map((s) => ({ ...s, alive: alive(s.pid), childAlive: alive(s.child) })) });

    const began = Date.now();
    const close = app.close().then(() => 'closed' as const);
    closed = true;
    const ended = await Promise.race([close, new Promise<'cap'>((resolve) => setTimeout(() => resolve('cap'), CLOSE_CAP_MS))]);
    const closeMs = Date.now() - began;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const left = pids().filter(alive);
    keep({ ended, closeMs, left, afterQuit: starts().map((s) => ({ ...s, alive: alive(s.pid), childAlive: alive(s.child) })) });
    expect(left, 'gws auth status, or what it started, outlived the quit').toEqual([]);
    expect(ended, `app.close() had not ended after ${CLOSE_CAP_MS} ms`).toBe('closed');
  } finally {
    if (fs.existsSync(log)) fs.copyFileSync(log, test.info().outputPath('starts.jsonl'));
    // What this run's stand-in was started as and is still there: ended by its pid, never by a name.
    for (const pid of pids()) if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    if (!closed) await app.close();
    await removeHome(home);
  }
});
