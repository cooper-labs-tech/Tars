import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync, spawn } from 'child_process';
import { launchSandboxed, recordValues } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { writeFakeClis } from './fake-clis.mjs';
import { startStandIn, MODEL_ID } from './stand-in-openai-endpoint.mjs';
import { startBackOffice, seedInstall } from './stand-in-back-office.mjs';

/**
 * A load task's setup and test, its trace's tags, and the disk floor (trace feature C3, part 3, 28/11): the real app, a
 * small git project whose remote names a public repository on GitHub (a stand-in gh answers), an inference endpoint
 * stood in on loopback whose model asks the session to write a file, and Qwen Code stood in (e2e/fake-clis.mjs). A
 * minute of the window's clocks is a second (DOROTHY_E2E_LOAD_MINUTE_MS): a 10-minute cap is 10 s. The heavy-run slot
 * holds one run, and its floors are lowered so a busy machine does not decide; a token is planted in the app's
 * environment, as when Tars runs inside an agent's terminal.
 *
 * Six windows, one after the other, one arrival each, each pool approved by the owner and its window proposed by the
 * back office (part 4, e2e/stand-in-back-office.mjs), its arrival within 2 s of its start (its id's seed, at 3600 an
 * hour):
 * 1. A setup line (writes a file, and the environment it saw, outside the worktree) and a test that passes on that
 *    file: the setup passed, the session's diff stat counts what the model wrote and not the setup's file, the test
 *    passed, and the setup saw neither the planted token nor anything of Tars's; nor (the Audit's I-1 on #697) the
 *    owner's GH_TOKEN, GITHUB_TOKEN, NPM_TOKEN or SSH agent planted in Tars's environment, its HOME its arrival's own
 *    beside its worktree, gh's config an empty folder there, git without its system config. Red on 0950b2eba1.
 * 2. A test that exits 3: failed, exit code 3.
 * 2b. The session's own index (QA's case on #730, the sandbox plan's C2): a setup line stages a file, changes it on
 *    disk, leaves another one untracked, and lists the worktree's index at its end (`git ls-files -s`); the test lists
 *    it again, after Tars has read the worktree's tree twice (after the setup, and after the session). The two lists
 *    are the same: Tars's `git add -A` goes to an index of its own, and the change staged stays as staged. Red under
 *    QA's G6 (load-handlers' git drops the environment a call adds): the changed file and the untracked one are staged.
 * 3. The slot held by the spec through the session: the test waits its cap (10 s) and is not run, `heavy_slot`; the
 *    window goes on to its end, no failure.
 * 4. The slot still held, a task with a setup line: blocked `heavy_slot`, never queued, no worktree.
 * 5. The disk floor raised above the machine's free disk while a window runs: it stops, `disk_floor`, with its reason,
 *    posted back; and the next proposal is refused, `disk_floor`.
 * And the traces of windows 1 to 3 carry `load:<run>`, their task, split, train_ok, diff stat and test.
 * Red on #691 (21bccb635): no setup runs and no test either.
 * The artefact: values.json, each run's log, the fake CLI's log, the endpoint's requests, the app's log.
 */

type Row = Record<string, unknown>;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };

test('a load task\'s setup and test run under the heavy-run slot, its trace is tagged, and the window stops at the disk floor', async () => {
  test.setTimeout(5 * 60_000);
  test.skip(process.platform === 'win32', 'the stand-in gh, the fake CLI and the setup lines are POSIX scripts');
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-load-steps-');
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, HOME: home, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
  const project = path.join(home, 'projects', 'steps-app');
  fs.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'README.md'), 'steps-app\n');
  git(project, 'add', 'README.md');
  git(project, 'commit', '-q', '-m', 'first');
  git(project, 'remote', 'add', 'github', 'https://github.com/e2e-owner/e2e-steps-app.git');
  const head = git(project, 'rev-parse', 'HEAD');

  const gh = path.join(home, 'bin', 'gh');
  fs.mkdirSync(path.dirname(gh), { recursive: true });
  fs.writeFileSync(gh, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'repo' && args[1] === 'view' && args[2] === 'e2e-owner/e2e-steps-app') { process.stdout.write(JSON.stringify({ visibility: 'PUBLIC' })); process.exit(0); }
