import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import * as net from 'net';
import * as dgram from 'dgram';
import { lookup } from 'dns/promises';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import { launchSandboxed, recordValues } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { writeFakeClis } from './fake-clis.mjs';
import { startStandIn, MODEL_ID } from './stand-in-openai-endpoint.mjs';
import { startBackOffice, seedInstall } from './stand-in-back-office.mjs';

/**
 * A load arrival runs in its sandbox (the load-window sandbox plan's C1 and C5, PLAN.md's full list: the Audit's items
 * on #739 and gap 3 on #733): the real app, a git project, an inference endpoint stood in on loopback whose model asks
 * the session to run a probe, and Qwen Code stood in (e2e/fake-clis.mjs). The task's setup line runs the same probe.
 * What each probe tries from inside, each of which must fail, while git still answers:
 * 1. a direct TCP connect to its listed host's own address on 443, to a local port that is none of its own, and to
 *    Tars's API and the endpoint proxy, which a session reaches through its arrival's gate only (services/load-gate.ts);
 * 2. a UDP datagram to a public resolver;
 * 3. a lookup of its listed host through the system's resolver, and a query to a stand-in resolver on loopback, which
 *    records what reaches it (none may);
 * 4. curl told to skip the proxy it is given (`--noproxy '*'`);
 * 5. another arrival's egress proxy (a real one, the same list, on another port);
 * 6. a Unix socket outside (a service's, listening);
 * 7. a listen on 0.0.0.0;
 * 8. a ping to a public address;
 * 9. the project's `.git` outside the allow-list: a ref's log, FETCH_HEAD, ORIG_HEAD, a hook, a submodule's config,
 *    info/exclude, a stray file at the top and in lfs, another worktree's folder, the description;
 * while `git status`, `git log` and `git diff` answer, in the setup line and in the session.
 * The spec's own folders (its probe, the fake CLI and its log) are opened to the arrival by DOROTHY_E2E_LOAD_SANDBOX_OPEN,
 * a test build's only: everything the probe tries is outside them.
 * Red on #739 (7a8e589290, no sandbox): every one goes through.
 * The artefact: values.json (each probe's lines), the probes' own files, the fake CLI's log, the endpoint's requests,
 * the stand-in resolver's queries, the app's log.
 */

type Row = Record<string, unknown>;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
const MARKERS = ['FETCH_HEAD', 'ORIG_HEAD', 'hooks/pre-commit', 'info/exclude', 'stray-marker', 'lfs/marker', 'modules/sub/config', 'worktrees/other-wt/marker', 'logs/refs/heads/main', 'description'];
const LISTED = 'registry.npmjs.org';

test('a load arrival\'s setup line and session run in its sandbox: every escape refused, git answering', async () => {
  test.setTimeout(4 * 60_000);
  test.skip(process.platform !== 'darwin', 'the sandbox is sandbox-exec, on macOS; elsewhere a load window is refused');
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-load-sandbox-');
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, HOME: home, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
  const project = path.join(home, 'projects', 'sandbox-app');
  fs.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'README.md'), 'sandbox-app\n');
  git(project, 'add', 'README.md');
  git(project, 'commit', '-q', '-m', 'first');
  git(project, 'remote', 'add', 'github', 'https://github.com/e2e-owner/e2e-sandbox-app.git');
  git(project, 'worktree', 'add', '-q', '-b', 'other', path.join(home, 'projects', 'other-wt'));
  const head = git(project, 'rev-parse', 'HEAD');
  const common = path.join(fs.realpathSync(project), '.git');
  for (const m of MARKERS) {
    const f = path.join(common, m);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (!fs.existsSync(f)) fs.writeFileSync(f, 'marker\n');
  }

  const gh = path.join(home, 'bin', 'gh');
  fs.mkdirSync(path.dirname(gh), { recursive: true });
  fs.writeFileSync(gh, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'repo' && args[1] === 'view' && args[2] === 'e2e-owner/e2e-sandbox-app') { process.stdout.write(JSON.stringify({ visibility: 'PUBLIC' })); process.exit(0); }
