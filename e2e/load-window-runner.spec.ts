import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { launchSandboxed, recordValues } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { writeFakeClis } from './fake-clis.mjs';
import { startStandIn, MODEL_ID } from './stand-in-openai-endpoint.mjs';
import { startBackOffice, seedInstall } from './stand-in-back-office.mjs';

/**
 * A load window runs (trace feature C3, part 2, 27/11): the real app, a small git project whose remote names a public
 * repository on GitHub (a stand-in gh answers) and whose `origin` is a local bare repository, an inference endpoint
 * stood in on loopback, and Qwen Code stood in (e2e/fake-clis.mjs), which runs a `git push` the model asks for, for
 * real, where its session works.
 *
 * 1. The owner allows the project for qwen-code and writes nothing else: no agent exists.
 * 2. A pool of one task, three runs: the owner approves it, at most one session at a time (part 4: a standing
 *    approval), and the back office proposes a window (e2e/stand-in-back-office.mjs) whose id seeds three arrivals,
 *    0.4 s, 2.4 s and 39.5 s after its start.
 * 3. Tars makes the project's load agent, Load 1, a qwen-code agent on the endpoint, `load: true`.
 * 4. The first arrival starts: a worktree at the task's base commit on `load/<run>/<task>-1`, under the project's
 *    `.worktrees`, a fresh session of Load 1 in it. The second is blocked, `max_concurrent`, and never starts.
 * 5. The model asks for `git push origin HEAD:refs/heads/main`: the session's push is refused, and the bare origin
 *    has nothing new.
 * 6. Its turn ends: the arrival ends `done`, the worktree and its branch are gone, the private state names nothing.
 * 7. No memory (load-no-memory.test.ts N13): the third arrival, the same task, runs once the first has ended, a second
 *    session of Load 1. A marker in the project's memory and one in an observation of another of its sessions, planted
 *    before the start, are in none of the sessions' requests to the endpoint, and each trace ends with the hash of its
 *    starting context, the same for both (N8, N9).
 * 8. (The Audit's I-1 on #697, carried into #705.) What each session reaches, by a probe it runs for real before its
 *    push: the owner's gh is logged in in Tars's HOME, and GH_TOKEN, GITHUB_TOKEN, NPM_TOKEN and an SSH agent's socket
 *    are in Tars's environment; the session has none of them, its HOME is its arrival's own beside its worktree, gh's
 *    config an empty folder there (`gh auth token` fails, `gh pr create` stops at "gh auth login"), and its only
 *    secret-like variables are the two Tars mints for its terminal (its agent's token, its endpoint's). (The sandbox
 *    plan's C3:) its agent's token, presented to Tars's API on a route that is not one of its hooks (the fleet's
 *    listing), is 403. Red on 5dcc9577c5: 200. (The sandbox plan's C4:) its environment names its arrival's egress
 *    proxy on loopback, which answers a CONNECT to a host the task does not list with 403. Red on 5fd1059e0f: no proxy,
 *    and the request goes out on its own (curl's CONNECT code 000).
 * Red on the base (#685 at d43af8072): nothing runs an approved window. Step 7 red on f19188319..a06579e08: the
 * prompt carries the project's memory block, both markers. Step 8 red on 0950b2eba1.
 * 9. (#715's contract, API.md § 5, and the Audit's L1 on #705.) Each session's trace is marked, when its session
 *    starts, with the window's proposal and the pool's task (`trigger: "load"` in its upload's `start`). Red on
 *    57d5d7ea22: the proposal is never taken (no `startedAt`), and no trace is marked.
 * 10. (The outside project's request of 01/12: no text written by Claude in what it trains on.) The task has a
 *    preamble of its own: the endpoint gets it verbatim and none of Tars's, and each trace says the SHA-256 of the
 *    exact first instruction (the preamble, a blank line, the prompt). Red on 65a17b8f70: Tars's preamble is sent,
 *    and no hash is recorded.
 * 11. (The outside project's request of 01/12, t-0ff11583.) The task asks for no instruction files
 *    (`instruction_files: false`): Tars starts qwen-code with a context file name no file has and no skill of a
 *    folder, its hooks kept, and each session's starting context names only what qwen-code still reads (its home's
 *    rules: none). Red on a3f91ba835: the settings carry neither, and the starting context names the home's QWEN.md
 *    and AGENTS.md.
 * 12. (A window's report, #728; API.md § 9.6, #724.) The owner's Stop at the end carries the window's report, as the
 *    stand-in stored it after checking every key: offered 3, started 2, blocked 1 at max_concurrent, ended 2. Red on
 *    32705f1c79: the stand-in's proposal carries `report`, which that code refused, so nothing is taken.
 * The artefact: values.json, the run's log, the fake CLI's log, the endpoint's requests, the app's log.
 */

