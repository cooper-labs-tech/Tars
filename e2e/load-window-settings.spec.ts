import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { startBackOffice, seedInstall } from './stand-in-back-office.mjs';

/**
 * Settings, Load windows, and the banner of a window running (#714): the owner's standing approval given, saved and
 * withdrawn in the window, clicked. Tars-Frontend's probe of 01/12 (t-561d20e3), written before the TSX and red on
 * #705's head, made a spec of the repo by QA. Seeded as load-window-approval.spec.ts seeds it: a public and a private
 * git project, a stand-in gh answering their visibility, the stand-in back office with the install a consent left, an
 * approved endpoint, a pool of two tasks. The public project's grant is given through the window's channel (setup,
 * not under test); everything after is clicked.
 *
 * How it can fail, written before the TSX:
 *  1. Settings has no Load windows section.
 *  2. It claims more than is enforced: the line of what a load window may do is not the one the Audit's read of
 *     #705's hardening allows (01/12: no logins handed, git push blocked by default, and what a session can still
 *     reach), it still says "They can't push.", or "open PRs" is said. The line changes with what is enforced: once
 *     load windows run in a sandbox, this sentence changes with it.
 *  3. The private project can be switched on, or the public one cannot; the pool or its sha256 is not shown; a limit is
 *     missing; Approve is missing before any approval.
 *  4. Approve does not set the approval main keeps (the project, the limits typed, the pool's sha256 as written).
 *  5. Once approved: no Save, no Withdraw, or no "today 0 of 3 windows".
 *  6. A window the back office proposes within the approval starts, and no banner says "Load window running" with its
 *     project, tasks and end, or the banner has no Stop; the proposal refused past the rate is not listed with its code.
 *  7. The banner's Stop does not end the window, or the banner stays.
 *  8. Withdraw does not withdraw, or Approve does not come back.
 *  9. Any uncaught page error.
 * Red on #705's head (no section). The artefact: the four screenshots, values.json (each step as the window showed it),
 * the back office's log, the app's log.
 */

type Row = Record<string, unknown>;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const LINE = 'Tars hands them none of your logins and blocks git push by default. They run as you, so a session that sets out to can still reach your files, your keys and the network.';

