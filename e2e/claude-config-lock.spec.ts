import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A claude agent's trust survives a Claude Code saving ~/.claude.json at the moment Tars writes it (01/12).
 *
 * Found by #665's live spec on claude 2.1.333: once in 20 starts, under load, the agent stopped on Claude Code's trust
 * question for its own folder, and ~/.claude.json ended with no folder trusted. Claude Code saves that file under a
 * lock of its own, the folder `<file>.lock`: it takes it, reads the file, changes it and renames over it (read in the
 * 2.1.333 binary, measured in bench-b4/fix-665: with 6 real claude processes saving it, 5 of 900 Tars writes were lost,
 * each one between a claude's locked read and its rename). Tars wrote without that lock.
 *
 * The real app on a sandbox HOME. A writer that saves ~/.claude.json as Claude Code does holds its lock and has read
 * the file when the window starts agent dev; it saves its copy as soon as Tars's trust shows in the file, or after
 * 900 ms, the most a Claude Code holds it here (a save takes milliseconds; Tars waits up to a second). Agent dev's CLI
 * is a stand-in named `claude` that, as Claude Code, reads the trust under its real working directory, and logs
 * whether it would ask.
 * Asserted: the stand-in does not ask; ~/.claude.json trusts the project and keeps the other writer's save; Tars never
 * wrote while the other held the lock.
 * Red on train/2.0.7 (b5f207bcf): Tars writes at once, the other writer's save drops the trust, and the stand-in asks.
 * The artefact: values.json (the other writer's account, the stand-in's log, what ~/.claude.json holds).
 */

const STAND_IN = String.raw`
const fs = require('fs'), path = require('path');
const real = process.cwd();
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(process.env.HOME, '.claude.json'), 'utf8')); } catch {}
const asks = cfg.projects?.[real]?.hasTrustDialogAccepted !== true;
fs.appendFileSync(path.join(process.env.HOME, 'stand-in.jsonl'), JSON.stringify({ cwd: real, asks }) + '\n');
process.stdout.write(asks ? 'Do you trust the files in this folder?\n' : 'ready\n');
process.stdin.resume();
`;

/** Claude Code's save, as measured: the lock taken (a folder), the file read, the copy renamed over it, the lock given back. */
const CLAUDE_LIKE_WRITER = String.raw`
const fs = require('fs');
const [file, report, holdMs] = process.argv.slice(1);
const lock = file + '.lock';
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (;;) { try { fs.mkdirSync(lock); break; } catch { sleep(5); } }
const read = fs.readFileSync(file, 'utf8');
const config = JSON.parse(read);
fs.writeFileSync(report, JSON.stringify({ held: Date.now() }));
const t0 = Date.now();
let sawTarsWrite = false;
while (Date.now() - t0 < Number(holdMs)) {
  const now = fs.readFileSync(file, 'utf8');
  if (now !== read) { sawTarsWrite = true; break; }
  sleep(2);
}
config.claudeSaved = true;
fs.writeFileSync(file + '.tmp.claude-like', JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
fs.renameSync(file + '.tmp.claude-like', file);
fs.rmdirSync(lock);
fs.writeFileSync(report, JSON.stringify({ held: t0, heldMs: Date.now() - t0, sawTarsWrite, released: Date.now() }));
`;

type Api = { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } };

test('a claude agent starts trusted while a Claude Code saves ~/.claude.json under its lock', async () => {
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-config-lock-'));
  const project = path.join(home, 'projects', 'demo');
  const bin = path.join(home, 'bin');
  for (const d of [project, bin, path.join(home, '.tars')]) fs.mkdirSync(d, { recursive: true });
  const claude = path.join(bin, 'claude');
  fs.writeFileSync(claude, `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  const config = path.join(home, '.claude.json');
  fs.writeFileSync(config, `${JSON.stringify({ numStartups: 1, projects: {} }, null, 2)}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(home, '.tars', 'agents.json'), JSON.stringify([{
    id: 'dev', name: 'Build Agent', character: 'robot', provider: 'claude', status: 'idle', role: 'worker', projectPath: project, skills: [],
    permissionMode: 'bypass', cliPath: claude, createdAt: '2026-12-01T08:00:00.000Z', lastActivity: '2026-12-01T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(home, '.tars', 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { additionalPaths: [bin] } }));
  const log = path.join(home, 'stand-in.jsonl');
  const report = path.join(home, 'claude-like-writer.json');
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31385), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);

    // A Claude Code saving the file: it holds the lock and has read the file before the agent starts.
    const writer = spawn(process.execPath, ['-e', CLAUDE_LIKE_WRITER, config, report, '900'], { stdio: 'ignore' });
    const writerDone = new Promise<void>(resolve => writer.on('exit', () => resolve()));
    await expect.poll(() => fs.existsSync(report), { timeout: 10_000, message: 'the other writer never took the lock' }).toBe(true);

    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'dev', prompt: '' }));
    await writerDone;
    await expect.poll(() => fs.existsSync(log), { timeout: 60_000 }).toBe(true);

    const seen = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) as Array<{ cwd: string; asks: boolean }>;
    const after = JSON.parse(fs.readFileSync(config, 'utf8')) as { claudeSaved?: boolean; projects?: Record<string, { hasTrustDialogAccepted?: boolean }> };
    const trusted = Object.entries(after.projects ?? {}).filter(([, p]) => p.hasTrustDialogAccepted === true).map(([k]) => k);
    const other = JSON.parse(fs.readFileSync(report, 'utf8')) as { heldMs?: number; sawTarsWrite?: boolean };
    recordValues({ project, real: fs.realpathSync(project), otherWriter: other, seen, trusted, claudeSaved: after.claudeSaved === true, lockLeft: fs.existsSync(`${config}.lock`) });

    expect.soft(other.sawTarsWrite, 'Tars wrote while the other writer held the lock').toBe(false);
    expect.soft(seen[0]?.asks, 'the trust question shown').toBe(false);
    expect.soft(trusted, 'the project trusted in ~/.claude.json').toContain(fs.realpathSync(project));
    expect.soft(after.claudeSaved, 'the other writer\'s save kept').toBe(true);
    expect.soft(fs.existsSync(`${config}.lock`), 'a lock left behind').toBe(false);
  } finally {
    await app.close().catch(() => undefined);
    await removeHome(home);
  }
});
