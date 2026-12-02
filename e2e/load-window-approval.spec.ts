import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { startBackOffice, seedInstall } from './stand-in-back-office.mjs';

/**
 * The owner's standing approval of load windows, and the windows the back office proposes (trace feature C3; part 4,
 * the owner's decision of 01/12): the real app, two small git projects whose remotes name a public and a private
 * repository on GitHub, a stand-in gh that answers their visibility, and a stand-in back office on loopback that
 * proposes as the outside project would (e2e/stand-in-back-office.mjs). Every call of the owner's goes through the
 * window's own channel (window.electronAPI.load); the proposals reach Tars only as it reads them.
 *
 * 1. The owner turns load windows on for both projects (load:grant): the public one is allowed; the private one's
 *    switch does not hold and its settings are kept. The Projects view says so for each.
 * 2. A pool is written; the owner reads it (load:pool): the private project refused whole, a line whose base_commit is
 *    not in its project and a line breaking a rule refused with their line numbers, the load agents planned.
 * 3. Nothing but the window approves or grants: an agent's own token finds no route for either, and a run record
 *    written into ~/.tars/load-runs by hand is no window.
 * 4. The standing approval: refused with the private project, refused with the hash of a pool changed since it was
 *    read, set with the public project, the bytes read and the limits.
 * 5. The back office proposes: one past the approval's rate is refused, its code posted back; one within it starts a
 *    window (the window is told, `taken` posted back), from the bytes approved, its seed from its id; the live pool
 *    edited afterwards changes nothing of the run, and makes the next proposal refused `pool_changed`. Before the one
 *    taken (the sandbox plan's I-6): an extraHeader written into the project's git config refuses the next proposal
 *    `project_not_ready`, the key named in the window and the Projects view, its value nowhere (the app's log
 *    included). Red on 955402d6aa (slice 2's head): that proposal is taken.
 * 6. The Stop ends the window (its run's reason `switch`), `stopped` with the code `stopped` posted back, with the
 *    window's report (API.md § 9.6, #724): the run record's counts, as the stand-in stored them after checking every key.
 *    Red on 32705f1c79: the stand-in's feed now carries `report` on every proposal, which Tars refused as unknown, and
 *    no stop carried a report.
 * 7. The withdrawal: the approval is withdrawn, and the feed is no longer read (API.md § 9.5, #715): a proposal made
 *    after it stays `proposed`, and no feed request follows. (Until 36a914db5a, the next proposal was read and refused
 *    `withdrawn`.)
 * Red on the base (#697 at 2b1d60d1e): there is no standing approval and no proposal is read. Step 5 red on
 * 57d5d7ea22 (#715's contract, the Audit's L1): the taken answer says no `startedAt`, the stand-in answers 422 (as
 * #715 does), and the proposal stays `proposed`.
 * The artefact: values.json, each view as the window got it, the run record, the back office's log (every request
 * Tars made), the stand-in gh's log, the app's log.
 */

type Row = Record<string, unknown>;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
const AGENT = 'dddd4444-0000-4000-8000-0000000000c3';
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