test('Settings approves load windows once, a banner shows the window running with its Stop, and Withdraw takes the approval back', async () => {
  test.setTimeout(3 * 60_000);
  // The stand-in gh is a script with a shebang, which execFile cannot run on Windows (as in load-window-approval).
  test.skip(process.platform === 'win32', 'the stand-in gh is a script with a shebang');
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-load-settings-');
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
  const gh = path.join(home, 'bin', 'gh');
  fs.mkdirSync(path.dirname(gh), { recursive: true });
  fs.writeFileSync(gh, `#!${process.execPath}
const args = process.argv.slice(2);
const vis = { 'e2e-owner/e2e-public-app': 'PUBLIC', 'e2e-owner/e2e-private-app': 'PRIVATE' }[args[2]];
if (args[0] === 'repo' && args[1] === 'view' && vis) { process.stdout.write(JSON.stringify({ visibility: vis })); process.exit(0); }
process.exit(1);
`, { mode: 0o755 });
  const bo = await startBackOffice({ log: test.info().outputPath('back-office.jsonl') });
  const share = seedInstall(home, bo);
  const EP = 'ep-0e2ec3';
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([pub.path, priv.path]));
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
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
  fs.mkdirSync(poolDir, { recursive: true });
  const tasksFile = path.join(poolDir, 'tasks.jsonl');
  fs.writeFileSync(tasksFile, [task({ task_id: 'pub-1' }), task({ task_id: 'pub-2', split: 'eval', train_ok: false })].join('\n') + '\n');

  const values: Row = { pageErrors: [] as string[] };
  const keep = (more: Row) => { Object.assign(values, more); recordValues(values); };
  const until = async <T>(fn: () => Promise<T> | T, ms = 30_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise(r => setTimeout(r, 300)); }
  };
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, {
      // A minute of the load clocks is a second here: the proposals are read every second.
      env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31978), DOROTHY_E2E: '1', DOROTHY_E2E_GH: gh, DOROTHY_E2E_LOAD_MINUTE_MS: '1000' },
    });
    const appLog = test.info().outputPath('app.log');
    app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
    app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
    const page: Page = await app.firstWindow();
    page.on('pageerror', e => (values.pageErrors as string[]).push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    const shot = (n: string) => page.screenshot({ path: test.info().outputPath(`${n}.png`) });
    const load = <T>(name: string, ...args: unknown[]) =>
      page.evaluate(async ({ name, args }) => {
        try { return await ((window as unknown as Api).electronAPI.load[name])(...args); } catch (err) { return { thrown: String(err) }; }
      }, { name, args }) as Promise<T>;
    await page.waitForFunction(() => !!(window as unknown as Api).electronAPI?.load, null, { timeout: 60_000 });
    const granted = await load<Row & { project?: Row }>('grant', { path: pub.path, enabled: true, allowedByName: false, endpointId: EP, model: 'open-coder-1', harnesses: ['codex', 'qwen-code'] });
    keep({ granted: { ok: granted?.ok, state: granted?.project?.state } });
    expect(granted?.project?.state, 'the public project granted (setup)').toBe('allowed');

    // 1.
    await page.goto(`${DEV_URL}/settings`, { waitUntil: 'domcontentloaded' });
    await page.getByText('AI & Providers', { exact: true }).first().click({ timeout: 60_000 });
    const opened = await page.getByText('Load windows', { exact: true }).first().click({ timeout: 15_000 }).then(() => true, () => false);
    keep({ opened });
    expect(opened, '1: Settings has a Load windows section').toBe(true);
    const section = page.locator('[data-load-windows]');
    await section.waitFor({ timeout: 30_000 });
    await expect(section.getByRole('button', { name: 'Approve', exact: true })).toBeVisible({ timeout: 30_000 });
    await shot('1-not-approved');

    // 2.
    const text = await section.innerText();
    expect.soft(text, '2: the line of what a load window may do').toContain(LINE);
    expect.soft(text, '2: no claim that they cannot push').not.toContain("They can't push.");
    expect.soft(text, '2: nothing said of PRs').not.toMatch(/open PRs/i);

    // 3.
    const sw = (name: string) => section.locator(`[data-load-project="${name}"]`).getByRole('switch');
    const switches = { public: await sw('public-app').isDisabled(), private: await sw('private-app').isDisabled() };
    const pool = await load<Row>('pool', 'e2e-pool');
    const limits: Record<string, number> = {};
    for (const l of ['Tasks per hour', 'At once', 'Windows per day', 'Longest window, in minutes']) limits[l] = await section.getByLabel(l, { exact: true }).count();
    const shown = { pool: text.includes('e2e-pool'), sha: text.includes(String(pool?.sha256).slice(0, 12)) };
    keep({ before: { disabled: switches, limits, shown } });
    expect.soft(switches, '3: the public project can be switched on, the private one cannot').toEqual({ public: false, private: true });
    expect.soft(shown, '3: the pool and its sha256 shown').toEqual({ pool: true, sha: true });
    expect.soft(Object.values(limits), '3: each limit once').toEqual([1, 1, 1, 1]);

    // 4.
    await sw('public-app').click();
    for (const [l, v] of [['Tasks per hour', 12], ['At once', 4], ['Windows per day', 3], ['Longest window, in minutes', 90]] as const) {
      await section.getByLabel(l, { exact: true }).fill(String(v));
    }
    await section.getByRole('button', { name: 'Approve', exact: true }).click();
    const approved = await until(async () => (await load<{ approval?: Row & { projects?: Row[]; pool?: Row } }>('approval'))?.approval);
    keep({ approved: approved ?? null });
    expect.soft(approved?.projects?.map(x => x.path), '4: the approval\'s project').toEqual([pub.path]);
    expect.soft(approved?.limits, '4: the limits typed').toEqual({ maxRatePerHour: 12, maxConcurrent: 4, maxWindowsPerDay: 3, maxWindowMin: 90 });
    expect.soft(approved?.pool, '4: the pool as written').toMatchObject({ name: 'e2e-pool', sha256: sha(fs.readFileSync(tasksFile)) });

    // 5.
    await expect(section.getByRole('button', { name: 'Withdraw', exact: true })).toBeVisible({ timeout: 10_000 });
    await shot('2-approved');
    const after = {
      save: await section.getByRole('button', { name: 'Save', exact: true }).count(),
      withdraw: await section.getByRole('button', { name: 'Withdraw', exact: true }).count(),
      today: (await section.innerText()).includes('today 0 of 3 windows'),
    };
    keep({ after });
    expect.soft(after, '5: Save, Withdraw and "today 0 of 3 windows"').toEqual({ save: 1, withdraw: 1, today: true });

    // 6.
    const now = Date.now();
    const fields = { model: 'open-coder-1', endpointId: EP, maxConcurrent: 2, lengthMinutes: 60, poolSha256: approved?.pool?.sha256, notBefore: now - 60_000, notAfter: now + 3_600_000 };
    bo.propose('w-over', { ...fields, ratePerHour: 13 });
    await until(() => bo.stateOf('w-over')?.state === 'refused');
    bo.propose('w-ok', { ...fields, ratePerHour: 12 });
    await until(() => bo.stateOf('w-ok')?.state === 'taken');
    const banner = page.locator('[data-load-banner]');
    await expect(banner, '6: the banner of a window running').toBeVisible({ timeout: 20_000 });
    await expect(section.locator('[data-load-refused]'), '6: the refused proposal listed with its code').toContainText('rate_over', { timeout: 10_000 });
    await shot('3-window-running');
    const bannerText = await banner.innerText();
    keep({ window: { proposals: { over: bo.stateOf('w-over')?.state, ok: bo.stateOf('w-ok')?.state }, bannerText, refused: await section.locator('[data-load-refused]').innerText() } });
    expect.soft(bannerText, '6: the banner says the window runs').toMatch(/Load window running/);
    expect.soft(bannerText, '6: its project, tasks and end').toMatch(/1 project[\s\S]*task[\s\S]*ends \d\d:\d\d/);
    expect.soft(await banner.getByRole('button', { name: 'Stop', exact: true }).count(), '6: the banner\'s Stop').toBe(1);

    // 7.
    await banner.getByRole('button', { name: 'Stop', exact: true }).click();
    const ended = await until(async () => ((await load<{ running?: unknown[] }>('windows'))?.running ?? [1]).length === 0);
    await expect(banner, '7: the banner gone after the Stop').toHaveCount(0, { timeout: 10_000 });
    keep({ stopped: { ended, ok: bo.stateOf('w-ok')?.state } });
    expect.soft(ended, '7: the Stop ended the window').toBe(true);

    // 8.
    await section.getByRole('button', { name: 'Withdraw', exact: true }).click();
    const withdrawn = await until(async () => (await load<{ approval?: Row }>('approval'))?.approval?.withdrawnAt);
    await expect(section.getByRole('button', { name: 'Approve', exact: true }), '8: Approve back after the withdrawal').toBeVisible({ timeout: 10_000 });
    await shot('4-withdrawn');
    keep({ withdrawn: withdrawn ?? null });
    expect.soft(withdrawn, '8: the approval withdrawn').toBeTruthy();

    // 9.
    expect(values.pageErrors, '9: no uncaught page error').toEqual([]);
  } finally {
    keep({ backOffice: bo.answers?.() ?? null });
    await app?.close().catch(() => {});
    await bo.close().catch(() => {});
  }
});
