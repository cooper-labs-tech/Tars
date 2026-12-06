import { test, expect, _electron as electron, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { FakePhone, actPrompt } from './fake-phone.mjs';
import { startFakeRelay } from '../__tests__/fixtures/fake-tars-relay';

/**
 * What a paired phone does (reports/mobile/PLAN.md section 6, PR 4; the Audit's M5 and S13 on the plan, S2 on #750's
 * 3c). The real app on a sandbox HOME; the window's side through its IPC; the phone's side through `e2e/fake-phone.mjs`,
 * written apart from Tars's code. Every act is signed by the phone's act key, and the prompt each signature would show
 * is kept.
 *
 * Asserted, allow once or decline (step 4a):
 * 1. an agent (a stand-in of claude with the state mod) asks Tars about five calls in turn, each held for the window:
 *    - the first is allowed once from the phone, which reads it (`GET /asks`) and names it by its call and handle; the
 *      agent gets the allow, from `phone "Phone A"`;
 *    - the second: an allow signed by the read key is refused (403, signed) and the ask stays held; then it is declined
 *      with a reason, and the agent gets the refusal with the reason, on one line;
 *    - the third is replaced by a fourth before the phone answers: the phone's allow of the third is 409 and the fourth
 *      stays held (M5); the window declines the fourth first, and the phone's allow of it is then 409 (S13);
 *    - the fifth holds a character that does not show: the phone reads it marked `hidden`, its allow is refused (403,
 *      saying why), its decline taken;
 *    - the sixth, a command with a timeout, has a subject longer than a phone shows of it: read `cut`, its allow
 *      refused (403, saying why), its decline taken (the orchestrator's decision of 2026-12-04);
 *    permissions.log names the phone for its four answers; each act's prompt names its act and the agent first.
 *    Each part's assertions come as soon as it is done, and values.json is written before them.
 *
 * Asserted, a question (step 4b):
 * 2. an orchestrator (a stand-in that keeps every byte Tars types into it) asks the owner two questions (`/api/user/ask`
 *    with its own token), each sent to the stand-in relay and read by the phone (`GET /questions`):
 *    - before them, a question whose choice's label holds a zero width character, and one whose label holds tag
 *      characters, are refused where they are asked (400, saying why), so neither is opened (the Audit's M1 on #753);
 *    - the first has two choices: a choice out of range, words past 4,096 characters, and neither given are each
 *      refused (400, signed) with the question still open (N6); then the phone answers it by its second choice, and the
 *      stand-in receives "Message from the user via phone: " and "Choice 2: Prod"; the owner's late reply on the relay
 *      is told the question was already answered, and nothing more is typed (S13);
 *    - the second is answered on the relay first: the stand-in receives it after "Message from the user via Telegram: ",
 *      and the phone's answer is then 409 (signed, `answered`) with nothing typed (S13).
 * Asserted, a message (step 4c):
 * 3. a phone paired to read and write sends messages to Main, whose runner is an orchestrator (a stand-in that keeps
 *    what Tars types into it and each command line it is started with) working in its own mode, `plan`:
 *    - the first is typed under "Message from the user via phone: " (200, `typed`); a second, straight after, waits
 *      behind it (200, `queued`), then goes in after it;
 *    - empty words and words past 4,096 characters are refused (400), a thread Tars does not have is 404, and a message
 *      signed by the read key 403, each signed, and none typed;
 *    - one to the project, by the key the phone read in its state, goes to its inbox, Main;
 *    - while the orchestrator waits on a permission, a message is refused as the agent's state (409, the reason says
 *      to answer it first), as the window refuses it, and nothing is typed (the Audit's S1 on 4c);
 *    - stopped in the window, the orchestrator is started by the next message (200, `started`) on its own
 *      conversation (`--resume` with its session) and in its own mode (`--permission-mode plan`), the message under
 *      the phone's line; a chat with no agent yet is refused one (409, S9); the fleet is the one agent before and after;
 *    - each act's prompt names the act, then the agent or the project, then the words.
 * Asserted, a project's Main when its orchestrator is named (the orchestrator's call of 2026-12-05):
 * 4. a project whose only agent is a worker has no chat; named its orchestrator from the window after the launch, it
 *    has its Main at once, read in the main process before the window lists the chats again: chat 1, its runner the
 *    new orchestrator, the inbox; a phone's message to the project, by the key its state gives, then starts that
 *    orchestrator with it, under the phone's line (200, `started`).
 * Asserted, a reply to an item of the owner's inbox (PR 4, step 4d; S13):
 * 5. the inbox holds a message the project's orchestrator sent the owner and a Sentry go-ahead already decided on
 *    Telegram (archived), as Tars keeps them in ~/.tars-private; the phone lists them, and never reads where a reply
 *    goes; its reply to the message starts that orchestrator with it, under the phone's line and under what it answers
 *    (200, `started`); its "oui" to the go-ahead is 409, saying it was archived, and the go-aheads' list is unchanged.
 * The artefact: values.json (every status, decision and prompt), the app's trace with E2E_TRACE=on.
 * Red before the code: the door has no act route, so every act is a bare 404 (4a); no route answers a question (4b);
 * no route takes a message (4c). Before the Audit's S1 on 4c, a message to an agent waiting on a permission was a 503.
 * Before Main was made at the naming, the project had no chat until a window listed them, and the phone's message was
 * a 503, "not loaded yet". Before 4d, no route takes a reply: a bare 404 for both.
 */

type Started = { ok: true; code: string; display: string; qr: string } | { ok: false; why: string };
const mobile = (page: Page, name: string, ...args: unknown[]) =>
  page.evaluate(([n, a]) => {
    const api = (window as unknown as { electronAPI: { mobile: Record<string, (...x: unknown[]) => Promise<unknown>> } }).electronAPI.mobile;
    return api[n as string](...(a as unknown[]));
  }, [name, args] as const);

function sandbox(prefix: string, base: number) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false }));
  const port = apiPort(base);
  const values: Record<string, unknown> = { home, port };
  return {
    home, port, url: `http://127.0.0.1:${port}`,
    keep: (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); },
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_PAIR_WINDOW_MS: '8000' },
  };
}