test('the owner approves load windows once, with limits, and Tars takes the back office\'s proposals within them alone', async () => {
  test.setTimeout(3 * 60_000);
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-load-c3-');
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const repo = (name: string, remote: string): { path: string; head: string } => {
    const p = path.join(home, 'projects', name);
    fs.mkdirSync(p, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: p, encoding: 'utf8', env: { ...process.env, HOME: home, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' } }).trim();
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(p, 'README.md'), `${name}\n`);
    git('add', 'README.md');
    git('commit', '-q', '-m', 'first');
    git('remote', 'add', 'origin', remote);
    return { path: p, head: git('rev-parse', 'HEAD') };
  };
  const pub = repo('public-app', 'https://github.com/e2e-owner/e2e-public-app.git');
  const priv = repo('private-app', 'git@github.com:e2e-owner/e2e-private-app.git');

  // The stand-in gh: the two repositories' visibility, every call logged. A script with a shebang, which execFile
  // cannot run on Windows: there gh is the one on the PATH, and this spec is macOS's and Linux's.
  test.skip(process.platform === 'win32', 'the stand-in gh is a script with a shebang');
  const ghLog = test.info().outputPath('gh-calls.jsonl');
  const gh = path.join(home, 'bin', 'gh');
  fs.mkdirSync(path.dirname(gh), { recursive: true });
  fs.writeFileSync(gh, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');
const vis = { 'e2e-owner/e2e-public-app': 'PUBLIC', 'e2e-owner/e2e-private-app': 'PRIVATE' }[args[2]];
if (args[0] === 'repo' && args[1] === 'view' && vis) { process.stdout.write(JSON.stringify({ visibility: vis })); process.exit(0); }
process.stderr.write('stand-in gh: not something Tars asks');
process.exit(1);
`, { mode: 0o755 });

  // The back office, and the install a consented share to it left.
  const bo = await startBackOffice({ log: test.info().outputPath('back-office.jsonl') });
  const share = seedInstall(home, bo);
  const EP = 'ep-0e2ec3';
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([pub.path, priv.path]));
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: AGENT, name: 'Worker', character: 'robot', status: 'idle', permissionMode: 'bypass', projectPath: pub.path, skills: [], provider: 'claude',
    createdAt: '2026-11-27T08:00:00.000Z', lastActivity: '2026-11-27T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9',
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: 'http://127.0.0.1:9/v1', allowTraces: true, models: ['open-coder-1'], approved: true, approvedBaseUrl: 'http://127.0.0.1:9/v1' }],
    traces: { projects: [pub.path, priv.path], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: '*', models: '*' }], ...share },
  }, null, 2));

  const task = (over: Row) => JSON.stringify({
    task_id: 't', project: pub.path, repo: 'e2e-owner/e2e-public-app', base_commit: pub.head, prompt: 'Fix the README.', setup: ['echo setup'],
    test_cmd: 'echo test', time_cap_min: 20, harnesses: null, weight: 1, max_runs: 2, split: 'train', train_ok: true, ...over,
  });
  const poolDir = path.join(dir, 'load-pools', 'e2e-pool');
  const tasksFile = path.join(poolDir, 'tasks.jsonl');
  const LIMITS = { maxRatePerHour: 12, maxConcurrent: 4, maxWindowsPerDay: 3, maxWindowMin: 90 };
  const port = apiPort(31976);
  const dist = path.resolve('electron', 'dist');
  const values: Row = {};
  const keep = (more: Row) => { Object.assign(values, more); recordValues(values); };
  const save = (name: string, v: unknown) => fs.writeFileSync(test.info().outputPath(name), JSON.stringify(v, null, 2));
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, {
      // A minute of the load clocks is a second here: the proposals are read every second.
      env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_GH: gh, DOROTHY_E2E_LOAD_MINUTE_MS: '1000' },
    });
    const appLog = test.info().outputPath('app.log');
    app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
    app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
    const page: Page = await app.firstWindow();
    const evaluate = <T>(fn: string, arg: Row = {}) => app!.evaluate(({}, { fn, arg, dist }) => {
      const req = process.mainModule!.require;
      return new Function('req', 'dist', 'arg', fn)(req, dist, arg);
    }, { fn, arg, dist }) as Promise<T>;
    // An answer, or what was thrown (on a build without the channel), so each assertion below is witnessed either way.
    const load = <T>(name: string, ...args: unknown[]) =>
      page.evaluate(async ({ name, args }) => {
        try { return await ((window as unknown as Api).electronAPI.load[name])(...args); } catch (err) { return { thrown: String(err) }; }
      }, { name, args }) as Promise<T>;

    // 1. The owner's grants, from the window: the private project's switch does not hold, its settings are kept.
    const granted = await Promise.all([pub.path, priv.path].map(p => load<Row & { project?: Row }>('grant', { path: p, enabled: true, allowedByName: false, endpointId: EP, model: 'open-coder-1', harnesses: ['codex', 'qwen-code'] })));
    keep({ granted });
    expect.soft(granted.map(g => g.ok), 'the grants').toEqual([true, true]);
    expect.soft(granted.map(g => g.project?.state), 'their states').toEqual(['allowed', 'private']);
    const view = await load<{ projects?: Array<Row & { grant?: Row }>; endpoints?: Row[] }>('projects');
    save('projects-view.json', view);
    const inView = (p: string) => view.projects?.find(x => x.path === p);
    keep({ view: view.projects?.map(x => ({ path: x.path, state: x.state, visibility: x.visibility, allowed: x.allowed })) ?? null });
    expect.soft(inView(pub.path), 'the public project in the Projects view').toMatchObject({ repo: 'e2e-owner/e2e-public-app', visibility: 'public', allowed: true, state: 'allowed' });
    expect.soft(inView(priv.path), 'the private project in the Projects view').toMatchObject({ visibility: 'private', allowed: false, state: 'private', grant: { enabled: false, harnesses: ['codex', 'qwen-code'] } });

    // 2. A pool, as the owner reads it.
    fs.mkdirSync(poolDir, { recursive: true });
    fs.writeFileSync(tasksFile, [
      task({ task_id: 'pub-1' }), task({ task_id: 'pub-2', split: 'eval', train_ok: false }),
      task({ task_id: 'pub-missing', base_commit: 'e'.repeat(40) }), task({ task_id: 'pub-short', time_cap_min: 5 }),
      task({ task_id: 'priv-1', project: priv.path, repo: 'e2e-owner/e2e-private-app', base_commit: priv.head }),
    ].join('\n') + '\n');
    const p1 = await load<Row & { projects: Row[]; refused: Row[]; agents: Row[] }>('pool', 'e2e-pool');
    save('pool-1.json', p1);
    keep({ pool: { pool: p1.pool, sha256: p1.sha256, runnable: p1.runnable, projects: p1.projects, refused: p1.refused, agents: p1.agents } });
    expect.soft(p1.sha256, 'its hash').toBe(sha(fs.readFileSync(tasksFile)));
    expect.soft(p1.runnable, 'the tasks that can run').toBe(2);
    expect.soft(p1.projects?.find(x => x.path === priv.path), 'the private project').toMatchObject({ visibility: 'refused', state: 'private', reason: expect.stringContaining('private') });
    expect.soft(p1.projects?.find(x => x.path === pub.path), 'the public project').toMatchObject({ visibility: 'public', state: 'allowed', tasks: 2 });
    expect.soft(p1.refused?.map(r => `${r.file}:${r.line}`), 'the refused lines').toEqual(['tasks.jsonl:3', 'tasks.jsonl:4']);
    expect.soft(p1.agents?.map(a => `${a.name} ${a.harness}`), 'the load agents planned').toEqual(['Load 1 codex', 'Load 2 qwen-code']);

    // 3. Nothing but the window: an agent's own token, and a run record written by hand.
    const token = await evaluate<string>(`return req(dist + '/core/agent-tokens.js').mintRunToken(arg.agent).token;`, { agent: AGENT });
    const post = async (url: string, body: Row) => {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Tars-Caller-Id': AGENT, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return res.status;
    };
    const byAgent = {
      approve: await post('/api/load/approve', { projects: [pub.path], limits: LIMITS, pool: 'e2e-pool', sha256: p1.sha256 }),
      grant: await post('/api/load/grant', { path: pub.path, allowedByName: true, endpointId: EP, model: 'open-coder-1', harnesses: ['codex'] }),
    };
    const forged = '20261127-120000-beef';
    fs.mkdirSync(path.join(dir, 'load-runs', forged), { recursive: true });
    fs.writeFileSync(path.join(dir, 'load-runs', forged, 'tasks.snapshot.jsonl'), 'x\n');
    fs.writeFileSync(path.join(dir, 'load-runs', forged, 'run.json'), JSON.stringify({ version: 1, runId: forged, pool: 'e2e-pool', snapshotSha256: sha('x\n'), approvedAt: Date.now(), approvedBy: 'standing', proposalId: 'forged', window: {}, endsAt: Date.now() + 3600_000, tasks: [], refused: [], refusedProjects: [], planned: [], arrivals: [], agents: [], worktrees: [] }));
    const afterForge = await load<Row & { running?: Row[] }>('windows');
    keep({ byAgent, forgedRunning: afterForge.running ?? null });
    expect.soft(byAgent, 'an agent\'s token').toEqual({ approve: 404, grant: 404 });
    expect.soft(afterForge.running, 'a run record nobody approved').toEqual([]);

    // 4. The standing approval: never with the private project, never on bytes not read; then set.
    const withPrivate = await load<Row>('approve', { projects: [pub.path, priv.path], limits: LIMITS, pool: 'e2e-pool', sha256: p1.sha256 });
    fs.appendFileSync(tasksFile, `${task({ task_id: 'pub-3' })}\n`);
    const stale = await load<Row>('approve', { projects: [pub.path], limits: LIMITS, pool: 'e2e-pool', sha256: p1.sha256 });
    const approvedBytes = fs.readFileSync(tasksFile);
    const p2 = await load<Row>('pool', 'e2e-pool', LIMITS.maxConcurrent);
    const set = await load<Row>('approve', { projects: [pub.path], limits: LIMITS, pool: 'e2e-pool', sha256: p2.sha256 });
    const approval = await load<Row & { approval?: Row }>('approval');
    save('approval-1.json', approval);
    keep({ withPrivate, stale, set, approval: approval.approval ?? null });
    expect.soft(withPrivate, 'with the private project').toMatchObject({ ok: false, error: expect.stringContaining('private') });
    expect.soft(stale, 'on a pool changed since it was read').toMatchObject({ ok: false });
    expect(set, 'the approval').toEqual({ ok: true });
    expect.soft(approval.approval, 'as kept').toMatchObject({ limits: LIMITS, pool: { name: 'e2e-pool', sha256: sha(approvedBytes) }, poolChanged: false });

    // 5. The back office proposes. Past the approval's rate: refused, the code posted back. Within it: a window.
    await page.evaluate(() => {
      const w = window as unknown as Api & { started: unknown[] };
      w.started = [];
      (w.electronAPI.load.onWindowStarted as unknown as (cb: (s: unknown) => void) => void)((s) => { w.started.push(s); });
    });
    const now = Date.now();
    const fields = { model: 'open-coder-1', endpointId: EP, maxConcurrent: 2, lengthMinutes: 60, poolSha256: sha(approvedBytes), notBefore: now - 60_000, notAfter: now + 3_600_000 };
    bo.propose('w-over', { ...fields, ratePerHour: 13 });
    await expect.poll(() => bo.stateOf('w-over')?.state, { timeout: 30_000 }).toBe('refused');
    // (The sandbox plan's I-6.) An extraHeader written into the public project's git config since the approval, which a
    // load session could read: the next proposal is refused, the key named and never its value. Gone, the next is taken.
    const gitPub = (...args: string[]) => execFileSync('git', args, { cwd: pub.path, encoding: 'utf8', env: { ...process.env, HOME: home } });
    gitPub('config', 'http.https://github.com/.extraHeader', 'Authorization: Bearer e2e-fake-header-7f3a');
    bo.propose('w-creds', { ...fields, ratePerHour: 12 });
    await expect.poll(() => bo.stateOf('w-creds')?.state, { timeout: 30_000 }).toBe('refused');
    const credsView = await load<{ projects?: Row[] }>('projects');
    const credsWindows = await load<{ refused?: Row[] }>('windows');
    gitPub('config', '--unset', 'http.https://github.com/.extraHeader');
    keep({
      credsAnswer: bo.stateOf('w-creds') ?? null, credsRefused: credsWindows.refused?.find(r => r.proposalId === 'w-creds') ?? null,
      credsProject: credsView.projects?.find(x => x.path === pub.path) ?? null,
    });
    expect.soft(values.credsAnswer, 'a credential in the project\'s git config, posted back').toMatchObject({ state: 'refused', reason: 'project_not_ready' });
    expect.soft(values.credsRefused, 'the refusal as the window shows it, the key named').toMatchObject({ code: 'project_not_ready', detail: expect.stringContaining('http.*.extraheader') });
    expect.soft(values.credsProject, 'the project in the Projects view').toMatchObject({ allowed: false, state: 'git_credentials', reason: expect.stringContaining('http.*.extraheader') });
    expect.soft(JSON.stringify([values.credsRefused, values.credsProject, bo.answers(), fs.existsSync(appLog) ? fs.readFileSync(appLog, 'utf8') : '']), 'its value, nowhere').not.toContain('e2e-fake-header');
    bo.propose('w-ok', { ...fields, ratePerHour: 12 });
    await expect.poll(() => bo.stateOf('w-ok')?.state, { timeout: 30_000 }).toBe('taken');
    const windows = await load<{ running: Row[]; refused: Row[] }>('windows');
    save('windows-1-running.json', windows);
    const runId = String(windows.running[0]?.runId);
    const started = await page.evaluate(() => (window as unknown as { started: unknown[] }).started);
    fs.writeFileSync(tasksFile, 'edited after the approval\n');
    const record = JSON.parse(fs.readFileSync(path.join(dir, 'load-runs', runId, 'run.json'), 'utf8')) as Row & { planned: Row[]; tasks: Row[]; window: Row };
    fs.copyFileSync(path.join(dir, 'load-runs', runId, 'run.json'), test.info().outputPath('run.json'));
    const snapshot = fs.readFileSync(path.join(dir, 'load-runs', runId, 'tasks.snapshot.jsonl'));
    const seed = await evaluate<number>(`return req(dist + '/services/load-proposals.js').seedOf('w-ok');`);
    const plan = await evaluate<Row[]>(`const p = req(dist + '/services/load-pool.js'); const all = p.parseTasksJsonl(arg.text).tasks.filter(t => arg.ids.includes(t.task_id)); return p.planArrivals(arg.window, all);`,
      { text: snapshot.toString(), ids: record.tasks.map(t => t.taskId), window: record.window });
    const approvals = JSON.parse(fs.readFileSync(path.join(home, '.tars-private', 'load-approved.json'), 'utf8')) as Row[];
    bo.propose('w-changed', { ...fields, ratePerHour: 6 });
    await expect.poll(() => bo.stateOf('w-changed')?.state, { timeout: 30_000 }).toBe('refused');
    const poolChanged = ((await load<Row & { approval?: Row }>('approval')).approval ?? {}).poolChanged;
    keep({
      answers: bo.answers(), runId, started, recordSha: record.snapshotSha256, window: record.window, planned: record.planned.length,
      approvals: approvals.map(a => ({ runId: a.runId, approvedBy: a.approvedBy, proposalId: a.proposalId, approvedAt: a.approvedAt })), poolChanged,
      // #715: the taken answer says when the window started, the window's own start.
      takenStartedAt: bo.stateOf('w-ok')?.startedAt ?? null,
    });
    expect.soft(values.takenStartedAt, 'the window\'s start, as the taken answer said it').toBe(approvals.find(a => a.proposalId === 'w-ok')?.approvedAt);
    expect.soft(bo.stateOf('w-over'), 'past the rate').toMatchObject({ state: 'refused', reason: 'rate_over' });
    expect.soft(windows.refused?.find(r => r.proposalId === 'w-over'), 'the refusal as the window shows it').toMatchObject({ code: 'rate_over' });
    expect.soft(started, 'the window told it started').toEqual([expect.objectContaining({ runId, proposalId: 'w-ok', tasks: 3, projects: ['public-app'] })]);
    expect.soft(windows.running[0]?.snapshotSha256, 'its snapshot').toBe(sha(approvedBytes));
    expect.soft(snapshot.equals(approvedBytes), 'the snapshot is the bytes approved').toBe(true);
    expect.soft(record, 'the run as the standing approval took it').toMatchObject({ approvedBy: 'standing', proposalId: 'w-ok', window: { seed, rate_per_hour: 12, window_min: 60, max_concurrent: 2 } });
    expect.soft(record.tasks.map(t => t.taskId), 'its tasks').toEqual(['pub-1', 'pub-2', 'pub-3']);
    expect.soft(record.planned.map(a => [a.n, a.taskId, a.offsetMs]), 'the plan, its seed\'s').toEqual(plan.map(a => [a.n, a.taskId, a.offsetMs]));
    expect.soft(approvals.map(a => [a.runId, a.approvedBy, a.proposalId]), 'the approval, in the private folder').toEqual([[runId, 'standing', 'w-ok']]);
    expect.soft(bo.stateOf('w-changed'), 'the pool changed since the approval').toMatchObject({ state: 'refused', reason: 'pool_changed' });
    expect.soft(poolChanged, 'the approval says so').toBe(true);

    // 6. The Stop.
    const stopped = await load<Row>('stop');
    await expect.poll(() => bo.stateOf('w-ok')?.state, { timeout: 30_000 }).toBe('stopped');
    const after = await load<{ running: Row[]; ended: Array<Row & { stop?: Row }> }>('windows');
    save('windows-2-stopped.json', after);
    keep({ stopped, endedStop: after.ended[0]?.stop ?? null, okAfterStop: bo.stateOf('w-ok') });
    expect.soft(stopped, 'the Stop').toEqual({ ok: true });
    expect.soft(after.running, 'nothing runs').toEqual([]);
    expect.soft(after.ended[0]?.stop, 'its reason').toMatchObject({ reason: 'switch' });
    expect.soft(bo.stateOf('w-ok'), 'posted back').toMatchObject({ state: 'stopped', reason: 'stopped' });
    // The stop carries the window's report (API.md § 9.6, #724): the run record's counts once nothing of it runs, as
    // the stand-in, which checks every key, stored them; offered, the arrivals planned before the stop.
    const finalRecord = JSON.parse(fs.readFileSync(path.join(dir, 'load-runs', runId, 'run.json'), 'utf8')) as Row & { planned: Array<Row & { plannedAt: number }>; stop: { at: number } };
    const wantReport = await evaluate<Row>(`return req(dist + '/services/load-run-record.js').loadReportOf(arg);`, finalRecord);
    const stoppedReport = (bo.stateOf('w-ok')?.report ?? null) as (Row & { offered?: number }) | null;
    keep({ report: stoppedReport, wantReport });
    expect.soft(stoppedReport, 'the stop\'s report, as stored').toEqual(wantReport);
    expect.soft(stoppedReport?.offered, 'offered: planned before the stop').toBe(finalRecord.planned.filter(p => p.plannedAt < finalRecord.stop.at).length);

    // 7. The withdrawal: from then on the feed is not read (API.md § 9.5: an install whose user withdrew its approval
    // does not read it), so a proposal made after it stays proposed. The pass under way at the click may read once.
    fs.writeFileSync(tasksFile, approvedBytes);
    const withdrawn = await load<Row>('withdraw');
    const boLog = test.info().outputPath('back-office.jsonl');
    const feedReads = () => fs.readFileSync(boLog, 'utf8').split('\n').filter(l => l.includes('"method":"GET"')).length;
    await page.waitForTimeout(1500);
    const readsAtWithdrawal = feedReads();
    bo.propose('w-after', { ...fields, ratePerHour: 6 });
    // Five of the feed's minutes (a second each here).
    await page.waitForTimeout(5000);
    const last = await load<Row & { approval?: Row }>('approval');
    keep({
      withdrawn, afterWithdrawal: bo.stateOf('w-after'), withdrawnAt: last.approval?.withdrawnAt ?? null, answers: bo.answers(),
      feedReadsAfterWithdrawal: feedReads() - readsAtWithdrawal,
    });
    expect.soft(withdrawn, 'the withdrawal').toEqual({ ok: true });
    expect.soft(last.approval?.withdrawnAt, 'as kept').toEqual(expect.any(Number));
    expect.soft(values.feedReadsAfterWithdrawal, 'the feed read after the withdrawal').toBe(0);
    expect.soft(bo.stateOf('w-after'), 'the next proposal, never read').toMatchObject({ state: 'proposed' });

    await page.screenshot({ path: test.info().outputPath('window.png') });
  } finally {
    await app?.close();
    await bo.close();
  }
});
