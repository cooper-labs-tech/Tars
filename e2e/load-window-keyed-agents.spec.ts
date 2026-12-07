import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { startBackOffice, seedInstall } from './stand-in-back-office.mjs';

/**
 * A load window waits until no agent holding a key runs (the owner's decision of 07/12): the real app, one small git
 * project whose remote names a public repository, a stand-in gh, and the stand-in back office of
 * e2e/load-window-approval.spec.ts. The keys are Tars's settings' own, in ~/.tars-private.
 *
 * 1. Two agents are created from the window, each with its terminal open: Keyed, on a key provider whose key is set
 *    (its terminal is handed it), and Plain, on Claude Code, handed none. The owner approves the pool.
 * 2. The back office proposes a window within the approval: it is held, never answered, through five more of the feed's
 *    minutes (a second each here), and the window says why, naming Keyed and not Plain. No run starts.
 * 3. Keyed is stopped (its terminal ends) while Plain's stays open: the proposal is taken at the next check, and its
 *    window starts after the stop.
 * 4. Keyed starts again while the window runs (its terminal opens with the key): the window ends at once
 *    (`key_holder`, naming Keyed), and the back office is told `stopped`.
 * Red on #742's head (085826fc7c): the proposal is taken at once, beside Keyed, and the window shows no wait. Red at
 * 4c2087e431 (steps 1 to 3 green): the window runs on beside Keyed once it started again.
 * The artefact: values.json (each view as the window got it, the proposal's state at each step, when Keyed stopped, when
 * the window started, when Keyed started again and why the window ended), windows-1 to 3, the back office's log, the
 * app's log, and the screenshots.
 *
 * Reproduce: `E2E_PORT_OFFSET=90 npx playwright test e2e/load-window-keyed-agents.spec.ts` (after
 * `npx tsc -p electron/tsconfig.json`).
 */

type Row = Record<string, unknown>;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const KEY = 'ds-e2e-keyed-agent-5c1d7a90b3e2';

