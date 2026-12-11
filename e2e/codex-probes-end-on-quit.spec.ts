import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * What a codex agent's launch asks codex ends with the quit (BAC-670), in the real app.
 *
 * At each launch of a codex agent Tars asks codex whether its home is signed in (`codex login status`) and which
 * flags it has (`codex --help`). Those ran through execFile with a 10 s timeout the quit knew nothing of: on the
 * Linux VM (11/12), two `codex login status` outlived the quit, init's children, and held the two extra pipes
 * Playwright hands Electron, so update-agent.spec.ts and create-agent-provider.spec.ts waited on app.close() until
 * their own timeouts. Linux closes no inherited descriptor when it starts a child; macOS and Windows do, and there
 * the same orphans ran on, holding nothing of Tars's.
 *
 * The stand-in codex answers neither question: it writes down its arguments and its pid, and waits. Its terminal
 * session waits too. The agent is in auto, the one mode whose line depends on the flags: its launch waits on a first
 * `--help` (ended at its 10 s), then the line asks again for the next launch, and that second one runs on with the
 * session. The run starts the agent, waits until a `login status` and a `--help` are both running beside the session,
 * quits, and asserts:
 * - app.close() ends in under 30 s (on Linux, before the fix, it never ended: the cap below says so);
 * - every process the stand-in was started as, the questions and the agent's own codex, is gone 5 s after the quit.
 * The artefact: values.json (every start of the stand-in, the close's time, which pids were left), probes.jsonl.
 */

const CLOSE_CAP_MS = 30_000;

/** A codex that writes each start down and answers nothing. Behind npm's .cmd shim on Windows. */
function writeStandIn(home: string, log: string): string {
  const script = path.join(home, 'bin', 'codex.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, [
    "const fs = require('fs');",
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), tty: !!process.stdin.isTTY }) + '\\n');`,
    "if (process.stdin.isTTY) process.stdout.write('codex ready\\r\\n');",
    'setInterval(() => {}, 1 << 30);',
    '',
  ].join('\n'));
  if (process.platform === 'win32') {
    const shim = path.join(home, 'bin', 'codex.cmd');
    fs.writeFileSync(shim, [
      '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
      `SET "_prog=${process.execPath}"`, '',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\codex.js" %*', '',
    ].join('\r\n'));
    return shim;
  }
  const bin = path.join(home, 'bin', 'codex');
  fs.writeFileSync(bin, `#!${process.execPath}\n${fs.readFileSync(script, 'utf8')}`, { mode: 0o755 });
  return bin;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('what a codex agent\'s launch asks codex ends with the quit', async () => {
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-codex-probes-'));
  const dir = path.join(home, '.tars');
  const project = path.join(home, 'projects', 'demo');
  for (const d of [dir, project, path.join(home, '.codex')]) fs.mkdirSync(d, { recursive: true });
  const log = path.join(home, 'probes.jsonl');
  const codex = writeStandIn(home, log);
  const agent = {
    id: 'c0de0001-0000-4000-8000-000000000001', name: 'Quitter', character: 'robot', provider: 'codex', status: 'idle', role: 'worker',
    permissionMode: 'auto', projectPath: project, skills: [], createdAt: '2026-12-11T08:00:00.000Z', lastActivity: '2026-12-11T08:00:00.000Z',
  };
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, cliPaths: { codex } }));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  const starts = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { pid: number; argv: string[]; tty: boolean }) : []);
  const values: Record<string, unknown> = { home, platform: process.platform };
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31663), DOROTHY_E2E: '1' },
  });
  let closed = false;
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI);
    await page.evaluate((id) => (window as unknown as { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } })
      .electronAPI.agent.start({ id, prompt: '' }), agent.id);

    // Both questions running at once, and the agent's own codex started: none of them answers.
    await expect.poll(() => {
      const s = starts().filter((x) => alive(x.pid));
      return { login: s.some((x) => x.argv.join(' ') === 'login status'), help: s.some((x) => x.argv[0] === '--help'), session: s.some((x) => x.tty) };
    }, { timeout: 45_000 }).toEqual({ login: true, help: true, session: true });
    keep({ beforeQuit: starts().map((s) => ({ ...s, alive: alive(s.pid) })) });

    const began = Date.now();
    const close = app.close().then(() => 'closed' as const);
    closed = true;
    const ended = await Promise.race([close, new Promise<'cap'>((resolve) => setTimeout(() => resolve('cap'), CLOSE_CAP_MS))]);
    const closeMs = Date.now() - began;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const left = starts().filter((s) => alive(s.pid));
    keep({ ended, closeMs, left, afterQuit: starts().map((s) => ({ ...s, alive: alive(s.pid) })) });
    expect(left, 'what the launch asked codex outlived the quit').toEqual([]);
    expect(ended, `app.close() had not ended after ${CLOSE_CAP_MS} ms`).toBe('closed');
  } finally {
    if (fs.existsSync(log)) fs.copyFileSync(log, test.info().outputPath('probes.jsonl'));
    // What this run's stand-in was started as and is still there: ended by its pid, never by a name.
    for (const s of starts()) if (alive(s.pid)) { try { process.kill(s.pid, 'SIGKILL'); } catch { /* gone */ } }
    if (!closed) await app.close();
    await removeHome(home);
  }
});