async function launch(sb: ReturnType<typeof sandbox>) {
  const app = await launchSandboxed(electron, sb.home, { env: sb.env });
  const page = await app.firstWindow();
  await page.goto(`${DEV_URL}/settings`, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => fetch(`${sb.url}/api/health`).then((r) => r.status).catch(() => 0), { timeout: 60_000 }).toBe(200);
  return { app, page };
}

/** A phone paired with these rights, through the window, as the owner approves it. */
async function pair(page: Page, p: FakePhone, rights: string[]) {
  const s = await mobile(page, 'pairStart', rights) as Started;
  if (!s.ok) throw new Error(`pairing did not start: ${s.why}`);
  await p.commit(s.display, { k: new URL(s.qr.replace('tars://', 'https://')).searchParams.get('k') ?? undefined });
  await p.reveal();
  const shown = ((await mobile(page, 'pairStatus')) as { pending?: { comparison: string } }).pending?.comparison ?? '';
  const approved = await mobile(page, 'pairApprove', shown) as { ok: boolean; why?: string };
  if (!approved.ok) throw new Error(`pairing was not approved: ${approved.why}`);
  await p.waitForDecision();
  if (!p.deviceId) throw new Error('the phone was not paired');
}

/** Tars's first minute refuses every proof (L2 of #747): wait until this phone is answered. */
async function pastFirstMinute(p: FakePhone) {
  await expect.poll(async () => (await p.request('GET', '/api/mobile/v1/state')).status, { timeout: 120_000, intervals: [2_000] }).not.toBe(401);
}

const ZW = String.fromCodePoint(0x200b);
/** The calls the stand-in asks about, in turn; `overlap` asks the next one without waiting for this one's answer. */
const CALLS = [
  { id: 'toolu_a', command: 'npm test' },
  { id: 'toolu_b', command: 'npm run lint' },
  { id: 'toolu_c', command: 'npm run build', overlap: true },
  { id: 'toolu_d', command: 'npm run release' },
  { id: 'toolu_e', command: `npm test${ZW}` },
  // With a timeout, its subject is more than the command, and past what a phone shows of it (500 characters). A field
  // past 2,000 would never reach the phone: Tars sends that call to the terminal's dialog.
  { id: 'toolu_f', command: `npm run e2e -- ${'--grep case '.repeat(50)}`, timeout: '600000' },
];

/**
 * A stand-in of an agent's claude with the state mod: it registers its session, then asks Tars about each call once the
 * spec writes `go-<i>`, as the mod's tool.check does (asking again while Tars answers `pending`), and writes what it got
 * to `answer-<i>.json`.
 */
function asker(home: string): string {
  return writeNodeCli(path.join(home, 'asker.cjs'), [
    "const fs = require('fs'); const path = require('path'); const crypto = require('crypto');",
    "if (process.argv.includes('--version')) { console.log('2.1.289 (Claude Code)'); process.exit(0); }",
    "const session = crypto.randomUUID();",
    `const HOME = ${JSON.stringify(home)};`,
    `const CALLS = ${JSON.stringify(CALLS)};`,
    "const api = (route, body) => fetch(process.env.CLAUDE_MGR_API_URL + route, {",
    "  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN },",
    "  body: JSON.stringify(body),",
    "}).then(r => r.json());",
    "const hook = (route, body) => api(route, { agent_id: process.env.CLAUDE_AGENT_ID, session_id: session, ...body });",
    "const pause = ms => new Promise(r => setTimeout(r, ms));",
    "(async () => {",
    "  process.stdout.write('asker ready\\r\\n');",
    "  await hook('/api/hooks/status', { status: 'idle', source: 'startup' });",
    "  while (!fs.existsSync(path.join(HOME, 'go-0'))) await pause(100);",
    "  await hook('/api/hooks/status', { status: 'running', event: 'UserPromptSubmit', current_task: 'Ship the release' });",
    "  for (let i = 0; i < CALLS.length; i++) {",
    "    while (!fs.existsSync(path.join(HOME, 'go-' + i))) await pause(100);",
    "    const c = CALLS[i];",
    "    const asking = (async () => {",
    "      let answer;",
    "      const input = c.timeout ? { command: c.command, timeout: c.timeout } : { command: c.command };",
    "      do answer = await hook('/api/hooks/permission', { tool: 'Bash', input, tool_use_id: c.id });",
    "      while (answer.decision === 'pending');",
    "      fs.writeFileSync(path.join(HOME, 'answer-' + i + '.json'), JSON.stringify(answer));",
    "    })();",
    "    if (!c.overlap) await asking;",
    "  }",
    "})();",
    "process.stdin.resume();",
    '',
  ].join('\n'));
}

/**
 * A stand-in of an orchestrator's claude: it keeps every byte Tars types into it, as its terminal gets them, writes
 * the token Tars gave its terminal, which the spec asks the owner with (`/api/user/ask` takes a terminal's own), and
 * adds the command line each start of it was given to `argv.txt`, one JSON line each.
 */