test('a load window waits until no agent holding a key runs, says which, and ends when one starts', async () => {
  test.setTimeout(3 * 60_000);
  // The stand-in gh is a script with a shebang, which execFile cannot run on Windows; no load window runs there.
  test.skip(process.platform === 'win32', 'the stand-in gh is a script with a shebang');
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-load-keys-');
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(home, 'projects', 'public-app');
  fs.mkdirSync(p, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: p, encoding: 'utf8', env: { ...process.env, HOME: home, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' } }).trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(p, 'README.md'), 'public-app\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'first');
  git('remote', 'add', 'origin', 'https://github.com/e2e-owner/e2e-public-app.git');
  const head = git('rev-parse', 'HEAD');

  const ghLog = test.info().outputPath('gh-calls.jsonl');
  const gh = path.join(home, 'bin', 'gh');
  fs.mkdirSync(path.dirname(gh), { recursive: true });
  fs.writeFileSync(gh, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');
if (args[0] === 'repo' && args[1] === 'view' && args[2] === 'e2e-owner/e2e-public-app') { process.stdout.write(JSON.stringify({ visibility: 'PUBLIC' })); process.exit(0); }
process.stderr.write('stand-in gh: not something Tars asks');
process.exit(1);
`, { mode: 0o755 });

  const bo = await startBackOffice({ log: test.info().outputPath('back-office.jsonl') });
  const share = seedInstall(home, bo);
  const EP = 'ep-0e2ec4';
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([p]));
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', deepSeekEnabled: true,
    // The disk floor at 1 GB: this spec is about keys, and a machine near its floor (15 GB by default) would end the
    // window first (`disk_floor`).
    heavySlotMinDiskGb: 1,
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: 'http://127.0.0.1:9/v1', allowTraces: true, models: ['open-coder-1'], approved: true, approvedBaseUrl: 'http://127.0.0.1:9/v1' }],
    traces: { projects: [p], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: '*', models: '*' }], ...share },
  }, null, 2));
  // The key provider's key, where Tars keeps the settings' secrets.
  fs.mkdirSync(path.join(home, '.tars-private'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, '.tars-private', 'settings-secrets.json'), JSON.stringify({ deepSeekApiKey: KEY }, null, 2), { mode: 0o600 });

  const poolDir = path.join(dir, 'load-pools', 'e2e-pool');
  fs.mkdirSync(poolDir, { recursive: true });
  const tasksFile = path.join(poolDir, 'tasks.jsonl');
  fs.writeFileSync(tasksFile, `${JSON.stringify({
    task_id: 'pub-1', project: p, repo: 'e2e-owner/e2e-public-app', base_commit: head, prompt: 'Fix the README.', setup: [],
    test_cmd: 'echo test', time_cap_min: 20, harnesses: null, weight: 1, max_runs: 1, split: 'train', train_ok: true,
  })}\n`);
  const LIMITS = { maxRatePerHour: 12, maxConcurrent: 2, maxWindowsPerDay: 3, maxWindowMin: 90 };
  const port = apiPort(31984);
  const values: Row = { platform: process.platform, command: 'E2E_PORT_OFFSET=90 npx playwright test e2e/load-window-keyed-agents.spec.ts' };
  const keep = (more: Row) => { Object.assign(values, more); recordValues(values); };
  const save = (name: string, v: unknown) => fs.writeFileSync(test.info().outputPath(name), JSON.stringify(v, null, 2));
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, {
      // A minute of the load clocks is a second here: the proposals are read, and a held one checked, every second.
      env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_GH: gh, DOROTHY_E2E_LOAD_MINUTE_MS: '1000' },
    });
    const appLog = test.info().outputPath('app.log');
    app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
    app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
    const page: Page = await app.firstWindow();
    await expect.poll(() => page.evaluate(() => !!(window as unknown as Api).electronAPI?.agent), { timeout: 60_000 }).toBe(true);
    const api = <T>(group: string, name: string, ...args: unknown[]) =>
      page.evaluate(async ({ group, name, args }) => {
        try { return await ((window as unknown as Api).electronAPI[group][name])(...args); } catch (err) { return { thrown: String(err) }; }
      }, { group, name, args }) as Promise<T>;

    // 1. The two agents, each with its terminal open, and the owner's approval.
    const create = (name: string, provider: string) => api<Row & { id?: string; ptyId?: string }>('agent', 'create', { projectPath: p, skills: [], name, provider, permissionMode: 'normal' });
    const keyed = await create('Keyed', 'deepseek');
    const plain = await create('Plain', 'claude');
    keep({ created: [keyed, plain].map(a => ({ id: a.id ?? null, name: a.name ?? null, provider: a.provider ?? null, terminal: !!a.ptyId, thrown: a.thrown ?? null })) });
    expect(keyed.ptyId, 'Keyed\'s terminal').toBeTruthy();
    expect(plain.ptyId, 'Plain\'s terminal').toBeTruthy();
    const granted = await api<Row>('load', 'grant', { path: p, enabled: true, allowedByName: false, endpointId: EP, model: 'open-coder-1', harnesses: ['codex', 'qwen-code'] });
    const pool = await api<Row>('load', 'pool', 'e2e-pool', LIMITS.maxConcurrent);
    const set = await api<Row>('load', 'approve', { projects: [p], limits: LIMITS, pool: 'e2e-pool', sha256: sha(fs.readFileSync(tasksFile)) });
    keep({ granted, poolSha: pool.sha256 ?? null, set });
    expect(set, 'the approval').toEqual({ ok: true });

    // 2. The proposal, while Keyed runs: held through five more of the feed's minutes, the window naming Keyed alone.
    const now = Date.now();
    bo.propose('w-wait', { model: 'open-coder-1', endpointId: EP, ratePerHour: 6, maxConcurrent: 1, lengthMinutes: 30, poolSha256: sha(fs.readFileSync(tasksFile)), notBefore: now - 60_000, notAfter: now + 3_600_000 });
    // The proposal read (one of the feed's minutes), then five more. The stand-in writes its log at its first request:
    // none yet is no read yet.
    const boLog = test.info().outputPath('back-office.jsonl');
    await expect.poll(() => fs.existsSync(boLog) && fs.readFileSync(boLog, 'utf8').includes('"method":"GET"'), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(5000);
    const whileKeyed = await api<{ running: Row[]; refused: Row[]; waiting?: Array<Row & { detail?: string }> }>('load', 'windows');
    save('windows-1-waiting.json', whileKeyed);
    keep({ feedReadsWhileKeyed: fs.readFileSync(boLog, 'utf8').split('\n').filter(l => l.includes('"method":"GET"')).length, stateWhileKeyed: bo.stateOf('w-wait')?.state ?? null, waiting: whileKeyed.waiting ?? null, runningWhileKeyed: whileKeyed.running });
    expect.soft(values.stateWhileKeyed, 'the proposal while Keyed runs').toBe('proposed');
    expect.soft(whileKeyed.running, 'no window beside Keyed').toEqual([]);
    expect.soft(whileKeyed.waiting, 'the window says why it waits').toEqual([expect.objectContaining({
      proposalId: 'w-wait', detail: 'Keyed holds a provider key and is running. The window starts once no agent holding a key runs.',
    })]);
    await page.screenshot({ path: test.info().outputPath('window-waiting.png') });

    // 3. Keyed stopped, its terminal ended; Plain's stays open. The next check takes the proposal.
    const stoppedAt = Date.now();
    const stopped = await api<Row>('agent', 'stop', keyed.id);
    await expect.poll(() => bo.stateOf('w-wait')?.state, { timeout: 30_000 }).toBe('taken');
    const after = await api<{ running: Row[]; waiting?: Row[] }>('load', 'windows');
    save('windows-2-taken.json', after);
    const plainNow = await api<Row>('agent', 'get', plain.id);
    keep({
      stopped, stoppedAt, takenStartedAt: bo.stateOf('w-wait')?.startedAt ?? null, waitingAfter: after.waiting ?? null,
      running: after.running.map(r => ({ runId: r.runId, proposalId: r.proposalId })), plainStatus: plainNow.status ?? null, plainTerminal: !!plainNow.ptyId,
    });
    expect.soft(values.takenStartedAt as number, 'the window started after Keyed was stopped').toBeGreaterThanOrEqual(stoppedAt);
    expect.soft(after.waiting, 'nothing waits').toEqual([]);
    expect.soft(after.running.map(r => r.proposalId), 'the window running').toEqual(['w-wait']);
    expect.soft(values.plainTerminal, 'Plain\'s terminal, open throughout').toBe(true);
    await page.screenshot({ path: test.info().outputPath('window-after.png') });

    // 4. Keyed starts again while the window runs (its terminal opens with the key): the window ends at once, its
    //    sessions stopped, and the back office is told `stopped`.
    const restartedAt = Date.now();
    const restarted = await api<Row>('agent', 'start', { id: keyed.id, prompt: '' });
    // Up to 15 s for the answer, then every value kept: a window that runs on is the failure, and its values say so.
    const until = Date.now() + 15_000;
    while (bo.stateOf('w-wait')?.state !== 'stopped' && Date.now() < until) await page.waitForTimeout(250);
    const ended = await api<{ running: Row[]; ended: Array<Row & { stop?: Row }> }>('load', 'windows');
    save('windows-3-ended.json', ended);
    const keyedNow = await api<Row>('agent', 'get', keyed.id);
    keep({
      restarted, restartedAt, keyedTerminal: !!keyedNow.ptyId, stateAfterKeyed: bo.stateOf('w-wait')?.state ?? null,
      answeredReason: bo.stateOf('w-wait')?.reason ?? null, runningAfterKeyed: ended.running.map(r => r.proposalId),
      endedStop: ended.ended.find(r => r.proposalId === 'w-wait')?.stop ?? null,
    });
    expect.soft(values.keyedTerminal, 'Keyed\'s terminal, open again').toBe(true);
    expect.soft(values.stateAfterKeyed, 'the proposal\'s window, once Keyed started').toBe('stopped');
    expect.soft(values.runningAfterKeyed, 'no window beside Keyed').toEqual([]);
    expect.soft(values.answeredReason, 'the back office told').toBe('stopped');
    expect.soft(values.endedStop, 'why the window ended').toEqual(expect.objectContaining({ reason: 'key_holder', detail: 'Keyed holds a provider key and started.' }));
    expect.soft((values.endedStop as { at?: number } | null)?.at ?? 0, 'ended after Keyed started').toBeGreaterThanOrEqual(restartedAt);
    // The key itself is nowhere the window, the back office or the log could show it.
    expect.soft(JSON.stringify([values, bo.answers(), fs.existsSync(appLog) ? fs.readFileSync(appLog, 'utf8') : '']), 'the key').not.toContain(KEY);
    await page.screenshot({ path: test.info().outputPath('window-ended.png') });
    // Whatever still runs (a window that ran on) stops before the app closes.
    await api<Row>('load', 'stop');
  } finally {
    await app?.close();
    await bo.close();
  }
});