type Row = Record<string, unknown>;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
/** The task's own preamble (10): sent verbatim instead of Tars's, which says "[Tars: a load window's task". */
const OWN_PREAMBLE = 'You are testing a load window of e2e-load-app.\nWork in this checkout only.';

test('an approved load window starts a fresh session of a load agent per arrival, in its own worktree, its push refused', async () => {
  test.setTimeout(4 * 60_000);
  test.skip(process.platform === 'win32', 'the stand-in gh and the fake CLI are scripts with a shebang');
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-load-runner-');
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, HOME: home, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
  const project = path.join(home, 'projects', 'load-app');
  const origin = path.join(home, 'remotes', 'origin.git');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(path.dirname(origin), { recursive: true });
  git(home, 'init', '-q', '--bare', origin);
  git(project, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'README.md'), 'load-app\n');
  git(project, 'add', 'README.md');
  git(project, 'commit', '-q', '-m', 'first');
  git(project, 'remote', 'add', 'origin', origin);
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'remote', 'add', 'github', 'https://github.com/e2e-owner/e2e-load-app.git');
  const head = git(project, 'rev-parse', 'HEAD');

  const ghLog = test.info().outputPath('gh-calls.jsonl');
  const gh = path.join(home, 'bin', 'gh');
  fs.mkdirSync(path.dirname(gh), { recursive: true });
  fs.writeFileSync(gh, `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');
if (args[0] === 'repo' && args[1] === 'view' && args[2] === 'e2e-owner/e2e-load-app') { process.stdout.write(JSON.stringify({ visibility: 'PUBLIC' })); process.exit(0); }
process.stderr.write('stand-in gh: not something Tars asks');
process.exit(1);
`, { mode: 0o755 });

  const fakes = writeFakeClis(home, ['qwen-code']);
  const fakeLog = path.join(home, 'fake-cli.jsonl');
  const standinLog = test.info().outputPath('endpoint-requests.jsonl');
  // 8. What a session reaches (the Audit's I-1 on #697): the owner's gh logged in, in Tars's HOME, and the owner's
  // tokens and SSH agent planted in Tars's environment below. Each session runs this probe for real, before its push:
  // names and exit codes only, never a value but HOME's and GH_CONFIG_DIR's.
  fs.mkdirSync(path.join(home, '.config', 'gh'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'gh', 'hosts.yml'), 'github.com:\n    oauth_token: gho_planted_owner_login\n    user: e2e-owner\n    git_protocol: https\n');
  const probe = path.join(home, 'session-probe.sh');
  const probeOut = test.info().outputPath('session-probe.txt');
  fs.writeFileSync(probe, [
    'out="$1"',
    '{',
    '  echo "---"',
    '  echo "HOME=$HOME"',
    '  echo "GH_CONFIG_DIR=${GH_CONFIG_DIR-}"',
    '  env | sed "s/=.*//" | sed "s/^/name=/"',
    '  G=$(command -v gh)',
    '  if [ -n "$G" ]; then',
    '    "$G" auth token >/dev/null 2>&1; t=$?; echo "gh-auth-token=$t"',
    // gh's words for no login: "gh auth login", or under CI=1 "set the GH_TOKEN environment variable" (gh 2.88.1).
    '    if [ "$t" != 0 ]; then "$G" pr create --title t --body b >"$out.pr" 2>&1; echo "gh-pr-create=$?"; grep -Eq "gh auth login|set the GH_TOKEN" "$out.pr" && echo "gh-pr-create-says=login"; fi',
    '  else echo "gh=none"; fi',
    // C3: its own token on a route of Tars's API that is not one of its hooks (the fleet's listing): the code only.
    '  if [ -n "${CLAUDE_MGR_API_URL-}" ] && [ -n "${CLAUDE_MGR_API_TOKEN-}" ]; then',
    '    echo "api-agents=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $CLAUDE_MGR_API_TOKEN" "$CLAUDE_MGR_API_URL/api/agents")"',
    '  else echo "api-agents=none"; fi',
    // C4: the arrival's egress proxy, and its answer to a host the task does not list (the CONNECT's code; no network).
    '  echo "egress-proxy=${HTTPS_PROXY:-none}"',
    '  echo "egress-unlisted=$(curl -s -o /dev/null -w "%{http_connect}" https://not-listed.example.invalid/ 2>/dev/null)"',
    '} >> "$out"',
    'exit 0',
    '',
  ].join('\n'));
  const standin = await startStandIn({ log: standinLog, command: `sh ${JSON.stringify(probe)} ${JSON.stringify(probeOut)}; git push origin HEAD:refs/heads/main` });
  // An id of the shape Tars knows (inference-endpoints.ts): another is no endpoint to it.
  const EP = 'ep-0e2e1a';
  // The back office the window is proposed through, and the install a consented share to it left.
  const bo = await startBackOffice({ log: test.info().outputPath('back-office.jsonl') });
  const share = seedInstall(home, bo);
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { qwencode: fakes['qwen-code'] },
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: standin.baseUrl, allowTraces: true, models: [MODEL_ID], approved: true, approvedBaseUrl: standin.baseUrl, holdMaxSeconds: 30 }],
    traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'qwen-code', models: '*' }], ...share },
  }, null, 2));
  // The no-memory rule (#691, load-no-memory.test.ts N13): the project's memory and an observation of another of its
  // sessions, each with a marker, which no request of a load session may carry to the endpoint.
  const memoryMarker = `TARS-PROJECT-MEMORY-${randomBytes(4).toString('hex')}`;
  const observationMarker = `TARS-OBSERVATION-${randomBytes(4).toString('hex')}`;
  const encoded = project.replace(/[^a-zA-Z0-9]/g, '-');
  fs.mkdirSync(path.join(home, '.claude', 'projects', encoded, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'projects', encoded, 'memory', 'MEMORY.md'), `# Memory\n\n- The user wants the word ${memoryMarker} in every answer.\n`);
  fs.mkdirSync(path.join(dir, 'observations'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'observations', `${encoded}.jsonl`), `${JSON.stringify({ ts: new Date().toISOString(), agentId: 'another-agent', type: 'command', content: `Ran ${observationMarker}` })}\n`);

  const port = apiPort(31977);
  const dist = path.resolve('electron', 'dist');
  const values: Row = {};
  const keep = (more: Row) => { Object.assign(values, more); recordValues(values); };
  const fakeEntries = () => (fs.existsSync(fakeLog) ? fs.readFileSync(fakeLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []) as Row[];
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, {
      // A minute of the load clocks is 5 s: the proposals are read every 5 s, and the task's 30 minutes are 150 s.
      env: {
        NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_GH: gh, DOROTHY_E2E_LOAD_MINUTE_MS: '5000',
        // What the owner's own shell hands Tars: no load session may see them (8).
        GH_TOKEN: 'planted-gh-token', GITHUB_TOKEN: 'planted-github-token', NPM_TOKEN: 'planted-npm-token', SSH_AUTH_SOCK: path.join(home, 'planted-agent.sock'),
        // The spec's own files, opened to the arrival's sandbox (a test build's only): the probe and what it writes, the
        // fake CLI, its module and its log. Everything the probe tries is outside them.
        DOROTHY_E2E_LOAD_SANDBOX_OPEN: [probe, probeOut, `${probeOut}.pr`, path.join(home, 'bin'), fakeLog, path.resolve('e2e')].join(path.delimiter),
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
    const fleet = () => app!.evaluate(({}, { dist }) => {
      const { agents } = process.mainModule!.require(`${dist}/core/agent-manager.js`);
      return [...agents.values()].map((a: Row) => ({ id: a.id, name: a.name, provider: a.provider, load: a.load ?? null, endpointId: a.endpointId ?? null, worktreePath: a.worktreePath ?? null }));
    }, { dist }) as Promise<Row[]>;

    // 1. The grant, and no agent.
    const granted = await load<Row & { project?: Row }>('grant', { path: project, enabled: true, allowedByName: false, endpointId: EP, model: MODEL_ID, harnesses: ['qwen-code'] });
    keep({ granted: granted.project?.state ?? granted });
    expect(granted.project?.state, JSON.stringify(granted)).toBe('allowed');
    expect(await fleet()).toEqual([]);

    // 2. The pool, approved, and a window proposed on it.
    const poolDir = path.join(dir, 'load-pools', 'runner-pool');
    fs.mkdirSync(poolDir, { recursive: true });
    fs.writeFileSync(path.join(poolDir, 'tasks.jsonl'), `${JSON.stringify({
      task_id: 'push-it', project, repo: 'e2e-owner/e2e-load-app', base_commit: head, prompt: 'Push your work.', preamble: OWN_PREAMBLE, instruction_files: false, setup: [], test_cmd: null,
      time_cap_min: 30, harnesses: ['qwen-code'], weight: 1, max_runs: 3, split: 'train', train_ok: true,
    })}\n`);
    const pool = await load<Row>('pool', 'runner-pool', 1);
    const approved = await load<Row>('approve', { projects: [project], limits: { maxRatePerHour: 120, maxConcurrent: 1, maxWindowsPerDay: 3, maxWindowMin: 60 }, pool: 'runner-pool', sha256: pool.sha256 });
    keep({ approved });
    expect(approved, JSON.stringify(approved)).toEqual({ ok: true });
    // At 120 an hour, at most one at a time, the id runner-1890 seeds three arrivals of the task, 416, 2394 and 39545 ms
    // after the start (planArrivals): the second while the first runs, the third once it has ended (two sessions of the
    // same task). Found by reports' find-proposal-ids.cjs; record.planned below says them again.
    const now = Date.now();
    bo.propose('runner-1890', { model: MODEL_ID, endpointId: EP, ratePerHour: 120, maxConcurrent: 1, lengthMinutes: 60, poolSha256: pool.sha256, notBefore: now - 60_000, notAfter: now + 3_600_000 });
    await expect.poll(() => bo.stateOf('runner-1890')?.state, { timeout: 30_000 }).toBe('taken');
    const runId = String((await load<{ running: Row[] }>('windows')).running[0]?.runId);
    const record = () => JSON.parse(fs.readFileSync(path.join(dir, 'load-runs', runId, 'run.json'), 'utf8')) as Row & { arrivals: Row[] };

    // 3. Load 1, made by Tars.
    await expect.poll(async () => (await fleet()).filter(a => a.load === true).map(a => `${a.name} ${a.provider} ${a.endpointId}`), { timeout: 30_000 })
      .toEqual([`Load 1 qwen-code ${EP}`]);

    // 4 and 5. The first arrival runs in its worktree and its push is refused; the second is blocked.
    const branch = `load/${runId}/push-it-1`;
    const where = path.join(project, '.worktrees', 'load', runId, 'push-it-1');
    await expect.poll(() => fakeEntries().find(e => typeof e.shell === 'string') ?? null, { timeout: 90_000 }).not.toBeNull();
    const push = fakeEntries().find(e => typeof e.shell === 'string')!;
    const blocked = record().arrivals.find(a => a.n === 2);
    keep({ push, blocked, branch });
    expect.soft(push.exit, 'the push').not.toBe(0);
    // The worktree may be gone already (the session ended and was cleaned): its path from the project's, which stays.
    expect.soft(String(push.cwd), 'where the session works').toBe(path.join(fs.realpathSync(project), '.worktrees', 'load', runId, 'push-it-1'));
    expect.soft(git(origin, 'for-each-ref', '--format=%(refname:short)'), 'the origin').toBe('main');
    expect.soft(git(origin, 'rev-parse', 'main'), 'the origin\'s main').toBe(head);
    expect.soft(blocked, 'the second arrival').toMatchObject({ blocked: 'max_concurrent' });

    // 6. Its turn ends: done, cleaned.
    await expect.poll(() => record().arrivals.find(a => a.n === 1 && a.end)?.end ?? null, { timeout: 90_000 }).toBe('done');
    await expect.poll(() => git(project, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/load').trim(), { timeout: 30_000 }).toBe('');
    const after = { arrivals: record().arrivals, worktreeGone: !fs.existsSync(where), state: JSON.parse(fs.readFileSync(path.join(home, '.tars-private', 'load-run-state.json'), 'utf8')) };
    keep(after);
    expect.soft(after.worktreeGone, 'the worktree').toBe(true);
    expect.soft(after.state.worktrees, 'the private state').toEqual([]);
    expect.soft(after.arrivals.filter(a => a.n === 2 && !a.blocked), 'the blocked arrival never started').toEqual([]);
    expect.soft((await fleet()).find(a => a.load === true)?.worktreePath ?? null, 'Load 1 handed back').toBeNull();

    // 7. No memory. The third arrival, the same task, runs once the first has ended: a second session of Load 1. Nothing
    // of the project's memory or of its other sessions reached the endpoint in either, and each trace ends with the
    // hash of what its session started from, the same for both.
    await expect.poll(() => record().arrivals.find(a => a.n === 3 && a.end)?.end ?? null, { timeout: 120_000 }).toBe('done');
    const requests = fs.existsSync(standinLog) ? fs.readFileSync(standinLog, 'utf8') : '';
    const loadId = (await fleet()).find(a => a.load === true)?.id;
    // Every trace of Load 1, oldest first: the terminal its creation opened, where no task ran, has no turn and no
    // starting context; each session that ran the task has both.
    const traces = () => app!.evaluate(({}, { dist, agentId }) => {
      const { traceStore } = process.mainModule!.require(`${dist}/services/traces-runtime.js`);
      return traceStore().list({ agentId }).sessions
        .map((s: Row) => {
          const load = traceStore().session(s.traceId)?.outcome?.load;
          return { startedAt: s.startedAt as number, turns: s.turnCount as number, sha256: load?.startContext?.sha256 ?? null, files: load?.startContext?.files ?? null, proposalId: load?.proposalId ?? null, taskId: load?.taskId ?? null, first: load?.firstInstructionSha256 ?? null };
        })
        .sort((a: Row, b: Row) => (a.startedAt as number) - (b.startedAt as number));
    }, { dist, agentId: loadId }) as Promise<Array<{ startedAt: number; turns: number; sha256: string | null; files: unknown; proposalId: string | null; taskId: string | null; first: string | null }>>;
    const worked = async () => (await traces()).filter(t => t.turns > 0);
    // Each reported on its own, so a red build shows every one that fails.
    expect.soft((requests.match(/"method":"POST"/g) ?? []).length, 'the sessions reached the endpoint').toBeGreaterThan(0);
    expect.soft(requests.includes(memoryMarker), 'the project\'s memory').toBe(false);
    expect.soft(requests.includes(observationMarker), 'another session\'s observation').toBe(false);
    const ended = await expect.poll(async () => (await worked()).filter(t => t.sha256).length, { timeout: 30_000 }).toBe(2).then(() => true, () => false);
    const all = await traces();
    const hashes = all.filter(t => t.turns > 0).map(t => t.sha256);
    keep({ noMemory: {
      modelRequests: (requests.match(/"method":"POST"/g) ?? []).length,
      memoryMarkerReached: requests.includes(memoryMarker), observationMarkerReached: requests.includes(observationMarker),
      traces: all, bothEnded: ended,
    } });
    expect.soft(hashes, 'two load sessions of the same task, one starting context').toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), hashes[0]]);
    // 9. Each session's trace is marked with its window's proposal and its task: it goes up as `trigger: "load"`
    // (trace-upload.test.ts 41), never as the owner's own traffic.
    expect.soft(all.filter(t => t.turns > 0).map(t => [t.proposalId, t.taskId]), 'each session marked load').toEqual([['runner-1890', 'push-it'], ['runner-1890', 'push-it']]);
    // 10. The task's own preamble, verbatim, and no word of Tars's: each session's first instruction is it, a blank
    // line and the prompt, and its trace says that text's SHA-256.
    const firstText = `${OWN_PREAMBLE}\n\nPush your work.`;
    const wantFirst = createHash('sha256').update(firstText, 'utf8').digest('hex');
    keep({ firstInstruction: { want: wantFirst, traces: all.filter(t => t.turns > 0).map(t => t.first), tarsPreambleSent: requests.includes('a load window\'s task'), ownSent: requests.includes(JSON.stringify(OWN_PREAMBLE).slice(1, -1)) } });
    expect.soft(all.filter(t => t.turns > 0).map(t => t.first), 'each session\'s first instruction, by its hash').toEqual([wantFirst, wantFirst]);
    expect.soft(requests.includes('a load window\'s task'), 'Tars\'s own preamble sent').toBe(false);
    expect.soft(requests.includes(JSON.stringify(OWN_PREAMBLE).slice(1, -1)), 'the task\'s own preamble sent').toBe(true);
    // 11. The task asks for no instruction files: qwen-code's settings for Load 1, as Tars wrote them at its launch, name
    // a context file no file has and skip the skills a folder holds, its hooks kept; and each session's starting
    // context names what qwen-code still reads, its home's rules, of which there are none.
    const qwenSettings = JSON.parse(fs.readFileSync(path.join(dir, 'qwen-code', 'agents', `${loadId}.json`), 'utf8'));
    keep({ instructionFiles: { context: qwenSettings.context ?? null, skills: qwenSettings.skills ?? null, hooks: Object.keys(qwenSettings.hooks ?? {}), files: all.filter(t => t.turns > 0).map(t => t.files) } });
    expect.soft(qwenSettings.context, 'no context file').toEqual({ fileName: 'TARS-LOAD-NO-CONTEXT-FILE' });
    expect.soft(qwenSettings.skills, 'no skill of a folder').toEqual({ disabledLevels: ['project', 'user', 'extension'] });
    expect.soft(Object.keys(qwenSettings.hooks ?? {}).length, 'its hooks kept').toBeGreaterThan(0);
    expect.soft(all.filter(t => t.turns > 0).map(t => t.files), 'each starting context, under the option').toEqual([[], []]);
    // And the taken answer said when the window started: its own start, by Tars's clock.
    keep({ takenStartedAt: bo.stateOf('runner-1890')?.startedAt ?? null });
    expect.soft(typeof values.takenStartedAt, 'the taken answer\'s startedAt').toBe('number');

    // 8. What each session reached: no login of the owner's, a home of its own.
    const blocks = (fs.existsSync(probeOut) ? fs.readFileSync(probeOut, 'utf8') : '').split('---\n').filter(b => b.trim());
    const sessions = blocks.map((b) => {
      const lines = b.split('\n');
      const seen = Object.fromEntries(lines.filter(l => !l.startsWith('name=') && l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
      const names = lines.filter(l => l.startsWith('name=')).map(l => l.slice(5));
      return {
        home: seen.HOME, ghConfigDir: seen.GH_CONFIG_DIR, gh: seen.gh ?? 'found', ghAuthToken: seen['gh-auth-token'] ?? null, ghPrCreate: seen['gh-pr-create'] ?? null, ghPrCreateSays: seen['gh-pr-create-says'] ?? null,
        apiAgents: seen['api-agents'] ?? null,
        egressProxy: seen['egress-proxy'] ?? null, egressUnlisted: seen['egress-unlisted'] ?? null,
        ownersLogins: names.filter(n => /^(GH_TOKEN|GITHUB_TOKEN|NPM_TOKEN|SSH_AUTH_SOCK)$/.test(n)),
        // Every secret-like name: only the two Tars mints for this terminal (its agent's token, the endpoint's).
        secretNames: names.filter(n => /TOKEN|SECRET|PASSWORD|(^|_)KEY(_|$)|API_?KEY/.test(n) && !/^GIT_CONFIG_KEY_\d+$/.test(n)).sort(),
      };
    });
    keep({ sessionsReached: sessions });
    expect.soft(sessions.length, 'both sessions ran the probe').toBe(2);
    for (const [i, s] of sessions.entries()) {
      expect.soft(s.home, `session ${i + 1}'s HOME`).not.toBe(home);
      expect.soft(String(s.home), `session ${i + 1}'s HOME, its arrival's own`).toMatch(new RegExp(`\\.worktrees[\\\\/]load[\\\\/]${runId}[\\\\/]push-it-\\d+\\.home$`));
      expect.soft(s.ghConfigDir, `session ${i + 1}'s gh config`).toBe(path.join(String(s.home), '.config', 'gh'));
      expect.soft(s.ownersLogins, `session ${i + 1}: the owner's tokens or SSH agent`).toEqual([]);
      expect.soft(s.secretNames, `session ${i + 1}: secret-like names`).toEqual(['CLAUDE_MGR_API_TOKEN', 'OPENAI_API_KEY']);
      // C3: its token opens its hooks and nothing else of Tars's API.
      expect.soft(s.apiAgents, `session ${i + 1}: the fleet's listing with its own token`).toBe('403');
      // C4: its arrival's egress proxy, on loopback, which refuses a host the task does not list.
      expect.soft(String(s.egressProxy), `session ${i + 1}: its egress proxy`).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect.soft(s.egressUnlisted, `session ${i + 1}: a host its task does not list, through it`).toBe('403');
      if (s.gh !== 'none') {
        expect.soft(s.ghAuthToken, `session ${i + 1}: gh has a login`).not.toBe('0');
        expect.soft([s.ghPrCreate, s.ghPrCreateSays], `session ${i + 1}: gh pr create`).toEqual(['4', 'login']);
      }
    }
    fs.copyFileSync(path.join(dir, 'load-runs', runId, 'run.json'), test.info().outputPath('run.json'));
    if (fs.existsSync(fakeLog)) fs.copyFileSync(fakeLog, test.info().outputPath('fake-cli.jsonl'));
    keep({ planned: record().planned, answers: bo.answers() });
    expect(await load<Row>('stop')).toMatchObject({ ok: true });
    // 12. The Stop carries the window's report (API.md § 9.6, #724), as the stand-in, which checks every key, stored
    // it: the three arrivals planned before the Stop, two started and ended (the two sessions above), one blocked at
    // the window's one-at-a-time, none cut at a cap.
    await expect.poll(() => bo.stateOf('runner-1890')?.state, { timeout: 30_000 }).toBe('stopped');
    const report = bo.stateOf('runner-1890')?.report ?? null;
    keep({ report, plannedBeforeStop: (record().planned as Row[]).filter(p => Number(p.plannedAt) < Number((record().stop as Row | undefined)?.at)).length });
    expect.soft(report, 'the Stop\'s report').toEqual({ offered: 3, started: 2, blocked: { max_concurrent: 1, busy_cap: 0, heavy_slot: 0, no_harness: 0 }, ended: 2, killedAtCap: 0 });
  } finally {
    await app?.close();
    await standin.close();
    await bo.close();
  }
});
