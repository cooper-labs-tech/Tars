import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * BAC-664, option A, part 2 (BAC-679): a restart to install an update loses nothing, in the real app. Two agents on a
 * stand-in of Claude Code: the worker is in a turn, and in the other's field a line is typed and not sent. Then the
 * window's Restart (electronAPI.updates.quitAndInstall), with an update taken as downloaded
 * (DOROTHY_E2E_UPDATE_DOWNLOADED: the quit without the install, which only a packaged app can do), and a second
 * launch on the same home. Then a plain quit, and a third launch.
 *
 * What the Audit found (reports/hot-reload/AUDIT.md, section 3, "The drafts"): before this, a restart kept neither a
 * room composer's draft (RoomView, React state only) nor a line typed and not sent in a terminal, and a quit resumed
 * nobody.
 *
 * U1. An agent that was working is not started again on its own conversation after the restart, or is resumed with
 *     the note of an abrupt stop although Tars was quit on purpose.
 * U2. An agent that was at rest comes back working, or on another conversation.
 * U3. A line typed in an agent's terminal and not sent is gone after the restart, or comes back where Tars was not
 *     sure of it (input-draft.ts gave up on it), or is sent instead of being put back.
 * U4. A room composer's draft is gone after the restart, or comes back in another room (src/, Frontend's).
 * U5. A delegated task in progress is lost, or reported done, or run twice.
 * U6. The quit for the update leaves a terminal process behind, or the second launch is refused by the first's
 *     lock or port 31415.
 * U7. A restart that is not for an update (the user's own quit) changes behaviour because of this work.
 */

type Agent = { id: string; status: string; cliRunning?: boolean; currentSessionId?: string };
type Api = { electronAPI: {
  agent: { start(p: { id: string; prompt: string }): Promise<unknown>; list(): Promise<Agent[]>; sendInput(p: { id: string; input: string }): Promise<unknown> };
  updates: { quitAndInstall(): Promise<{ started: boolean; error?: string }> };
} };

const HOOKS = path.resolve('hooks');

// Claude Code as far as this needs it: Tars's own hooks, a transcript where Claude Code writes it, a launch prompt
// after `--`, a turn per line submitted with a carriage return, and every byte typed into it recorded raw.
const STAND_IN = String.raw`
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawnSync } = require('child_process');
const id = process.env.CLAUDE_AGENT_ID;
const args = process.argv.slice(2);
const resumed = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
const sid = resumed || crypto.randomUUID();
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const transcript = path.join(dir, sid + '.jsonl');
fs.appendFileSync(transcript, '');
const record = (file, o) => fs.appendFileSync(path.join(process.env.HOME, file), JSON.stringify({ at: new Date().toISOString(), id, ...o }) + '\n');
const dashes = args.indexOf('--');
const launchPrompt = dashes === -1 ? '' : args.slice(dashes + 1).join(' ');
record('launches.jsonl', { pid: process.pid, argv: args, prompt: launchPrompt, resume: !!resumed, sid });
const hookCommand = (name) => (process.platform === 'win32'
  ? [process.execPath, [path.join(HOOKS, 'tars-hook.mjs'), name.replace(/\.sh$/, '')]]
  : ['/bin/bash', [path.join(HOOKS, name)]]);
const hook = (name, payload) => spawnSync(...hookCommand(name), {
  input: JSON.stringify({ session_id: sid, cwd: process.cwd(), transcript_path: transcript, ...payload }), env: process.env, timeout: 20000,
});
const line = (o) => fs.appendFileSync(transcript, JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function turn(prompt) {
  record('prompts.jsonl', { prompt });
  hook('user-prompt-submit.sh', { hook_event_name: 'UserPromptSubmit', prompt });
  line({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: prompt } });
  if (prompt.includes('WORK>>')) return new Promise(() => undefined);
  line({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } });
  await sleep(300);
  hook('on-stop.sh', { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done' });
}
hook('session-start.sh', { hook_event_name: 'SessionStart', source: resumed ? 'resume' : 'startup' });
process.stdout.write('stand-in ready\n');
process.stdin.setRawMode(true);
let buffer = '';
let queue = Promise.resolve();
if (launchPrompt.trim()) queue = queue.then(() => turn(launchPrompt));
process.stdin.on('data', (data) => {
  record('keys.jsonl', { data: data.toString() });
  buffer += data.toString();
  let end;
  while ((end = buffer.indexOf('\r')) !== -1) {
    const typed = buffer.slice(0, end).replace(/\x1b\[20[01]~/g, '');
    buffer = buffer.slice(end + 1);
    if (typed.trim()) queue = queue.then(() => turn(typed));
  }
});
process.stdin.resume();
`;

const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const api = (page: import('@playwright/test').Page) => ({
  list: () => page.evaluate(() => (window as unknown as Api).electronAPI.agent.list()),
  start: (id: string) => page.evaluate((i) => (window as unknown as Api).electronAPI.agent.start({ id: i, prompt: '' }), id),
  type: (id: string, input: string) => page.evaluate(([i, t]) => (window as unknown as Api).electronAPI.agent.sendInput({ id: i, input: t }), [id, input]),
  restartToInstall: () => page.evaluate(() => (window as unknown as Api).electronAPI.updates.quitAndInstall()),
});

test.describe('a restart to install an update keeps every agent and every draft (BAC-679)', () => {
  test('U1, U2, U3, U6, U7: the working agent resumes on its conversation, the other comes back at rest with its draft in its field, unsent', async () => {
    test.setTimeout(300_000);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-update-restart-'));
    const project = path.join(home, 'projects', 'demo');
    const dir = path.join(home, '.tars');
    const privateDir = path.join(home, '.tars-private');
    const bin = path.join(home, 'bin');
    for (const d of [project, dir, bin]) fs.mkdirSync(d, { recursive: true });
    const cli = writeNodeCli(path.join(bin, process.platform === 'win32' ? 'claude.cjs' : 'claude'), `const HOOKS = ${JSON.stringify(HOOKS)};\n${STAND_IN}`);
    const agent = (id: string, name: string) => ({
      id, name, character: 'robot', provider: 'claude', status: 'idle', role: 'worker', permissionMode: 'normal',
      projectPath: project, skills: [], cliPath: cli, createdAt: '2026-12-11T08:00:00.000Z', lastActivity: '2026-12-11T08:00:00.000Z',
    });
    fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('worker', 'Build Worker'), agent('writer', 'Writer')], null, 2));
    fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
    fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
    fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
    const launchesFile = path.join(home, 'launches.jsonl');
    const promptsFile = path.join(home, 'prompts.jsonl');
    const keysFile = path.join(home, 'keys.jsonl');
    const runState = () => JSON.parse(fs.readFileSync(path.join(privateDir, 'run-state.json'), 'utf8'));

    const launch = () => launchSandboxed(electron, home, {
      env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31371), DOROTHY_E2E: '1', DOROTHY_E2E_UPDATE_DOWNLOADED: '9.9.9' },
    });
    const pageOf = async (app: Awaited<ReturnType<typeof launch>>) => {
      const page = await app.firstWindow();
      await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
      return page;
    };

    // ── Before the restart: the worker in a turn, a line typed and not sent in the writer's field ──
    const first = await launch();
    const page = await pageOf(first);
    const one = api(page);
    await one.start('worker');
    await one.start('writer');
    await expect.poll(async () => (await one.list()).filter((a) => a.cliRunning && a.currentSessionId).length, { timeout: 90_000 }).toBe(2);
    await one.type('worker', 'WORK>> build the release\r');
    await expect.poll(async () => (await one.list()).find((a) => a.id === 'worker')?.status, { timeout: 30_000 }).toBe('running');
    await one.type('writer', 'fix the login test');
    await new Promise((r) => setTimeout(r, 1_000));
    const before = { launches: lines(launchesFile) };

    // ── The window's Restart, an update downloaded ──
    const closed = first.waitForEvent('close');
    const answer = await one.restartToInstall().catch((err: Error) => ({ started: true, error: `window gone: ${err.message.split('\n')[0]}` }));
    await closed;
    const afterQuit = runState();
    // U6: every CLI it started ended with it.
    const alive = before.launches.map((l) => l.pid as number).filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });

    // ── The second launch ──
    const second = await launch();
    let values: Record<string, unknown> = {};
    try {
      const page2 = await pageOf(second);
      const two = api(page2);
      const launchesAfter = () => lines(launchesFile).slice(before.launches.length);
      await expect.poll(() => launchesAfter().map((l) => l.id).join(','), { timeout: 90_000 }).toBe('worker');
      // U2: the writer, at rest, is started by hand, and comes back on its own conversation, its draft in the field.
      await new Promise((r) => setTimeout(r, 3_000));
      const restingAfterLaunch = launchesAfter().filter((l) => l.id === 'writer').length;
      await two.start('writer');
      await expect.poll(() => lines(keysFile).some((k) => k.id === 'writer' && k.data.includes('\x1b[200~fix the login test\x1b[201~')), { timeout: 30_000 }).toBe(true);
      await new Promise((r) => setTimeout(r, 2_000));
      values = {
        answer, afterQuit, alive, before,
        after: launchesAfter(),
        restingAfterLaunch,
        prompts: lines(promptsFile),
        writerKeys: lines(keysFile).filter((k) => k.id === 'writer').map((k) => k.data),
        statuses: (await two.list()).map((a) => [a.id, a.status, a.cliRunning]),
      };
    } finally {
      await second.close();
    }
    const afterPlainQuit = runState();

    // ── U7: a third launch after the user's own quit resumes nobody ──
    const third = await launch();
    let thirdLaunches: unknown[] = [];
    try {
      await pageOf(third);
      await new Promise((r) => setTimeout(r, 8_000));
      thirdLaunches = lines(launchesFile).slice(before.launches.length + (values.after as unknown[]).length + 1);
    } finally {
      await third.close();
    }
    recordValues({ ...values, afterPlainQuit, thirdLaunches });

    expect(afterQuit).toMatchObject({ cleanExit: true, endedForUpdate: { to: '9.9.9' } });
    expect(afterQuit.drafts).toEqual([{ agentId: 'writer', text: 'fix the login test' }]);
    expect(alive, 'U6').toEqual([]);
    const after = values.after as Array<{ id: string; resume: boolean; prompt: string; sid: string }>;
    const worker = after.find((l) => l.id === 'worker')!;
    const workerBefore = before.launches.find((l) => l.id === 'worker');
    expect(worker.resume, 'U1').toBe(true);
    expect(worker.sid, 'U1: its own conversation').toBe(workerBefore.sid);
    expect(worker.prompt, 'U1').toMatch(/^\[Tars\] Tars was quit at \d\d:\d\d UTC.* to install version 9\.9\.9 and has started again, resuming your conversation\./);
    expect(worker.prompt).not.toMatch(/abruptly|WORK>>|build the release/);
    expect(values.restingAfterLaunch, 'U2: nobody at rest started by the launch').toBe(0);
    const writer = after.find((l) => l.id === 'writer')!;
    expect(writer.resume && writer.sid === before.launches.find((l) => l.id === 'writer').sid, 'U2: its own conversation').toBe(true);
    expect(writer.prompt, 'U2: at rest, no note').toBe('');
    expect((values.prompts as Array<{ id: string; prompt: string }>).filter((p) => p.prompt.includes('fix the login test')), 'U3: never sent').toEqual([]);
    expect((values.writerKeys as string[]).join(''), 'U3: put back once').toContain('\x1b[200~fix the login test\x1b[201~');
    expect((values.writerKeys as string[]).filter((k) => k.includes('\x1b[200~fix the login test')).length, 'U3: once').toBe(1);
    expect(afterPlainQuit.cleanExit).toBe(true);
    expect(afterPlainQuit.endedForUpdate, 'U7').toBeUndefined();
    expect(thirdLaunches, 'U7: nobody resumed after the user\'s own quit').toEqual([]);
  });

  test.fixme("U4. a room composer's draft is back in its own room (src/, Frontend's)", async () => {});
  test.fixme('U5. a delegated task in progress is neither lost, nor reported done, nor run twice', async () => {});
});
