import { test, expect, _electron as electron, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { FakePhone, actPrompt } from './fake-phone.mjs';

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
 *    - the sixth is longer than a phone shows of an ask: read `cut`, its allow refused (403, saying why), its decline
 *      taken (the orchestrator's decision of 2026-12-04);
 *    permissions.log names the phone for its four answers; each act's prompt names its act and the agent first.
 *    Each part's assertions come as soon as it is done, and values.json is written before them.
 * The artefact: values.json (every status, decision and prompt), the app's trace with E2E_TRACE=on.
 * Red before the code: the door has no act route, so every act is a bare 404.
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
  { id: 'toolu_f', command: `npm run e2e -- ${'--grep case '.repeat(50)}` },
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
    "      do answer = await hook('/api/hooks/permission', { tool: 'Bash', input: { command: c.command }, tool_use_id: c.id });",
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