function recorder(home: string): string {
  return writeNodeCli(path.join(home, 'recorder.cjs'), [
    "if (process.argv.includes('--version')) { console.log('2.1.289 (Claude Code)'); process.exit(0); }",
    `require('fs').appendFileSync(${JSON.stringify(path.join(home, 'argv.txt'))}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    `require('fs').writeFileSync(${JSON.stringify(path.join(home, 'token.txt'))}, process.env.CLAUDE_MGR_API_TOKEN || '');`,
    "if (process.stdin.isTTY) process.stdin.setRawMode(true);",
    `process.stdin.on('data', d => require('fs').appendFileSync(${JSON.stringify(path.join(home, 'received.txt'))}, d));`,
    "process.stdout.write('recorder ready\\r\\n');",
    '',
  ].join('\n'));
}

type Api = { electronAPI: {
  agent: {
    start(p: { id: string; prompt: string }): Promise<unknown>;
    stop(id: string): Promise<unknown>;
    list(): Promise<Array<{ id: string; cliRunning?: boolean }>>;
    update(p: { id: string; role?: 'orchestrator' | 'worker' }): Promise<{ success: boolean; error?: string }>;
  };
  chat: { create(p: { projectPath: string; title?: string }): Promise<{ id?: string }> };
  appSettings: { save(s: unknown): Promise<unknown> };
  hermes: { relayStatus(): Promise<{ state: string }> };
} };

test('a phone allows once or declines the ask held for an agent, and only the one it read', async () => {
  test.setTimeout(300_000);
  const sb = sandbox('dorothy-e2e-mobile-act-asks-', 31601);
  const project = path.join(sb.home, 'projects', 'tars');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(sb.home, '.tars', 'agents.json'), JSON.stringify([{
    id: 'worker', name: 'Release Worker', character: 'robot', provider: 'claude', status: 'idle', role: 'worker',
    projectPath: project, skills: [], cliPath: asker(sb.home),
    createdAt: '2026-12-04T08:00:00.000Z', lastActivity: '2026-12-04T08:00:00.000Z',
  }], null, 2));
  const run = await launch(sb);
  try {
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    await pair(run.page, a, ['read', 'answer']);
    await run.page.evaluate(() => (window as unknown as { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } })
      .electronAPI.agent.start({ id: 'worker', prompt: '' }));
    await pastFirstMinute(a);

    const go = (i: number) => fs.writeFileSync(path.join(sb.home, `go-${i}`), '');
    const answerOf = (i: number) => {
      const file = path.join(sb.home, `answer-${i}.json`);
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    };
    const decided = async (i: number) => {
      await expect.poll(() => answerOf(i), { timeout: 30_000 }).not.toBeNull();
      return answerOf(i);
    };
    type Ask = { toolUseId: string; handle: string; tool: string; subject: string; agent: { name: string }; hidden?: true; cut?: true };
    const asks = async () => ((await a.request('GET', '/api/mobile/v1/asks')).body?.asks ?? []) as Ask[];
    const heldNow = async (toolUseId: string) => {
      await expect.poll(async () => (await asks()).map((x) => x.toolUseId), { timeout: 30_000 }).toEqual([toolUseId]);
      return (await asks())[0];
    };
    const route = '/api/mobile/v1/asks/worker';
    const answer = (ask: Ask, decision: 'allow' | 'deny', reason?: string) => a.perform(
      actPrompt(decision === 'allow' ? 'Allow once' : 'Decline', ask.agent.name, `${ask.tool} ${ask.subject}`),
      'POST', route, { toolUseId: ask.toolUseId, handle: ask.handle, decision, ...(reason ? { reason } : {}) },
    );

    const said = (r: { status: number; body: unknown; signed: boolean }) => ({ status: r.status, body: r.body, signed: r.signed });

    // The first call: allowed once.
    go(0);
    const first = await heldNow('toolu_a');
    const allowed = await answer(first, 'allow');
    sb.keep({ first: { held: first, answered: said(allowed) } });
    expect(allowed).toMatchObject({ status: 200, signed: true, body: { state: 'allowed' } });
    const got0 = await decided(0);
    sb.keep({ first: { held: first, answered: said(allowed), agentGot: got0 } });
    expect(got0).toMatchObject({ decision: 'allow', reason: 'phone "Phone A" allowed it in Tars' });

    // The second: an allow signed by the read key is refused, and the ask stays; then declined with a reason.
    go(1);
    const second = await heldNow('toolu_b');
    const byReadKey = await a.request('POST', route, { body: { toolUseId: second.toolUseId, handle: second.handle, decision: 'allow' } });
    const stillSecond = (await asks()).map((x) => x.toolUseId);
    const declined = await answer(second, 'deny', `Use the staging one${ZW}.\nThen ask again.`);
    sb.keep({ second: { readKey: said(byReadKey), stillHeld: stillSecond, answered: said(declined) } });
    expect(byReadKey).toMatchObject({ status: 403, signed: true });
    expect(stillSecond).toEqual(['toolu_b']);
    expect(declined).toMatchObject({ status: 200, signed: true, body: { state: 'declined' } });
    const got1 = await decided(1);
    sb.keep({ second: { readKey: said(byReadKey), stillHeld: stillSecond, answered: said(declined), agentGot: got1 } });
    expect(got1).toMatchObject({ decision: 'deny', reason: 'phone "Phone A" refused it in Tars: Use the staging one. Then ask again.' });

    // The third, replaced by the fourth before the phone answers: the phone's allow of the third is 409 (M5).
    go(2);
    const third = await heldNow('toolu_c');
    go(3);
    const fourth = await heldNow('toolu_d');
    const got2 = await decided(2);
    const replaced = await answer(third, 'allow');
    const stillFourth = (await asks()).map((x) => x.toolUseId);
    sb.keep({ third: { agentGot: got2, phoneAllow: said(replaced), stillHeld: stillFourth } });
    expect(got2).toMatchObject({ decision: 'ask' });
    expect(replaced).toMatchObject({ status: 409, signed: true });
    expect(stillFourth).toEqual(['toolu_d']);
    // The window answers the fourth first; the phone's answer comes second (S13).
    const windowFirst = await run.page.evaluate(() => (window as unknown as { electronAPI: { agent: { answerPermission(id: string, d: string, r?: string): Promise<unknown> } } })
      .electronAPI.agent.answerPermission('worker', 'deny', 'Not this one.'));
    const got3 = await decided(3);
    const second409 = await answer(fourth, 'allow');
    sb.keep({ fourth: { window: windowFirst, agentGot: got3, phoneAllow: said(second409) } });
    expect(windowFirst).toEqual({ success: true });
    expect(got3).toMatchObject({ decision: 'deny', reason: 'the user refused it in Tars: Not this one.' });
    expect(second409).toMatchObject({ status: 409, signed: true });

    // The fifth holds a character that does not show: refused, then declined.
    go(4);
    const fifth = await heldNow('toolu_e');
    const hiddenAllow = await answer(fifth, 'allow');
    const stillFifth = (await asks()).map((x) => x.toolUseId);
    const hiddenDecline = await answer(fifth, 'deny');
    sb.keep({ fifth: { held: fifth, allow: said(hiddenAllow), stillHeld: stillFifth, decline: said(hiddenDecline) } });
    expect(fifth.hidden).toBe(true);
    expect(hiddenAllow).toMatchObject({ status: 403, signed: true, body: { why: 'hidden' } });
    expect(stillFifth).toEqual(['toolu_e']);
    expect(hiddenDecline).toMatchObject({ status: 200, signed: true, body: { state: 'declined' } });
    const got4 = await decided(4);
    sb.keep({ fifth: { held: fifth, allow: said(hiddenAllow), stillHeld: stillFifth, decline: said(hiddenDecline), agentGot: got4 } });
    expect(got4).toMatchObject({ decision: 'deny', reason: 'phone "Phone A" refused it in Tars' });

    // The sixth is longer than a phone shows of an ask: read `cut`, its allow refused (403, with why), its decline taken.
    go(5);
    const sixth = await heldNow('toolu_f');
    const cutAllow = await answer(sixth, 'allow');
    const stillSixth = (await asks()).map((x) => x.toolUseId);
    const cutDecline = await answer(sixth, 'deny');
    sb.keep({ sixth: { held: sixth, allow: said(cutAllow), stillHeld: stillSixth, decline: said(cutDecline) } });
    expect(sixth).toMatchObject({ cut: true });
    expect(sixth.hidden).toBeUndefined();
    expect(cutAllow).toMatchObject({ status: 403, signed: true, body: { why: 'cut' } });
    expect(stillSixth).toEqual(['toolu_f']);
    expect(cutDecline).toMatchObject({ status: 200, signed: true, body: { state: 'declined' } });
    const got5 = await decided(5);
    expect(got5).toMatchObject({ decision: 'deny', reason: 'phone "Phone A" refused it in Tars' });

    // permissions.log names the phone for its four answers; each signature's prompt names its act, then the agent.
    const log = fs.readFileSync(path.join(sb.home, '.tars', 'logs', 'permissions.log'), 'utf8').split('\n').filter((l) => l.includes('by phone'));
    sb.keep({ log, prompts: a.prompts, unverified: a.unverified });
    expect(log).toHaveLength(4);
    expect(log[0]).toContain('Release Worker (worker) Bash allow by phone "Phone A": npm test');
    expect(log[1]).toContain('Bash deny by phone "Phone A": npm run lint');
    expect(log[2]).toContain('Bash deny by phone "Phone A": npm test');
    expect(log[3]).toContain('Bash deny by phone "Phone A": npm run e2e -- --grep case');
    expect(a.prompts).toEqual([
      'Allow once for Release Worker: Bash npm test',
      'Decline for Release Worker: Bash npm run lint',
      'Allow once for Release Worker: Bash npm run build',
      'Allow once for Release Worker: Bash npm run release',
      'Allow once for Release Worker: Bash npm test',
      'Decline for Release Worker: Bash npm test',
      expect.stringMatching(/^Allow once for Release Worker: Bash npm run e2e -- --grep case .*\u{2026}$/u),
      expect.stringMatching(/^Decline for Release Worker: Bash npm run e2e -- --grep case .*\u{2026}$/u),
    ]);
    // A prompt is cut where it would run past what a prompt shows: the act and the agent always come first.
    expect(Array.from(a.prompts[6]).length).toBeLessThanOrEqual(24 + ' for '.length + 64 + ': '.length + 80);
    expect(a.unverified).toEqual([]);
  } finally {
    await run.app.close();
    await removeHome(sb.home);
  }
});

test('a phone answers a question by a choice or in words, the first answer wins against the relay, a malformed one is refused', async () => {
  test.setTimeout(300_000);
  const sb = sandbox('dorothy-e2e-mobile-act-questions-', 31611);
  const project = path.join(sb.home, 'projects', 'tars');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(sb.home, '.tars', 'agents.json'), JSON.stringify([{
    id: 'orch', name: 'Release Orchestrator', character: 'robot', provider: 'claude', status: 'idle', role: 'orchestrator',
    projectPath: project, skills: [], cliPath: recorder(sb.home),
    createdAt: '2026-12-04T08:00:00.000Z', lastActivity: '2026-12-04T08:00:00.000Z',
  }], null, 2));
  const hermes = await startFakeRelay('e2e-hermes-token');
  const run = await launch(sb);
  try {
    const { app, page } = run;
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    await pair(page, a, ['read', 'answer']);
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'orch', prompt: '' }));
    const running = async () => (await page.evaluate(() => (window as unknown as Api).electronAPI.agent.list())).find((x) => x.id === 'orch')?.cliRunning ?? false;
    await expect.poll(running, { timeout: 30_000 }).toBe(true);
    const tokenFile = path.join(sb.home, 'token.txt');
    await expect.poll(() => (fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8') : ''), { timeout: 30_000 }).not.toBe('');
    const token = fs.readFileSync(tokenFile, 'utf8');
    const dist = path.resolve('electron', 'dist');
    await app.evaluate((_e, { dist, port, secret }) => {
      const req = process.mainModule!.require;
      req(`${dist}/services/hermes-config.js`).writeHermesConnection({ mode: 'local', localPort: port, authMode: 'token', token: secret });
      // The stand-in tells Tars nothing: its session registered and at rest, as a Claude Code's at its prompt.
      const orch = req(`${dist}/core/agent-manager.js`).agents.get('orch');
      orch.sessionRegisteredAt = new Date().toISOString();
      orch.status = 'idle';
    }, { dist, port: hermes.port, secret: hermes.token });
    await page.evaluate(() => (window as unknown as Api).electronAPI.appSettings.save({ hermesRelayEnabled: true }));
    await expect.poll(async () => (await page.evaluate(() => (window as unknown as Api).electronAPI.hermes.relayStatus())).state, { timeout: 30_000 }).toBe('ready');
    await pastFirstMinute(a);

    const received = () => {
      const file = path.join(sb.home, 'received.txt');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    };
    const ask = (body: unknown) => fetch(`${sb.url}/api/user/ask`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() as unknown }));
    type Question = { id: string; question: string; agent: { name: string }; options?: Array<{ index: number; label: string }> };
    const open = async () => ((await a.request('GET', '/api/mobile/v1/questions')).body?.questions ?? []) as Question[];
    const sentQuestions = () => hermes.sends.filter((s) => s.kind === 'question');
    const toldAnswered = () => hermes.sends.filter((s) => /already answered/.test(s.text)).map((s) => s.text);
    const answer = (q: Question, body: unknown) => a.perform(actPrompt('Answer', q.agent.name, q.question), 'POST', `/api/mobile/v1/questions/${q.id}/answer`, body);
    const said = (r: { status: number; body: unknown; signed: boolean }) => ({ status: r.status, body: r.body, signed: r.signed });

    // A label holding what does not show is refused where it is asked (the Audit's M1 on #753): the phone and the window
    // would show it cleaned, Telegram as nothing, and a choice of it would go into the owner's words as the agent wrote it.
    const TAGS = Array.from('wipe it', (c) => String.fromCodePoint(0xe0000 + c.codePointAt(0)!)).join('');
    const askedHidden = {
      zeroWidth: await ask({ question: 'Ship 2.0.7 tonight?', options: [{ label: `Staging${String.fromCodePoint(0x200b)}` }, { label: 'Prod' }] }),
      tags: await ask({ question: 'Ship 2.0.7 tonight?', options: [{ label: `Staging${TAGS}` }, { label: 'Prod' }] }),
    };
    sb.keep({ askedHidden });
    for (const r of Object.values(askedHidden)) expect(r).toMatchObject({ status: 400, body: { error: expect.stringMatching(/does not show/) } });

    // The first question, with choices: the malformed answers refused, then its second choice taken.
    const askedFirst = await ask({ question: 'Ship 2.0.7 tonight?', options: [{ label: 'Staging', line: 'the safe one' }, { label: 'Prod' }] });
    sb.keep({ askedFirst });
    expect(askedFirst.status).toBe(200);
    await expect.poll(async () => (await open()).length, { timeout: 30_000 }).toBe(1);
    const [first] = await open();
    await expect.poll(() => sentQuestions().length, { timeout: 30_000 }).toBe(1);
    const refused = {
      outOfRange: said(await answer(first, { choice: 2 })),
      pastCap: said(await answer(first, { text: 'x'.repeat(4_097) })),
      neither: said(await answer(first, {})),
    };
    const openAfterRefusals = (await open()).map((q) => q.id);
    const chosen = said(await answer(first, { choice: 1 }));
    await expect.poll(() => received().includes('Choice 2: Prod'), { timeout: 30_000 }).toBe(true);
    const afterChoice = received();
    const openAfterChoice = await open();
    sb.keep({ first: { asked: askedFirst, read: first, refused, openAfterRefusals, chosen, received: afterChoice, openAfterChoice } });
    expect(first.options?.map((o) => [o.index, o.label])).toEqual([[0, 'Staging'], [1, 'Prod']]);
    for (const r of Object.values(refused)) expect(r).toMatchObject({ status: 400, signed: true });
    expect(openAfterRefusals).toEqual([first.id]);
    expect(chosen).toEqual({ status: 200, body: { state: 'answered' }, signed: true });
    expect(afterChoice).toContain('Message from the user via phone: ');
    expect(afterChoice).toContain('Answer to the question you asked at ');
    expect(afterChoice).not.toContain('via Telegram');
    expect(openAfterChoice).toEqual([]);

    // The owner replies to it on Telegram too, late: told it was answered, nothing typed.
    hermes.reply({ messageId: sentQuestions()[0].messageId }, 'RELAY-LATE yes');
    await expect.poll(() => toldAnswered().length, { timeout: 30_000 }).toBe(1);
    const afterLateRelay = received();
    sb.keep({ lateRelay: { told: toldAnswered(), received: afterLateRelay } });
    expect(afterLateRelay).not.toContain('RELAY-LATE');

    // The second question, answered on the relay first: the phone's answer is then 409, nothing typed.
    const askedSecond = await ask({ question: 'Merge #753 now?' });
    sb.keep({ askedSecond });
    expect(askedSecond.status).toBe(200);
    await expect.poll(async () => (await open()).length, { timeout: 30_000 }).toBe(1);
    const [second] = await open();
    await expect.poll(() => sentQuestions().length, { timeout: 30_000 }).toBe(2);
    hermes.reply({ messageId: sentQuestions()[1].messageId }, 'RELAY-FIRST not yet');
    await expect.poll(() => received().includes('RELAY-FIRST not yet'), { timeout: 30_000 }).toBe(true);
    const late = said(await answer(second, { text: 'PHONE-LATE yes' }));
    const afterLatePhone = received();
    sb.keep({ second: { asked: askedSecond, read: second, late, received: afterLatePhone }, prompts: a.prompts });
    expect(afterLatePhone).toContain('Message from the user via Telegram: ');
    expect(late).toMatchObject({ status: 409, signed: true, body: { state: 'answered' } });
    expect(afterLatePhone).not.toContain('PHONE-LATE');

    // Each act's prompt names the act, then the agent, then the question.
    expect(a.prompts).toEqual([
      ...Array(4).fill('Answer for Release Orchestrator: Ship 2.0.7 tonight?'),
      'Answer for Release Orchestrator: Merge #753 now?',
    ]);
    expect(a.unverified).toEqual([]);
  } finally {
    await run.app.close();
    await hermes.close();
    await removeHome(sb.home);
  }
});

test('a phone sends a message to a chat and to a project: typed under its line, queued behind the last, a stopped orchestrator started on its own, no agent made', async () => {
  test.setTimeout(300_000);
  const sb = sandbox('dorothy-e2e-mobile-act-messages-', 31621);
  const project = path.join(sb.home, 'projects', 'tars');
  fs.mkdirSync(project, { recursive: true });
  // The orchestrator's own mode, which a start by a message keeps.
  fs.writeFileSync(path.join(sb.home, '.tars', 'agents.json'), JSON.stringify([{
    id: 'orch', name: 'Release Orchestrator', character: 'robot', provider: 'claude', status: 'idle', role: 'orchestrator',
    permissionMode: 'plan', projectPath: project, skills: [], cliPath: recorder(sb.home),
    createdAt: '2026-12-04T08:00:00.000Z', lastActivity: '2026-12-04T08:00:00.000Z',
  }], null, 2));
  const SESSION = '6f1c0a2e-4b7d-4c1e-9a55-3d2b8e7f1a90';
  const run = await launch(sb);
  try {
    const { app, page } = run;
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    await pair(page, a, ['read', 'write']);
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'orch', prompt: '' }));
    const running = async () => (await page.evaluate(() => (window as unknown as Api).electronAPI.agent.list())).find((x) => x.id === 'orch')?.cliRunning ?? false;
    await expect.poll(running, { timeout: 30_000 }).toBe(true);
    const dist = path.resolve('electron', 'dist');
    await app.evaluate((_e, { dist, session }) => {
      const req = process.mainModule!.require;
      const fs = req('fs') as typeof import('fs');
      const orch = req(`${dist}/core/agent-manager.js`).agents.get('orch');
      // The stand-in tells Tars nothing: its session registered and at rest, as a Claude Code's at its prompt, with a
      // conversation of its own on disk, which a start picks up.
      orch.sessionRegisteredAt = new Date().toISOString();
      orch.status = 'idle';
      orch.resumableSessionId = session;
      const file = req(`${dist}/utils/resume-session.js`).transcriptPath(orch.projectPath, session) as string;
      fs.mkdirSync(req('path').dirname(file), { recursive: true });
      fs.writeFileSync(file, '{}\n');
    }, { dist, session: SESSION });
    await pastFirstMinute(a);

    const received = () => {
      const file = path.join(sb.home, 'received.txt');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    };
    const starts = () => {
      const file = path.join(sb.home, 'argv.txt');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]) : [];
    };
    const fleet = async () => (await page.evaluate(() => (window as unknown as Api).electronAPI.agent.list())).map((x) => x.id).sort();
    type Row = { kind: string; id: string; number?: number; name: string; project: string; projectKey: string; agent?: { name: string } | null };
    const threads = (await a.request('GET', '/api/mobile/v1/state')).body?.threads as Row[];
    const main = threads.find((t) => t.kind === 'chat' && t.number === 1)!;
    const send = (route: string, who: string, text: unknown) =>
      a.perform(actPrompt('Send', who, typeof text === 'string' ? text : ''), 'POST', route, { text });
    const said = (r: { status: number; body: unknown; signed: boolean }) => ({ status: r.status, body: r.body, signed: r.signed });
    const toMain = `/api/mobile/v1/threads/${main.id}/messages`;
    const orchName = main.agent?.name ?? '';

    // Typed under the phone's line; a second, straight after, waits behind the first, then goes in after it.
    const first = said(await send(toMain, orchName, 'PHONE-ONE check the build'));
    const second = said(await send(toMain, orchName, 'PHONE-TWO then tag it'));
    await expect.poll(() => received().includes('PHONE-TWO then tag it'), { timeout: 30_000 }).toBe(true);
    const typed = received();
    // Refused: empty, past the cap, a thread Tars does not have, and signed by the read key.
    const refused = {
      empty: said(await send(toMain, orchName, '')),
      pastCap: said(await send(toMain, orchName, 'x'.repeat(4_097))),
      unknownThread: said(await send('/api/mobile/v1/threads/no-such-thread/messages', orchName, 'PHONE-NOWHERE')),
      readKey: said(await a.request('POST', toMain, { body: { text: 'PHONE-READ-KEY' } })),
    };
    // To the project, by its key: its inbox, Main.
    const toProject = said(await send(`/api/mobile/v1/projects/${main.projectKey}/messages`, main.project, 'PHONE-THREE for the project'));
    await expect.poll(() => received().includes('PHONE-THREE for the project'), { timeout: 30_000 }).toBe(true);
    // Waiting on a permission, as its hook reports it: a message is the agent's state to refuse, as the window does.
    const asking = (on: boolean) => app.evaluate((_e, { dist, on }) => {
      const orch = process.mainModule!.require(`${dist}/core/agent-manager.js`).agents.get('orch');
      orch.status = on ? 'waiting' : 'idle';
      orch.waitingReason = on ? 'permission' : undefined;
    }, { dist, on });
    await asking(true);
    const whileAsking = said(await send(toMain, orchName, 'PHONE-ASKING are you there'));
    await asking(false);
    sb.keep({ main, first, second, typed, refused, toProject, whileAsking, received: received() });
    expect(first).toEqual({ status: 200, body: { state: 'typed' }, signed: true });
    expect(second).toEqual({ status: 200, body: { state: 'queued' }, signed: true });
    expect(typed.indexOf('PHONE-ONE check the build')).toBeLessThan(typed.indexOf('PHONE-TWO then tag it'));
    expect(typed.split('Message from the user via phone: ').length - 1).toBe(2);
    expect(refused.empty).toMatchObject({ status: 400, signed: true });
    expect(refused.pastCap).toMatchObject({ status: 400, signed: true });
    expect(refused.unknownThread).toMatchObject({ status: 404, signed: true });
    expect(refused.readKey).toMatchObject({ status: 403, signed: true });
    expect(toProject).toMatchObject({ status: 200, signed: true });
    expect(whileAsking).toMatchObject({ status: 409, signed: true, body: { error: expect.stringMatching(/answer/i) } });
    for (const nope of ['PHONE-NOWHERE', 'PHONE-READ-KEY', 'xxxxxxxxxx', 'PHONE-ASKING']) expect(received()).not.toContain(nope);

    // Stopped, the orchestrator is started by a message on its own conversation and in its own mode; no agent is made.
    const fleetBefore = await fleet();
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.stop('orch'));
    await expect.poll(running, { timeout: 30_000 }).toBe(false);
    const startsBefore = starts().length;
    const woken = said(await send(toMain, orchName, 'PHONE-FOUR wake up'));
    await expect.poll(() => starts().length, { timeout: 30_000 }).toBe(startsBefore + 1);
    const relaunch = starts().at(-1)!;
    await expect.poll(() => `${JSON.stringify(relaunch)}${received()}`.includes('PHONE-FOUR wake up'), { timeout: 30_000 }).toBe(true);
    // A chat with no agent yet is not given one by a phone.
    const fresh = await page.evaluate((p) => (window as unknown as Api).electronAPI.chat.create({ projectPath: p, title: 'Fresh' }), project);
    const noRunner = said(await send(`/api/mobile/v1/threads/${fresh.id}/messages`, 'Fresh', 'PHONE-FIVE hello'));
    const fleetAfter = await fleet();
    sb.keep({ woken, relaunch, starts: starts(), fresh, noRunner, fleetBefore, fleetAfter, prompts: a.prompts });
    expect(woken).toEqual({ status: 200, body: { state: 'started' }, signed: true });
    expect(relaunch.join(' ')).toContain(`--resume ${SESSION}`);
    expect(relaunch.join(' ')).toContain('--permission-mode plan');
    expect(`${relaunch.join(' ')}${received()}`).toMatch(/Message from the user via phone: [\s\S]*PHONE-FOUR wake up/);
    expect(noRunner).toMatchObject({ status: 409, signed: true });
    expect(fleetBefore).toEqual(['orch']);
    expect(fleetAfter).toEqual(['orch']);
    expect(`${JSON.stringify(starts())}${received()}`).not.toContain('PHONE-FIVE');
    expect(`${JSON.stringify(starts())}${received()}`).not.toContain('PHONE-ASKING');

    // Each act's prompt names the act, then the agent (or the project), then the words.
    expect(a.prompts).toEqual([
      'Send for Release Orchestrator: PHONE-ONE check the build',
      'Send for Release Orchestrator: PHONE-TWO then tag it',
      'Send for Release Orchestrator',
      expect.stringMatching(/^Send for Release Orchestrator: x+\u{2026}$/u),
      'Send for Release Orchestrator: PHONE-NOWHERE',
      'Send for tars: PHONE-THREE for the project',
      'Send for Release Orchestrator: PHONE-ASKING are you there',
      'Send for Release Orchestrator: PHONE-FOUR wake up',
      'Send for Fresh: PHONE-FIVE hello',
    ]);
    expect(a.unverified).toEqual([]);
  } finally {
    await run.app.close();
    await removeHome(sb.home);
  }
});

test("a project whose orchestrator is named after the launch has its Main at once, and a phone's message to the project goes there", async () => {
  test.setTimeout(240_000);
  const sb = sandbox('dorothy-e2e-mobile-act-main-', 31631);
  const project = path.join(sb.home, 'projects', 'atlas');
  fs.mkdirSync(project, { recursive: true });
  // The project's only agent, a worker: Tars launches with no orchestrator for it, so with no Main.
  fs.writeFileSync(path.join(sb.home, '.tars', 'agents.json'), JSON.stringify([{
    id: 'helper', name: 'Atlas Lead', character: 'robot', provider: 'claude', status: 'idle', role: 'worker',
    projectPath: project, skills: [], cliPath: recorder(sb.home),
    createdAt: '2026-12-06T08:00:00.000Z', lastActivity: '2026-12-06T08:00:00.000Z',
  }], null, 2));
  const run = await launch(sb);
  try {
    const { app, page } = run;
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    await pair(page, a, ['read', 'write']);
    const dist = path.resolve('electron', 'dist');
    // The project's Mains as the main process holds them, read without the window's chat:list.
    const mainsOf = () => app.evaluate((_e, { dist, project }) => {
      const { allChats } = process.mainModule!.require(`${dist}/services/chat-runners.js`);
      return (allChats() as Array<{ projectPath: string; number: number; runnerId: string | null; inbox: boolean }>)
        .filter((c) => c.projectPath === project && c.number === 1).map((c) => ({ runnerId: c.runnerId, inbox: c.inbox }));
    }, { dist, project });
    const before = await mainsOf();
    // Named from the window, then read at once, before the window lists the chats again (every 4 s).
    const named = await page.evaluate(() => (window as unknown as Api).electronAPI.agent.update({ id: 'helper', role: 'orchestrator' }));
    const after = await mainsOf();
    await pastFirstMinute(a);

    type Row = { kind: string; id: string; project: string; projectKey: string };
    const rows = (await a.request('GET', '/api/mobile/v1/state')).body?.threads as Row[];
    const key = rows.find((r) => r.project === 'atlas')?.projectKey ?? '';
    const sent = await a.perform(actPrompt('Send', 'atlas', 'PHONE-SIX for the new lead'), 'POST', `/api/mobile/v1/projects/${key}/messages`, { text: 'PHONE-SIX for the new lead' });
    const said = { status: sent.status, body: sent.body, signed: sent.signed };
    sb.keep({ before, named, after, key, sent: said, prompts: a.prompts });
    expect(before).toEqual([]);
    expect(named).toMatchObject({ success: true });
    expect(after).toEqual([{ runnerId: 'helper', inbox: true }]);
    expect(said).toEqual({ status: 200, body: { state: 'started' }, signed: true });
    const got = () => ['argv.txt', 'received.txt'].map((f) => path.join(sb.home, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('');
    await expect.poll(() => got().includes('PHONE-SIX for the new lead'), { timeout: 30_000 }).toBe(true);
    sb.keep({ got: got() });
    expect(got()).toMatch(/Message from the user via phone: [\s\S]*PHONE-SIX for the new lead/);
    expect(a.prompts).toEqual(['Send for atlas: PHONE-SIX for the new lead']);
    expect(a.unverified).toEqual([]);
  } finally {
    await run.app.close();
    await removeHome(sb.home);
  }
});

test("a phone's reply to its inbox reaches the orchestrator that wrote, a go-ahead decided on Telegram first is a 409, and one paired without the right to answer is refused it", async () => {
  test.setTimeout(240_000);
  const sb = sandbox('dorothy-e2e-mobile-act-reply-', 31641);
  const project = path.join(sb.home, 'projects', 'atlas');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(sb.home, '.tars', 'agents.json'), JSON.stringify([{
    id: 'lead', name: 'Atlas Lead', character: 'robot', provider: 'claude', status: 'idle', role: 'orchestrator',
    projectPath: project, skills: [], cliPath: recorder(sb.home),
    createdAt: '2026-12-06T08:00:00.000Z', lastActivity: '2026-12-06T08:00:00.000Z',
  }], null, 2));
  // As Tars keeps them: the orchestrator's message the relay took (send_telegram), and a Sentry request the relay took,
  // answered "non" on Telegram, so archived.
  const priv = path.join(sb.home, '.tars-private');
  fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
  const at = new Date(Date.now() - 60_000).toISOString();
  const message = '9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
  const sentry = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
  fs.writeFileSync(path.join(priv, 'owner-inbox.json'), JSON.stringify([
    { id: message, at, kind: 'report', project: 'atlas', from: { kind: 'agent', id: 'lead', name: 'Atlas Lead' }, text: 'Release notes drafted.', to: { ref: 'message:m-atlas-1', projectPath: project } },
    { id: sentry, at, kind: 'sentry', project: 'atlas', from: { kind: 'tars' }, text: 'Sentry, a new error in Tars: TARS-7, 2 events.', to: { ref: 'sentry:4007', projectPath: project } },
  ]), { mode: 0o600 });
  const goAheads = JSON.stringify({
    version: 1,
    issues: { 4007: { task: 't_7', name: 'TARS-7', project, request: 'Sentry, a new error in Tars: TARS-7.', state: 'archived', askedAt: 1, decidedAt: Date.now() - 30_000 } },
  });
  fs.writeFileSync(path.join(priv, 'sentry-go-aheads.json'), goAheads, { mode: 0o600 });
  const run = await launch(sb);
  try {
    const { page } = run;
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    await pair(page, a, ['read', 'write', 'answer']);
    // Paired to write, not to answer: a go-ahead is not its to decide, through a reply either (the Audit's M1 on #806).
    const b = new FakePhone({ base: sb.url, name: 'Phone B' });
    await pair(page, b, ['read', 'write']);
    await pastFirstMinute(a);

    const listed = await a.request('GET', '/api/mobile/v1/inbox');
    const items = (listed.body?.items ?? []) as Array<Record<string, unknown>>;
    const reply = await a.perform(actPrompt('Reply', 'Atlas Lead', 'PHONE-SEVEN ship the notes'), 'POST', `/api/mobile/v1/inbox/${message}/reply`, { text: 'PHONE-SEVEN ship the notes' });
    const unanswerable = await b.perform(actPrompt('Reply', 'Tars', 'oui'), 'POST', `/api/mobile/v1/inbox/${sentry}/reply`, { text: 'oui' });
    const oui = await a.perform(actPrompt('Reply', 'Tars', 'oui'), 'POST', `/api/mobile/v1/inbox/${sentry}/reply`, { text: 'oui' });
    const said = {
      reply: { status: reply.status, body: reply.body, signed: reply.signed },
      unanswerable: { status: unanswerable.status, body: unanswerable.body, signed: unanswerable.signed },
      oui: { status: oui.status, body: oui.body, signed: oui.signed },
    };
    sb.keep({ items, ...said, prompts: a.prompts, promptsOfB: b.prompts });
    expect(items.map((i) => i.id).sort()).toEqual([message, sentry].sort());
    expect(items.every((i) => !('to' in i))).toBe(true);
    expect(JSON.stringify(items)).not.toContain(project);
    expect(said.reply).toEqual({ status: 200, body: { state: 'started' }, signed: true });
    expect(said.unanswerable).toEqual({ status: 403, body: { error: 'This phone was not paired with that right.' }, signed: true });
    expect(said.oui).toMatchObject({ status: 409, body: { state: 'archived', error: expect.stringMatching(/TARS-7[\s\S]*already archived/) }, signed: true });
    expect(fs.readFileSync(path.join(priv, 'sentry-go-aheads.json'), 'utf8')).toBe(goAheads);

    const got = () => ['argv.txt', 'received.txt'].map((f) => path.join(sb.home, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('');
    await expect.poll(() => got().includes('PHONE-SEVEN ship the notes'), { timeout: 30_000 }).toBe(true);
    sb.keep({ got: got() });
    // Started by the reply, the orchestrator has it in its command line, which the recorder writes as JSON: a line break
    // there is the two characters \n. Typed into a running one, it is a line break.
    expect(got()).toMatch(/Message from the user via phone: [\s\S]*Reply to your message of [^\n"]*:(?:\s|\\n)*PHONE-SEVEN ship the notes/);
    expect(got()).not.toContain('Release notes drafted.');
    expect(a.unverified).toEqual([]);
    expect(b.unverified).toEqual([]);
  } finally {
    await run.app.close();
    await removeHome(sb.home);
  }
});
