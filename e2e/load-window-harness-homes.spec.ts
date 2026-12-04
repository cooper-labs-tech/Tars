import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { writeFakeClis } from './fake-clis.mjs';
import { startStandIn, MODEL_ID } from './stand-in-openai-endpoint.mjs';
import { startBackOffice, seedInstall } from './stand-in-back-office.mjs';

/**
 * A load session's CLI keeps its own folders in its arrival's home (the load-window sandbox plan's step 7: the sandbox
 * lets a session write its worktree and its arrival's home only). The real app, a window of two tasks on one project,
 * codex and pi stood in (e2e/fake-codex.mjs, e2e/fake-clis.mjs), each logging what it was given:
 *
 * 1. The owner keeps a global AGENTS.md in Tars's codex home (~/.codex). The codex task asks for no instruction files
 *    (`instruction_files: false`): its session runs, since its codex reads its arrival's own CODEX_HOME, where nothing
 *    is. Its codex is handed `<worktree>.home/.codex`, finds the worktree trusted there (it asks nothing), writes its
 *    session there, and Tars reads its turn's end there: the arrival ends `done`. Nothing is written in ~/.codex.
 * 2. The pi task: its pi is handed `<worktree>.home/.pi/agent` and its sessions' folder under it, Tars's endpoint
 *    provider is in that folder's models.json, Tars reads its turn's end there (the arrival ends `done`), and the
 *    owner's ~/.pi/agent/models.json is never written.
 * Red on 9ca0b5b764 (#733's head): the codex task is refused for the owner's AGENTS.md (its arrival ends in error, no
 * codex starts), and pi is handed the owner's ~/.pi/agent (Tars's provider written there) and Tars's data folder for
 * its sessions.
 * The artefact: values.json, the run record, both fakes' logs, the app's log.
 */

type Row = Record<string, unknown>;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };

test('a load session\'s codex and pi keep their own folders in its arrival\'s home, and Tars reads their turns there', async () => {
  test.setTimeout(4 * 60_000);
  test.skip(process.platform === 'win32', 'the stand-in gh and the fake CLIs are scripts with a shebang');
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-load-homes-');
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, HOME: home, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
  const project = path.join(home, 'projects', 'homes-app');
  fs.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'README.md'), 'homes-app\n');
  git(project, 'add', 'README.md');
  git(project, 'commit', '-q', '-m', 'first');
  git(project, 'remote', 'add', 'origin', 'https://github.com/e2e-owner/e2e-homes-app.git');
  const head = git(project, 'rev-parse', 'HEAD');

  const gh = path.join(home, 'bin', 'gh');
  fs.mkdirSync(path.dirname(gh), { recursive: true });
  fs.writeFileSync(gh, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'repo' && args[1] === 'view' && args[2] === 'e2e-owner/e2e-homes-app') { process.stdout.write(JSON.stringify({ visibility: 'PUBLIC' })); process.exit(0); }