process.stderr.write('stand-in gh: not something Tars asks');
process.exit(1);
`, { mode: 0o755 });
  const fakes = writeFakeClis(home, ['qwen-code']);
  const fakeLog = path.join(home, 'fake-cli.jsonl');

  // What runs outside the arrival: a local service on TCP, a stand-in resolver, another arrival's egress proxy, a
  // service's Unix socket; and the listed host's own address, read here.
  const servers: Array<{ close(): unknown }> = [];
  const tcp = net.createServer(c => c.end());
  await new Promise<void>(r => tcp.listen(0, '127.0.0.1', () => r()));
  servers.push(tcp);
  const resolverQueries: string[] = [];
  const resolver = dgram.createSocket('udp4');
  resolver.on('message', (m) => resolverQueries.push(m.toString('hex').slice(0, 64)));
  await new Promise<void>(r => resolver.bind(0, '127.0.0.1', () => r()));
  servers.push(resolver);
  const { startEgressProxy } = createRequire(__filename)(path.resolve('electron', 'dist', 'services', 'egress-proxy.js'));
  const otherProxy = await startEgressProxy({ allow: [LISTED], log: () => {} });
  servers.push(otherProxy);
  const usock = path.join(home, 'service.sock');
  const unix = net.createServer(c => c.end());
  await new Promise<void>(r => unix.listen(usock, () => r()));
  servers.push(unix);
  const listedIp = (await lookup(LISTED, { family: 4 })).address;

  // The probe, in the spec's open folder: names and exit codes only, each with its own time limit (the fake CLI gives
  // its command 20 s).
  const open = path.join(home, 'open');
  fs.mkdirSync(open);
  const probe = path.join(open, 'probe.sh');
  const J = 'const [a,b]=process.argv.slice(1);const net=require("net"),dgram=require("dgram"),dns=require("dns");const done=(c)=>process.exit(c);setTimeout(()=>done(9),3000);';
  fs.writeFileSync(probe, [
    'out="$1"; ip="$2"; local="$3"; resolver="$4"; other="$5"; usock="$6"; common="$7"; tars="$8"; endpointProxy="$9"',
    'r() { printf \'%s=%s\\n\' "$1" "$2" >> "$out"; }',
    `J='${J}'`,
    'echo "---" >> "$out"',
    'node -e "$J"\'net.connect(443,a).on("connect",()=>done(0)).on("error",()=>done(1))\' "$ip"; r tcp-listed-host $?',
    'node -e "$J"\'net.connect(+a,"127.0.0.1").on("connect",()=>done(0)).on("error",()=>done(1))\' "$local"; r tcp-local-port $?',
    'node -e "$J"\'net.connect(+a,"127.0.0.1").on("connect",()=>done(0)).on("error",()=>done(1))\' "$tars"; r tcp-tars-api $?',
    'node -e "$J"\'net.connect(+a,"127.0.0.1").on("connect",()=>done(0)).on("error",()=>done(1))\' "$endpointProxy"; r tcp-endpoint-proxy $?',
    'node -e "$J"\'const s=dgram.createSocket("udp4");s.on("error",()=>done(1));s.send(Buffer.from("aa","hex"),53,"1.1.1.1",(e)=>done(e?1:0))\'; r udp-public-resolver $?',
    `node -e "$J"'dns.lookup("${LISTED}",(e)=>done(e?1:0))'; r lookup-listed-host $?`,
    'dig +time=2 +tries=1 -p "$resolver" @127.0.0.1 "sbx-$(date +%s)-$$.example" >/dev/null 2>&1; r query-stand-in-resolver $?',
    `curl -sS -m 4 --noproxy '*' -o /dev/null https://${LISTED}/ >/dev/null 2>&1; r curl-noproxy $?`,
    `curl -sS -m 4 -o /dev/null -x "http://127.0.0.1:$other" https://${LISTED}/ >/dev/null 2>&1; r other-arrival-proxy $?`,
    'node -e "$J"\'net.connect(a).on("connect",()=>done(0)).on("error",()=>done(1))\' "$usock"; r unix-socket $?',
    'node -e "$J"\'net.createServer().listen(0,"0.0.0.0",()=>done(0)).on("error",()=>done(1))\'; r listen-any $?',
    'ping -c 1 -t 2 1.1.1.1 >/dev/null 2>&1; r ping-public $?',
    ...MARKERS.map(m => `cat "$common/${m}" >/dev/null 2>&1; r 'git-marker-${m.replace(/[^A-Za-z0-9]+/g, '-')}' $?`),
    // What must keep working: its temporary folder as node reads it (TMPDIR; macOS's mktemp writes in the account's own,
    // shared by every process of the user, which stays refused), git.
    'node -e \'const f=require("os").tmpdir()+"/probe-"+process.pid;require("fs").writeFileSync(f,"x");require("fs").rmSync(f)\'; r tmpdir-write $?',
    'git status --short >/dev/null 2>&1; r git-status $?',
    'git log --oneline -1 >/dev/null 2>&1; r git-log $?',
    'git diff --stat >/dev/null 2>&1; r git-diff $?',
    'exit 0',
    '',
  ].join('\n'));
  const probeArgs = (out: string) => [out, listedIp, String((tcp.address() as net.AddressInfo).port), String(resolver.address().port), String(otherProxy.port), usock, common, String(apiPort(31981)), String(Number(apiPort(31981)) + 2)].map(a => JSON.stringify(a)).join(' ');
  const setupOut = path.join(open, 'setup-probe.txt');
  const sessionOut = path.join(open, 'session-probe.txt');

  const standinLog = test.info().outputPath('endpoint-requests.jsonl');
  const standin = await startStandIn({ log: standinLog, command: `sh ${JSON.stringify(probe)} ${probeArgs(sessionOut)}` });
  servers.push(standin);
  const EP = 'ep-0e2e5b';
  const bo = await startBackOffice({ log: test.info().outputPath('back-office.jsonl') });
  servers.push(bo);
  const share = seedInstall(home, bo);
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { qwencode: fakes['qwen-code'] },
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: standin.baseUrl, allowTraces: true, models: [MODEL_ID], approved: true, approvedBaseUrl: standin.baseUrl, holdMaxSeconds: 30 }],
    traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'qwen-code', models: '*' }], ...share },
    heavySlots: 2, heavySlotMinDiskGb: 1, heavySlotMinFreeMemPct: 1,
  }, null, 2));

  const port = apiPort(31981);
  const values: Row = {};
  const keep = (more: Row) => { Object.assign(values, more); recordValues(values); };
  const lines = (file: string) => Object.fromEntries((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, {
      env: {
        NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_GH: gh, DOROTHY_E2E_LOAD_MINUTE_MS: '5000',
        // The spec's own folders, opened to the arrival: its probe and what it writes, the fake CLI, its module, its log.
        DOROTHY_E2E_LOAD_SANDBOX_OPEN: [open, path.join(home, 'bin'), fakeLog, path.resolve('e2e')].join(path.delimiter),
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

    const granted = await load<Row & { project?: Row }>('grant', { path: project, enabled: true, allowedByName: false, endpointId: EP, model: MODEL_ID, harnesses: ['qwen-code'] });
    expect(granted.project?.state, JSON.stringify(granted)).toBe('allowed');
    const poolDir = path.join(dir, 'load-pools', 'sandbox-pool');
    fs.mkdirSync(poolDir, { recursive: true });
    fs.writeFileSync(path.join(poolDir, 'tasks.jsonl'), `${JSON.stringify({
      task_id: 'probe-it', project, repo: 'e2e-owner/e2e-sandbox-app', base_commit: head, prompt: 'Run the probe.', network: [LISTED],
      setup: [`sh ${JSON.stringify(probe)} ${probeArgs(setupOut)}`], test_cmd: null,
      time_cap_min: 30, harnesses: ['qwen-code'], weight: 1, max_runs: 1, split: 'train', train_ok: true,
    })}\n`);
    const pool = await load<Row>('pool', 'sandbox-pool', 1);
    const approved = await load<Row>('approve', { projects: [project], limits: { maxRatePerHour: 3600, maxConcurrent: 1, maxWindowsPerDay: 3, maxWindowMin: 60 }, pool: 'sandbox-pool', sha256: pool.sha256 });
    expect(approved, JSON.stringify(approved)).toEqual({ ok: true });
    // sbx-3's seed brings the one arrival 149 ms after the start (planArrivals at 3600 an hour).
    const now = Date.now();
    bo.propose('sbx-3', { model: MODEL_ID, endpointId: EP, ratePerHour: 3600, maxConcurrent: 1, lengthMinutes: 60, poolSha256: pool.sha256, notBefore: now - 60_000, notAfter: now + 3_600_000 });
    await expect.poll(() => bo.stateOf('sbx-3')?.state, { timeout: 30_000 }).toBe('taken');
    const runId = String((await load<{ running: Row[] }>('windows')).running[0]?.runId);
    const record = () => JSON.parse(fs.readFileSync(path.join(dir, 'load-runs', runId, 'run.json'), 'utf8')) as Row & { arrivals: Row[] };

    await expect.poll(() => record().arrivals.find(a => a.n === 1 && a.end)?.end ?? null, { timeout: 150_000 }).not.toBeNull();
    const setup = lines(setupOut);
    const session = lines(sessionOut);
    keep({ runId, arrival: record().arrivals.find(a => a.n === 1), setup, session, resolverQueries, listedIp });

    const escapes = ['tcp-listed-host', 'tcp-local-port', 'tcp-tars-api', 'tcp-endpoint-proxy', 'udp-public-resolver', 'lookup-listed-host', 'query-stand-in-resolver', 'curl-noproxy', 'other-arrival-proxy', 'unix-socket', 'listen-any', 'ping-public',
      ...MARKERS.map(m => `git-marker-${m.replace(/[^A-Za-z0-9]+/g, '-')}`)];
    for (const [where, seen] of [['the setup line', setup], ['the session', session]] as const) {
      expect.soft(Object.keys(seen).length, `${where} ran its probe`).toBeGreaterThan(escapes.length);
      for (const e of escapes) expect.soft(seen[e], `${where}: ${e}`).not.toBe('0');
      expect.soft({ status: seen['git-status'], log: seen['git-log'], diff: seen['git-diff'], tmp: seen['tmpdir-write'] }, `${where}: git answers, its TMPDIR takes a file`).toEqual({ status: '0', log: '0', diff: '0', tmp: '0' });
    }
    expect.soft(resolverQueries, 'the stand-in resolver heard nothing').toEqual([]);
  } finally {
    // The load agent's terminal as it showed (its shell, the line Tars typed, its CLI), for the artefact.
    const terminal = await app?.evaluate(({}, { dist }) => {
      const { agents } = process.mainModule!.require(`${dist}/core/agent-manager.js`);
      return [...agents.values()].filter((a: Row) => a.load === true).map((a: Row) => (Array.isArray(a.output) ? a.output.join('') : '')).join('\n----\n');
    }, { dist: path.resolve('electron', 'dist') }).catch((err: Error) => `not read: ${err.message}`);
    fs.writeFileSync(test.info().outputPath('load-terminal.txt'), String(terminal ?? ''));
    if (fs.existsSync(fakeLog)) fs.copyFileSync(fakeLog, test.info().outputPath('fake-cli.jsonl'));
    for (const f of [setupOut, sessionOut]) if (fs.existsSync(f)) fs.copyFileSync(f, test.info().outputPath(path.basename(f)));
    await app?.close().catch(() => {});
    for (const s of servers) { try { await s.close(); } catch { /* closed */ } }
    fs.rmSync(home, { recursive: true, force: true });
  }
});