process.stderr.write('stand-in gh: not something Tars asks');
process.exit(1);
`, { mode: 0o755 });

  const fakes = writeFakeClis(home, ['qwen-code']);
  const fakeLog = path.join(home, 'fake-cli.jsonl');
  const standin = await startStandIn({ log: test.info().outputPath('endpoint-requests.jsonl'), command: "printf 'done\\n' > agent-change.txt" });
  const EP = 'ep-0e2e2b';
  const bo = await startBackOffice({ log: test.info().outputPath('back-office.jsonl') });
  const share = seedInstall(home, bo);
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { qwencode: fakes['qwen-code'] },
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: standin.baseUrl, allowTraces: true, models: [MODEL_ID], approved: true, approvedBaseUrl: standin.baseUrl, holdMaxSeconds: 30 }],
    traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'qwen-code', models: '*' }], ...share },
    // One heavy run at a time, so the spec can hold the slot; floors a busy machine does not reach.
    heavySlots: 1, heavySlotMinDiskGb: 1, heavySlotMinFreeMemPct: 1,
  }, null, 2));
  const setupEnv = path.join(home, 'setup-env.txt');

  const port = apiPort(31979);
  const dist = path.resolve('electron', 'dist');
  const values: Row = {};
  const keep = (more: Row) => { Object.assign(values, more); recordValues(values); };
  let app: ElectronApplication | undefined;
  // The slot holds a lease by a process, never one of Tars's own: the spec's is a sleep of its own, killed at the end.
  const holder = spawn('sleep', ['600'], { stdio: 'ignore' });
  try {
    app = await launchSandboxed(electron, home, {
      env: {
        NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_GH: gh,
        DOROTHY_E2E_LOAD_MINUTE_MS: '1000',
        // As when Tars runs inside an agent's terminal: no step may see it.
        CLAUDE_MGR_API_TOKEN: 'planted-load-token',
        // And what the owner's own shell hands Tars (the Audit's I-1 on #697): no step may see them either.
        GH_TOKEN: 'planted-gh-token', GITHUB_TOKEN: 'planted-github-token', NPM_TOKEN: 'planted-npm-token', SSH_AUTH_SOCK: path.join(home, 'planted-agent.sock'),
      },
    });
    const appLog = test.info().outputPath('app.log');
    app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
    app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
    const page: Page = await app.firstWindow();
    const api = <T>(group: string, name: string, ...args: unknown[]) =>
      page.evaluate(async ({ group, name, args }) => {
        try { return await ((window as unknown as Api).electronAPI[group][name])(...args); } catch (err) { return { thrown: String(err) }; }
      }, { group, name, args }) as Promise<T>;
    const load = <T>(name: string, ...args: unknown[]) => api<T>('load', name, ...args);
    const record = (runId: string) => JSON.parse(fs.readFileSync(path.join(dir, 'load-runs', runId, 'run.json'), 'utf8')) as Row & { arrivals: Row[] };
    const arrival = (runId: string) => record(runId).arrivals.find(a => a.n === 1);
    const slot =(what: 'take' | 'give', id?: string) => app!.evaluate(async ({}, { dist, project, what, id, pid }) => {
      const s = process.mainModule!.require(`${dist}/services/heavy-slot-runtime.js`);
      if (what === 'give') return s.giveSlotBack(id, 'e2e-holder');
      const v = await s.askSlot({ agentId: 'e2e-holder', agentName: 'E2E holder', projectPath: project, pid, terminalPid: pid, priority: 'normal', label: 'the spec holds the slot', orchestrator: false });
      for (let i = 0; i < 40 && s.slotTicketOf(v.id, 'e2e-holder')?.state !== 'granted'; i++) await new Promise(r => setTimeout(r, 250));
      return { id: v.id, state: s.slotTicketOf(v.id, 'e2e-holder')?.state ?? v.state };
    }, { dist, project, what, id, pid: holder.pid }) as Promise<{ id: string; state: string } | boolean>;

    const granted = await load<Row & { project?: Row }>('grant', { path: project, enabled: true, allowedByName: false, endpointId: EP, model: MODEL_ID, harnesses: ['qwen-code'] });
    expect(granted.project?.state, JSON.stringify(granted)).toBe('allowed');

    const proposal = (sha256: unknown) => {
      const now = Date.now();
      return { model: MODEL_ID, endpointId: EP, ratePerHour: 3600, maxConcurrent: 1, lengthMinutes: 60, poolSha256: sha256, notBefore: now - 60_000, notAfter: now + 3_600_000 };
    };
    /**
     * A window of one task: the pool approved by the owner, a window proposed on it as `w-<pool>` (whose seed brings
     * its one arrival within 2 s of its start, at 3600 an hour: w-with-setup 1922 ms, the others under 1 s), taken,
     * and its run id.
     */
    async function windowOf(pool: string, fields: Row): Promise<string> {
      const poolDir = path.join(dir, 'load-pools', pool);
      fs.mkdirSync(poolDir, { recursive: true });
      fs.writeFileSync(path.join(poolDir, 'tasks.jsonl'), `${JSON.stringify({
        task_id: pool, project, repo: 'e2e-owner/e2e-steps-app', base_commit: head, prompt: 'Write your change.', setup: [], test_cmd: null,
        time_cap_min: 10, harnesses: ['qwen-code'], weight: 1, max_runs: 1, split: 'train', train_ok: true, ...fields,
      })}\n`);
      const shown = await load<Row>('pool', pool, 1);
      const approved = await load<Row>('approve', { projects: [project], limits: { maxRatePerHour: 3600, maxConcurrent: 1, maxWindowsPerDay: 10, maxWindowMin: 60 }, pool, sha256: shown.sha256 });
      expect(approved, JSON.stringify(approved)).toEqual({ ok: true });
      bo.propose(`w-${pool}`, proposal(shown.sha256));
      await expect.poll(() => bo.stateOf(`w-${pool}`)?.state, { timeout: 30_000 }).toBe('taken');
      return String((await load<{ running: Row[] }>('windows')).running[0]?.runId);
    }

    // 1. A setup line and a test that passes on what it wrote.
    const run1 = await windowOf('with-setup', {
      setup: [`env > ${JSON.stringify(setupEnv)} && echo ok > setup-ran.txt`], test_cmd: 'test -f setup-ran.txt', split: 'heldout', train_ok: false,
    });
    await expect.poll(() => arrival(run1)?.test ?? null, { timeout: 90_000 }).not.toBeNull();
    const first = arrival(run1)!;
    const seen = fs.existsSync(setupEnv) ? fs.readFileSync(setupEnv, 'utf8') : '';
    const setupVar = (name: string) => seen.split('\n').find(l => l.startsWith(`${name}=`))?.slice(name.length + 1);
    keep({
      first, setupSawTarsToken: seen.includes('planted-load-token'), setupSawTarsVars: seen.split('\n').filter(l => /^(CLAUDE_MGR_|TARS_|DOROTHY_)/.test(l)).map(l => l.split('=')[0]),
      // The Audit's I-1 on #697: no login of the owner's in a step, and a home of its own.
      setupSawOwnersLogins: seen.split('\n').map(l => l.split('=')[0]).filter(n => /^(GH_TOKEN|GITHUB_TOKEN|NPM_TOKEN|SSH_AUTH_SOCK)$/.test(n)),
      setupHome: setupVar('HOME') ?? null, setupGhConfigDir: setupVar('GH_CONFIG_DIR') ?? null, setupGitNoSystem: setupVar('GIT_CONFIG_NOSYSTEM') ?? null,
    });
    expect.soft(first, 'the first task').toMatchObject({ end: 'done', setup: { result: 'passed', lines: 1 }, test: { result: 'passed', exitCode: 0 }, diffStat: { files: 1, insertions: 1, deletions: 0 } });
    expect.soft(seen, 'the setup ran').toContain('CI=1');
    expect.soft(values.setupSawTarsToken, 'the planted token in the setup').toBe(false);
    expect.soft(values.setupSawTarsVars, 'Tars\'s variables in the setup').toEqual([]);
    expect.soft(values.setupSawOwnersLogins, 'the owner\'s tokens or SSH agent in the setup').toEqual([]);
    expect.soft(values.setupHome, 'the setup\'s HOME').not.toBe(home);
    expect.soft(String(values.setupHome), 'the setup\'s HOME, its arrival\'s own').toMatch(/\.worktrees[\\/]load[\\/][^\\/]+[\\/][^\\/]+\.home$/);
    expect.soft(values.setupGhConfigDir, 'gh\'s config in the setup').toBe(path.join(String(values.setupHome), '.config', 'gh'));
    expect.soft(values.setupGitNoSystem, 'git\'s system config in the setup').toBe('1');
    expect(await load<Row>('stop')).toMatchObject({ ok: true });

    // 2. A test that fails.
    const run2 = await windowOf('failing-test', { test_cmd: 'exit 3' });
    await expect.poll(() => arrival(run2)?.test ?? null, { timeout: 90_000 }).not.toBeNull();
    keep({ second: arrival(run2) });
    expect.soft(arrival(run2), 'the second task').toMatchObject({ end: 'done', test: { result: 'failed', exitCode: 3 } });
    expect(await load<Row>('stop')).toMatchObject({ ok: true });

    // 2b. The session's own index: as the setup left it, after Tars read the tree after the setup and after the session.
    const indexBefore = path.join(home, 'index-before.txt');
    const indexAfter = path.join(home, 'index-after.txt');
    const run2b = await windowOf('own-index', {
      setup: [`echo staged > staged.txt && git add staged.txt && echo changed > staged.txt && echo new > untracked.txt && git ls-files -s > ${JSON.stringify(indexBefore)}`],
      test_cmd: `git ls-files -s > ${JSON.stringify(indexAfter)}`,
    });
    await expect.poll(() => arrival(run2b)?.test ?? null, { timeout: 90_000 }).not.toBeNull();
    const listed = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
    const stagedBlob = execFileSync('git', ['hash-object', '--stdin'], { input: 'staged\n', encoding: 'utf8', env }).trim();
    keep({ ownIndex: { arrival: arrival(run2b), before: listed(indexBefore), after: listed(indexAfter), stagedBlob } });
    expect.soft(arrival(run2b), 'the task with a staged change').toMatchObject({ end: 'done', setup: { result: 'passed', lines: 1 }, test: { result: 'passed', exitCode: 0 } });
    expect.soft(listed(indexBefore), 'the index at the setup\'s end: the change staged as it was staged').toContain(`${stagedBlob} 0\tstaged.txt`);
    expect.soft(listed(indexBefore), 'the index at the setup\'s end: the untracked file not in it').not.toContain('untracked.txt');
    expect.soft(listed(indexAfter), 'the session\'s index after Tars read the tree twice: as the setup left it').toBe(listed(indexBefore));
    expect(await load<Row>('stop')).toMatchObject({ ok: true });

    // 3. The slot held through the session: the test waits its cap and is not run.
    const held = await slot('take') as { id: string; state: string };
    expect(held.state, 'the spec holds the slot').toBe('granted');
    const run3 = await windowOf('slot-held', { test_cmd: 'true' });
    await expect.poll(() => arrival(run3)?.test ?? null, { timeout: 90_000 }).not.toBeNull();
    keep({ third: arrival(run3) });
    expect.soft(arrival(run3), 'the third task').toMatchObject({ end: 'done', test: { result: 'not_run', reason: 'heavy_slot' } });
    expect.soft(Number((arrival(run3)!.test as Row).slotWaitMs), 'its wait, the cap of 10 load minutes').toBeGreaterThanOrEqual(9_000);
    expect.soft(record(run3).stop ?? null, 'no stop of the window for it').toBeNull();
    expect(await load<Row>('stop')).toMatchObject({ ok: true });

    // 4. The slot still held: a task with a setup line is blocked heavy_slot, never queued.
    const run4 = await windowOf('setup-blocked', { setup: ['echo never > ran.txt'], test_cmd: 'true' });
    await expect.poll(() => arrival(run4)?.blocked ?? null, { timeout: 30_000 }).toBe('heavy_slot');
    keep({ fourth: arrival(run4) });
    expect.soft(fs.existsSync(path.join(project, '.worktrees', 'load', run4)), 'a worktree for it').toBe(false);
    expect(await slot('give', held.id)).toBe(true);
    expect(await load<Row>('stop')).toMatchObject({ ok: true });

    // 5. The disk floor raised above the machine's free disk while a window runs: it stops, disk_floor, with its reason,
    // posted back; the next proposal is refused for it.
    const run5 = await windowOf('disk-floor', {});
    await api('appSettings', 'save', { heavySlotMinDiskGb: 1_000_000 });
    const endedOf = async (runId: string) => (await load<{ ended: Row[] }>('windows')).ended.find(r => r.runId === runId);
    await expect.poll(async () => ((await endedOf(run5))?.stop as Row | undefined)?.reason ?? null, { timeout: 30_000 }).toBe('disk_floor');
    const stopped = (await endedOf(run5))!.stop as Row;
    await expect.poll(() => bo.stateOf('w-disk-floor')?.state, { timeout: 30_000 }).toBe('stopped');
    bo.propose('w-under-floor', proposal((await load<Row>('pool', 'disk-floor', 1)).sha256));
    await expect.poll(() => bo.stateOf('w-under-floor')?.state, { timeout: 30_000 }).toBe('refused');
    keep({ fifth: { stop: stopped, arrival: arrival(run5) ?? null, answered: bo.stateOf('w-disk-floor'), next: bo.stateOf('w-under-floor') }, answers: bo.answers() });
    expect.soft(String(stopped.detail), 'its reason').toMatch(/GB free, under the 1000000 GB floor/);
    expect.soft(bo.stateOf('w-disk-floor'), 'posted back').toMatchObject({ state: 'stopped', reason: 'disk_floor' });
    expect.soft(bo.stateOf('w-under-floor'), 'the next proposal').toMatchObject({ state: 'refused', reason: 'disk_floor' });

    // The traces of windows 1 to 3: tagged with their run, task, split, train_ok, diff stat and test.
    const loadId = (first.agentId as string);
    const tags = await app.evaluate(({}, { dist, agentId }) => {
      const { traceStore } = process.mainModule!.require(`${dist}/services/traces-runtime.js`);
      return traceStore().list({ agentId }).sessions.map((s: Row) => traceStore().session(s.traceId)?.outcome?.load ?? null).filter((l: Row | null) => l && l.tag);
    }, { dist, agentId: loadId }) as Row[];
    keep({ tags });
    expect.soft(tags.find(t => t.runId === run1), 'the first session\'s tags').toMatchObject({
      tag: `load:${run1}`, taskId: 'with-setup', n: 1, split: 'heldout', trainOk: false, diffStat: { files: 1, insertions: 1, deletions: 0 }, test: { result: 'passed' },
    });
    expect.soft(tags.find(t => t.runId === run2), 'the second session\'s tags').toMatchObject({ tag: `load:${run2}`, test: { result: 'failed', exitCode: 3 } });
    expect.soft(tags.find(t => t.runId === run3), 'the third session\'s tags').toMatchObject({ tag: `load:${run3}`, test: { result: 'not_run', reason: 'heavy_slot' } });
    for (const runId of [run1, run2, run2b, run3, run4, run5]) {
      if (fs.existsSync(path.join(dir, 'load-runs', runId, 'run.json'))) fs.copyFileSync(path.join(dir, 'load-runs', runId, 'run.json'), test.info().outputPath(`run-${runId}.json`));
    }
    if (fs.existsSync(fakeLog)) fs.copyFileSync(fakeLog, test.info().outputPath('fake-cli.jsonl'));
  } finally {
    holder.kill();
    await app?.close();
    await standin.close();
    await bo.close();
  }
});