process.stderr.write('stand-in gh: not something Tars asks');
process.exit(1);
`, { mode: 0o755 });

  const fakes = writeFakeClis(home, ['pi', 'codex']);
  const codexLog = path.join(home, 'fake-codex.jsonl');
  const piLog = path.join(home, 'fake-cli.jsonl');
  // 1. The owner's global AGENTS.md, in the codex home Tars hands its other agents.
  const ownersCodex = path.join(home, '.codex');
  fs.mkdirSync(ownersCodex, { recursive: true });
  fs.writeFileSync(path.join(ownersCodex, 'AGENTS.md'), '# The owner\'s own instructions\n');
  const standin = await startStandIn({ log: test.info().outputPath('endpoint-requests.jsonl') });
  const EP = 'ep-0e2e7a';
  const bo = await startBackOffice({ log: test.info().outputPath('back-office.jsonl') });
  const share = seedInstall(home, bo);
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { codex: fakes.codex, pi: fakes.pi },
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: standin.baseUrl, allowTraces: true, models: [MODEL_ID], approved: true, approvedBaseUrl: standin.baseUrl, holdMaxSeconds: 30 }],
    traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: '*', models: '*' }], ...share },
  }, null, 2));

  const port = apiPort(31978);
  const values: Row = {};
  const keep = (more: Row) => { Object.assign(values, more); recordValues(values); };
  const entries = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []) as Row[];
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, {
      // A minute of the load clocks is 5 s: the proposals are read every 5 s.
      env: {
        NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_GH: gh, DOROTHY_E2E_LOAD_MINUTE_MS: '5000',
        // The fake CLIs, their modules and their logs, opened to the arrivals' sandbox (a test build's only).
        DOROTHY_E2E_LOAD_SANDBOX_OPEN: [path.join(home, 'bin'), codexLog, piLog, path.resolve('e2e')].join(path.delimiter),
      },
    });
    const appLog = test.info().outputPath('app.log');
    app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
    app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
    const page: Page = await app.firstWindow();
    const load = <T>(name: string, ...args: unknown[]) =>
      page.evaluate(async ({ name, args }) => {
        try { return await ((window as unknown as Api).electronAPI.load[name])(...args); } catch (err) { return { thrown: String(err) }; }
      }, { name, args }) as Promise<T>;

    const granted = await load<Row & { project?: Row }>('grant', { path: project, enabled: true, allowedByName: false, endpointId: EP, model: MODEL_ID, harnesses: ['codex', 'pi'] });
    keep({ granted: granted.project?.state ?? granted });
    expect(granted.project?.state, JSON.stringify(granted)).toBe('allowed');

    const poolDir = path.join(dir, 'load-pools', 'homes-pool');
    fs.mkdirSync(poolDir, { recursive: true });
    const task = (over: Row) => JSON.stringify({
      project, repo: 'e2e-owner/e2e-homes-app', base_commit: head, prompt: 'Say hello.', setup: [], test_cmd: null,
      time_cap_min: 30, weight: 1, max_runs: 1, split: 'train', train_ok: true, ...over,
    });
    fs.writeFileSync(path.join(poolDir, 'tasks.jsonl'), `${task({ task_id: 'codex-task', harnesses: ['codex'], instruction_files: false })}\n${task({ task_id: 'pi-task', harnesses: ['pi'] })}\n`);
    const pool = await load<Row>('pool', 'homes-pool', 2);
    const approved = await load<Row>('approve', { projects: [project], limits: { maxRatePerHour: 3600, maxConcurrent: 2, maxWindowsPerDay: 3, maxWindowMin: 60 }, pool: 'homes-pool', sha256: pool.sha256 });
    keep({ approved });
    expect(approved, JSON.stringify(approved)).toEqual({ ok: true });
    const now = Date.now();
    bo.propose('homes-1', { model: MODEL_ID, endpointId: EP, ratePerHour: 3600, maxConcurrent: 2, lengthMinutes: 60, poolSha256: pool.sha256, notBefore: now - 60_000, notAfter: now + 3_600_000 });
    await expect.poll(() => bo.stateOf('homes-1')?.state, { timeout: 30_000 }).toBe('taken');
    const runId = String((await load<{ running: Row[] }>('windows')).running[0]?.runId);
    const record = () => JSON.parse(fs.readFileSync(path.join(dir, 'load-runs', runId, 'run.json'), 'utf8')) as Row & { arrivals: Row[] };
    const endOf = (taskId: string) => record().arrivals.find(a => a.taskId === taskId && a.end)?.end ?? null;

    // Both arrivals end, each read where its CLI wrote it.
    await expect.poll(() => [endOf('codex-task'), endOf('pi-task')], { timeout: 150_000 }).not.toContain(null);
    // Each arrival's worktree is named by its task and its number in the window (load-session.ts loadBranchOf).
    const worktreeOf = (taskId: string) => `${taskId}-${record().arrivals.find(a => a.taskId === taskId && a.end)?.n}`;
    const arrivalHome = (taskId: string) => path.join('.worktrees', 'load', runId, `${worktreeOf(taskId)}.home`);
    const codexLaunch = entries(codexLog).find(e => e.launch === true && String(e.cwd).endsWith(`${path.sep}${worktreeOf('codex-task')}`)) ?? null;
    const piLaunch = entries(piLog).find(e => e.launch === true && String(e.cwd).endsWith(`${path.sep}${worktreeOf('pi-task')}`)) ?? null;
    const ownersSessions = fs.existsSync(path.join(ownersCodex, 'sessions'))
      ? (fs.readdirSync(path.join(ownersCodex, 'sessions'), { recursive: true }) as string[]).filter(f => String(f).endsWith('.jsonl')) : [];
    keep({
      ends: { codex: endOf('codex-task'), pi: endOf('pi-task') }, arrivals: record().arrivals,
      codexHome: codexLaunch?.codexHome ?? null, codexTrustAsked: entries(codexLog).filter(e => e.trustAsked).length, ownersSessions,
      piFolders: piLaunch?.piFolders ?? null, ownersPiModels: fs.existsSync(path.join(home, '.pi', 'agent', 'models.json')),
    });
    // 1. codex.
    expect.soft(values.ends, 'both arrivals').toEqual({ codex: 'done', pi: 'done' });
    expect.soft(String(values.codexHome), 'codex\'s CODEX_HOME, its arrival\'s own').toMatch(new RegExp(`${arrivalHome('codex-task').replace(/[.\\]/g, '\\$&')}[\\\\/]\\.codex$`));
    expect.soft(values.codexTrustAsked, 'codex asked to trust its folder').toBe(0);
    expect.soft(values.ownersSessions, 'sessions written in the owner\'s codex home').toEqual([]);
    // 2. pi.
    const piFolders = (values.piFolders ?? {}) as Row;
    expect.soft(String(piFolders.agentDir), 'pi\'s agent folder, its arrival\'s own').toMatch(new RegExp(`${arrivalHome('pi-task').replace(/[.\\]/g, '\\$&')}[\\\\/]\\.pi[\\\\/]agent$`));
    expect.soft(String(piFolders.sessionDir), 'pi\'s sessions, in its arrival\'s home').toMatch(new RegExp(`${arrivalHome('pi-task').replace(/[.\\]/g, '\\$&')}[\\\\/]\\.pi[\\\\/]agent[\\\\/]sessions$`));
    expect.soft(piFolders.endpointInModels, 'Tars\'s endpoint provider in that folder\'s models.json').toBe(true);
    expect.soft(values.ownersPiModels, 'the owner\'s ~/.pi/agent/models.json written').toBe(false);

    fs.copyFileSync(path.join(dir, 'load-runs', runId, 'run.json'), test.info().outputPath('run.json'));
    for (const f of [codexLog, piLog]) if (fs.existsSync(f)) fs.copyFileSync(f, test.info().outputPath(path.basename(f)));
    expect(await load<Row>('stop')).toMatchObject({ ok: true });
  } finally {
    await app?.close();
    await standin.close();
    await bo.close();
  }
});
