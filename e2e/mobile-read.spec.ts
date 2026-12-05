import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { FakePhone } from './fake-phone.mjs';

/**
 * What a paired phone reads, and how it knows the Mac's answers are current (reports/mobile/PLAN.md section 6, PR 3;
 * the Audit's M14, N20, N21 and N25 on the plan). The real app on a sandbox HOME; the window's side through its IPC; the
 * phone's side through `e2e/fake-phone.mjs`, written apart from Tars's code.
 *
 * Asserted, the count of revocations (step 3a):
 * 1. a phone pins the record's count of revocations from the pairing's last answer; every answer carries it in
 *    `Tars-Revocations` and verifies with it; a count changed in transit, or a header missing or malformed, fails the
 *    check; the window's revoke raises it by one, and a request, a pairing and a phone's own unpair leave it;
 * 2. a copy of the record from before a revoke put back while Tars is stopped: once Tars's first minute is over, and
 *    after requests from the phone that saw the revoke and from the one revoked (so last-use writes happen) and a new
 *    pairing, the phone that saw the revoke refuses every answer (its count is below the pin), while the one revoked
 *    is answered, which is the remainder the plan names; a phone paired after the revoke gets 401.
 * Asserted, the event stream (step 3b, M11):
 * 3. phones open on `GET /events` at the window's revoke are each told `state`, and on it fetch and pin the new count;
 *    the revoked phone's stream closes after it is told, and on following it the phone gets the signed 410, as it does
 *    when it opens the stream again; every byte of a stream is a comment or the name of what changed, with no content
 *    and no signature; events added by a server in between make the phone fetch a route it knows, through a signed
 *    answer, or nothing; a phone's own unpair closes its stream, and "Forget all phones" closes every stream.
 * Asserted, the asks and the questions (step 3c, M5, N6, N23):
 * 4. an orchestrator (a stand-in of claude with the state mod) asks the owner a question with choices (ask_user;
 *    Hermes unreachable, so it waits open) and asks Tars about a call, which Tars holds; the phone's stream names
 *    `asks` and `questions`, and following them the phone reads, in signed answers, the ask with its call and a handle
 *    of what was asked, never the fingerprint (computed here apart), its time left, its subject and fields masked,
 *    cleaned and their lines kept apart, and marked `hidden` since its command held a character that does not show
 *    (the Audit's M1 and S1 and S2 on 3c), and the question cleaned, with its choices in order; an answer altered in
 *    transit fails the check.
 * Asserted, the fleet and a thread (step 3d):
 * 5. a phone reads the fleet (`/state`): Main, run by the project's orchestrator, as a thread, never the orchestrator
 *    again as an agent; a worker as an agent with no thread; no path of this computer. It reads Main's conversation
 *    (`/threads/:id/history`), every text masked and cleaned with its lines kept, paged by `limit`; an unknown thread
 *    is a signed 404. A change in the fleet names `state` and the thread of the agent's chat on the stream, and
 *    following the thread's name the phone fetches its history, signed.
 * Asserted, the inbox (step 3e, S10, S12):
 * 6. an orchestrator (a stand-in) asks the owner a question (`ask_user`) and writes to the owner (`send_telegram`;
 *    Hermes unreachable, so both wait), and Tars sends a notice of its own; the stream names `inbox`, and the phone
 *    reads the three, newest first, each with its sender from Tars's record apart from its text (the agent, or Tars),
 *    masked; a message the relay refuses (past what Telegram takes) is not kept; the window is told at each
 *    (`inbox:changed`) and its `inbox:list` reads the same items.
 * The artefact: values.json (every count, status and check), the app's trace with E2E_TRACE=on.
 * Red before the code: answers carry no count, so no phone pins one, and v1's signature verifies nothing under v2.
 * Negative witness (the bench): the same spec with the record's `gen` signed in place of the count is red at test 2,
 * since the first answered request after the restart writes a last use at a `gen` above every pin.
 */

type Started = { ok: true; code: string; display: string; qr: string; expiresAt: number; limit: string | null } | { ok: false; why: string };
type Mobile = {
  pairStart: (rights: string[]) => Promise<Started>;
  pairStatus: () => Promise<{ pending?: { comparison: string } }>;
  pairApprove: (comparison: string) => Promise<{ ok: boolean; why?: string }>;
  revoke: (id: string) => Promise<{ ok: boolean; why?: string }>;
  forgetAll: () => Promise<{ ok: boolean; why?: string }>;
};
/** One call of the window's `electronAPI.mobile`, run in the page. */
const mobile = <K extends keyof Mobile>(page: Page, name: K, ...args: Parameters<Mobile[K]>) =>
  page.evaluate(([n, a]) => {
    const api = (window as unknown as { electronAPI: { mobile: Record<string, (...x: unknown[]) => Promise<unknown>> } }).electronAPI.mobile;
    return api[n as string](...(a as unknown[]));
  }, [name, args] as const) as ReturnType<Mobile[K]>;

function sandbox(prefix: string, base: number) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false }));
  const port = apiPort(base);
  const values: Record<string, unknown> = { home, port };
  return {
    home, port, url: `http://127.0.0.1:${port}`, registryFile: path.join(home, '.tars-private', 'mobile-devices.sealed'),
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

/** A phone paired with read, through the window, as the owner approves it; it pins the count from the decision. */
async function pair(page: Page, p: FakePhone) {
  const s = await mobile(page, 'pairStart', ['read']);
  if (!s.ok) throw new Error(`pairing did not start: ${s.why}`);
  await p.commit(s.display, { k: new URL(s.qr.replace('tars://', 'https://')).searchParams.get('k') ?? undefined });
  await p.reveal();
  const shown = (await mobile(page, 'pairStatus')).pending?.comparison ?? '';
  const approved = await mobile(page, 'pairApprove', shown);
  if (!approved.ok) throw new Error(`pairing was not approved: ${approved.why}`);
  const decision = await p.waitForDecision();
  if (!p.deviceId) throw new Error(`the phone was not paired: ${JSON.stringify(decision.body)}`);
  return { pin: p.pin as number | undefined, unverified: [...p.unverified] };
}

/** Tars's first minute refuses every proof (L2 of #747): wait until this phone is answered. */
async function pastFirstMinute(p: FakePhone) {
  await expect.poll(async () => (await p.request('GET', '/api/mobile/v1/state')).status, { timeout: 120_000, intervals: [2_000] }).not.toBe(401);
}

const state = (p: FakePhone) => p.request('GET', '/api/mobile/v1/state');

test('a phone pins the count of revocations at pairing; only the window\'s revoke raises it, and it is signed into every answer', async () => {
  test.setTimeout(240_000);
  const sb = sandbox('dorothy-e2e-mobile-count-', 31591);
  const run = await launch(sb);
  try {
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    const b = new FakePhone({ base: sb.url, name: 'Phone B' });
    const c = new FakePhone({ base: sb.url, name: 'Phone C' });
    const pa = await pair(run.page, a);
    const pb = await pair(run.page, b);
    await pastFirstMinute(a);
    const before = await state(a);
    const revoked = await mobile(run.page, 'revoke', b.deviceId!);
    const afterRevoke = await state(a);
    const bTold = await state(b);
    const pc = await pair(run.page, c);
    const afterPairing = await state(a);
    const cUnpairs = await c.request('DELETE', '/api/mobile/v1/device');
    const afterUnpair = await state(a);

    // The count changed in transit, or its header missing or malformed: the check fails.
    const real = afterUnpair.answer;
    const transit = Object.fromEntries(['2', '0', null, '', '01', '1.0', '-1', ' 1', '1e0', '9007199254740993'].map((h) => [String(h), a.verifies({ ...real, revocationsHeader: h })]));

    sb.keep({
      pins: { a: pa.pin, b: pb.pin, c: pc.pin }, unverified: { a: pa.unverified, b: pb.unverified, c: pc.unverified },
      a: {
        before: { status: before.status, signed: before.signed, revocations: before.revocations },
        afterRevoke: { status: afterRevoke.status, signed: afterRevoke.signed, revocations: afterRevoke.revocations },
        afterPairing: { status: afterPairing.status, revocations: afterPairing.revocations },
        afterUnpair: { status: afterUnpair.status, revocations: afterUnpair.revocations, header: real.revocationsHeader },
        pin: a.pin,
      },
      revoked, bTold: { status: bTold.status, signed: bTold.signed, revocations: bTold.revocations, body: bTold.body },
      cUnpairs: { status: cUnpairs.status, signed: cUnpairs.signed, revocations: cUnpairs.revocations }, transit,
    });

    expect([pa.pin, pb.pin]).toEqual([0, 0]);
    expect([...pa.unverified, ...pb.unverified, ...pc.unverified]).toEqual([]);
    expect(before).toMatchObject({ status: 200, signed: true, revocations: 0, accepted: true });
    expect(revoked.ok).toBe(true);
    expect(afterRevoke).toMatchObject({ status: 200, signed: true, revocations: 1, accepted: true });
    expect(a.pin).toBe(1);
    // The phone revoked is told so in a signed answer that carries the same count.
    expect(bTold).toMatchObject({ status: 410, signed: true, revocations: 1 });
    expect(pc.pin).toBe(1);
    expect(afterPairing).toMatchObject({ status: 200, revocations: 1 });
    expect(cUnpairs).toMatchObject({ status: 200, signed: true, revocations: 1 });
    expect(afterUnpair).toMatchObject({ status: 200, signed: true, revocations: 1, accepted: true });
    expect(transit).toEqual({
      '2': false, '0': false, null: false, '': false, '01': false, '1.0': false, '-1': false, ' 1': false, '1e0': false, '9007199254740993': false,
    });
    expect(a.verifies({ ...real, revocationsHeader: '1' })).toBe(true);
  } finally {
    await run.app.close();
    await removeHome(sb.home);
  }
});

test('a record from before a revoke, put back while Tars is stopped, is refused by every phone that saw the revoke', async () => {
  test.setTimeout(360_000);
  const sb = sandbox('dorothy-e2e-mobile-rollback-', 31592);
  const a = new FakePhone({ base: sb.url, name: 'Phone A' });
  const b = new FakePhone({ base: sb.url, name: 'Phone B' });
  const c = new FakePhone({ base: sb.url, name: 'Phone C' });
  const e = new FakePhone({ base: sb.url, name: 'Phone E' });
  let first: Awaited<ReturnType<typeof launch>> | null = await launch(sb);
  let second: Awaited<ReturnType<typeof launch>> | null = null;
  try {
    // 1. A and B paired; a copy of the record kept; B revoked in the window; A sees the revoke; C paired after it.
    await pair(first.page, a);
    await pair(first.page, b);
    const older = fs.readFileSync(sb.registryFile);
    const revoked = await mobile(first.page, 'revoke', b.deviceId!);
    await pastFirstMinute(a);
    const aSaw = await state(a);
    await pair(first.page, c);
    const pinAfterRevoke = a.pin;
    await first.app.close();
    first = null;

    // 2. The copy put back while Tars is stopped; Tars again; its first minute waited out.
    fs.writeFileSync(sb.registryFile, older);
    second = await launch(sb);
    await pastFirstMinute(b);
    // Several requests from both phones (each one's first answered request writes its last use), and a new pairing.
    const answers: Array<{ phone: string; status: number; signed: boolean; revocations: number | null; rollback: boolean }> = [];
    for (let i = 0; i < 3; i++) {
      for (const [name, p] of [['A', a], ['B', b]] as const) {
        const r = await state(p);
        answers.push({ phone: name, status: r.status, signed: r.signed, revocations: r.revocations, rollback: r.rollback });
      }
    }
    const pe = await pair(second.page, e);
    const aAfterPairing = await state(a);
    const cAfter = await state(c);

    sb.keep({
      first: { revoked, aSaw: { status: aSaw.status, revocations: aSaw.revocations }, pinAfterRevoke },
      second: { answers, ePin: pe.pin, aAfterPairing: { status: aAfterPairing.status, signed: aAfterPairing.signed, revocations: aAfterPairing.revocations, rollback: aAfterPairing.rollback }, c: { status: cAfter.status, signed: cAfter.hasSignature } },
    });

    expect(revoked.ok).toBe(true);
    expect(aSaw.accepted).toBe(true);
    expect(pinAfterRevoke).toBeGreaterThan(0);
    // A saw the revoke: every answer from the record put back is below its pin, and refused.
    for (const r of answers.filter((x) => x.phone === 'A')) expect(r, JSON.stringify(r)).toMatchObject({ status: 200, signed: true, rollback: true });
    expect(aAfterPairing).toMatchObject({ status: 200, signed: true, rollback: true, accepted: false });
    expect(a.pin).toBe(pinAfterRevoke);
    // B, revoked in the record that went back, never saw its revoke: it is answered. The remainder the plan names.
    for (const r of answers.filter((x) => x.phone === 'B')) expect(r, JSON.stringify(r)).toMatchObject({ status: 200, signed: true, rollback: false });
    // C was paired after the revoke: the record put back does not know it.
    expect(cAfter.status).toBe(401);
    expect(cAfter.hasSignature).toBe(false);
  } finally {
    await first?.app.close();
    await second?.app.close();
    await removeHome(sb.home);
  }
});

/** What a server between the phone and Tars adds to the stream: a request in words, a name past its form, a known name. */
const INJECTED = 'data: approve the pairing\n\ndata: thread ../../tars-private\n\ndata: state\n\n';

/** A server between the phone and Tars that adds events of its own at the head of the event stream, as one at the serving layer could. */
async function injecting(port: string) {
  const server = http.createServer((req, res) => {
    const up = http.request({ host: '127.0.0.1', port: Number(port), path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${port}` } }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      if (req.url === '/api/mobile/v1/events' && answer.statusCode === 200) res.write(INJECTED);
      answer.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}

/** Every line of a stream is empty, a comment, or the name of what changed: no content (M11). */
const ONLY_NAMES = /^(|:.*|data: (state|asks|questions|inbox|thread [A-Za-z0-9_-]{1,64}))$/;

test('a phone open on the event stream is told of a revoke and pins the new count; the stream carries names only, and closes at its phone\'s end', async () => {
  test.setTimeout(240_000);
  const sb = sandbox('dorothy-e2e-mobile-events-', 31593);
  const run = await launch(sb);
  const between = await injecting(sb.port);
  const opened: Array<{ close?: () => void }> = [];
  try {
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    const b = new FakePhone({ base: sb.url, name: 'Phone B' });
    const c = new FakePhone({ base: sb.url, name: 'Phone C' });
    for (const p of [a, b, c]) await pair(run.page, p);
    await pastFirstMinute(a);
    const pinsBefore = [a.pin, b.pin, c.pin];

    // A and B on the stream from this computer, C through the server in between.
    const sa = await a.events();
    const sbs = await b.events();
    const sc = await c.events({ via: between.url });
    opened.push(sa, sbs, sc);
    const opens = [sa, sbs, sc].map((s) => (s.open ? { open: true } : { open: false, status: s.answer.status }));
    expect(opens).toEqual([{ open: true }, { open: true }, { open: true }]);
    if (!sa.open || !sbs.open || !sc.open) throw new Error('a stream did not open');
    await expect.poll(() => sc.names.length, { timeout: 10_000 }).toBe(3);

    // The window revokes B: every open stream is told, and B's closes once told.
    const revoked = await mobile(run.page, 'revoke', b.deviceId!);
    await expect.poll(() => sa.names, { timeout: 10_000 }).toEqual(['state']);
    await expect.poll(() => sbs.ended, { timeout: 10_000 }).toBe(true);
    await expect.poll(() => sc.names.length, { timeout: 10_000 }).toBe(4);
    const aFollows = await a.follow(sa.names[0]);
    const bFollows = await Promise.all(sbs.names.map((n) => b.follow(n)));
    const bReopens = await b.events();
    const cFollows = [];
    for (const n of sc.names) cFollows.push(await c.follow(n));

    // A unpairs itself: its stream closes. "Forget all phones": every stream closes.
    const aUnpairs = await a.request('DELETE', '/api/mobile/v1/device');
    await expect.poll(() => sa.ended, { timeout: 10_000 }).toBe(true);
    expect(sc.ended).toBe(false);
    const forgot = await mobile(run.page, 'forgetAll');
    await expect.poll(() => sc.ended, { timeout: 10_000 }).toBe(true);

    const seen = (f: Awaited<ReturnType<FakePhone['follow']>>) =>
      (f.answer ? { fetched: f.fetched, status: f.answer.status, signed: f.answer.signed, revocations: f.answer.revocations, accepted: f.answer.accepted } : { dropped: f.dropped });
    const bTold = bReopens.open ? { open: true } : { open: false, status: bReopens.answer.status, signed: bReopens.answer.signed, revocations: bReopens.answer.revocations, body: bReopens.answer.body };
    const strayLines = [sa.raw, sbs.raw].flatMap((raw) => raw.split('\n')).filter((l) => !ONLY_NAMES.test(l));
    sb.keep({
      pinsBefore, opens, revoked, names: { a: sa.names, b: sbs.names, c: sc.names },
      headers: { 'content-type': sa.headers['content-type'], 'cache-control': sa.headers['cache-control'], 'x-content-type-options': sa.headers['x-content-type-options'], 'tars-answer-signature': sa.headers['tars-answer-signature'] ?? null },
      raw: { a: sa.raw, b: sbs.raw }, strayLines,
      aFollows: seen(aFollows), bFollows: bFollows.map(seen), bReopens: bTold, cFollows: cFollows.map(seen),
      aUnpairs: { status: aUnpairs.status, signed: aUnpairs.signed, revocations: aUnpairs.revocations }, forgot,
      pinsAfter: [a.pin, b.pin, c.pin],
    });

    expect(pinsBefore).toEqual([0, 0, 0]);
    expect(revoked.ok).toBe(true);
    // A, told, fetches and pins the new count at once.
    expect(seen(aFollows)).toEqual({ fetched: '/api/mobile/v1/state', status: 200, signed: true, revocations: 1, accepted: true });
    expect(a.pin).toBe(1);
    // B is told before its stream closes; following it, and opening the stream again, it gets the signed 410.
    expect(sbs.names).toEqual(['state']);
    expect(bFollows.map(seen)).toEqual([{ fetched: '/api/mobile/v1/state', status: 410, signed: true, revocations: 1, accepted: true }]);
    expect(bTold).toEqual({ open: false, status: 410, signed: true, revocations: 1, body: { state: 'revoked' } });
    // The stream: an event stream, never cached nor sniffed, unsigned (its body never ends), and nothing in it but names.
    expect(sa.headers['content-type']).toBe('text/event-stream');
    expect(sa.headers['cache-control']).toBe('no-store');
    expect(sa.headers['x-content-type-options']).toBe('nosniff');
    expect(sa.headers['tars-answer-signature']).toBeUndefined();
    expect(strayLines).toEqual([]);
    // What the server in between added made C fetch what it names, through signed answers, or nothing.
    expect(sc.names).toEqual(['approve the pairing', 'thread ../../tars-private', 'state', 'state']);
    expect(cFollows.map(seen)).toEqual([
      { dropped: 'approve the pairing' },
      { dropped: 'thread ../../tars-private' },
      { fetched: '/api/mobile/v1/state', status: 200, signed: true, revocations: 1, accepted: true },
      { fetched: '/api/mobile/v1/state', status: 200, signed: true, revocations: 1, accepted: true },
    ]);
    expect(c.pin).toBe(1);
    expect(aUnpairs).toMatchObject({ status: 200, signed: true, revocations: 1 });
    expect(forgot.ok).toBe(true);
  } finally {
    for (const s of opened) s.close?.();
    await between.close();
    await run.app.close();
    await removeHome(sb.home);
  }
});

const KEY = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
/** The call the stand-in asks Tars about: a secret, a second line, and a character that does not show. */
const CALL = {
  tool: 'Bash', tool_use_id: 'toolu_phone',
  input: { command: `npm run release -- --token ${KEY}\nrm -rf ~/build\u{200b}`, description: 'Release' },
};
/** The question it asks the owner: a bidi override in it, and two choices. */
const QUESTION = {
  question: 'Ship 2.0.7 to\u{202e} staging first?', context: 'The release gate passed.',
  options: [{ label: 'Staging', line: 'the safe one' }, { label: 'Prod' }],
};

/**
 * A stand-in of an orchestrator's claude with the state mod: it registers its session, then, once the spec writes
 * `go`, asks the owner its question (ask_user) and asks Tars about its call as the mod's tool.check does, until Tars
 * answers anything but `pending`.
 */
function asker(home: string): string {
  return writeNodeCli(path.join(home, 'asker.cjs'), [
    "const fs = require('fs'); const crypto = require('crypto');",
    "if (process.argv.includes('--version')) { console.log('2.1.289 (Claude Code)'); process.exit(0); }",
    "const session = crypto.randomUUID();",
    `const GO = ${JSON.stringify(path.join(home, 'go'))};`,
    `const ASKED = ${JSON.stringify(path.join(home, 'asked.json'))};`,
    `const CALL = ${JSON.stringify(CALL)};`,
    `const QUESTION = ${JSON.stringify(QUESTION)};`,
    "const api = (route, body) => fetch(process.env.CLAUDE_MGR_API_URL + route, {",
    "  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN },",
    "  body: JSON.stringify(body),",
    "}).then(r => r.json());",
    "const hook = (route, body) => api(route, { agent_id: process.env.CLAUDE_AGENT_ID, session_id: session, ...body });",
    "const pause = ms => new Promise(r => setTimeout(r, ms));",
    "(async () => {",
    "  process.stdout.write('asker ready\\r\\n');",
    "  await hook('/api/hooks/status', { status: 'idle', source: 'startup' });",
    "  while (!fs.existsSync(GO)) await pause(200);",
    "  await hook('/api/hooks/status', { status: 'running', event: 'UserPromptSubmit', current_task: 'Ship the release' });",
    "  fs.writeFileSync(ASKED, JSON.stringify(await api('/api/user/ask', QUESTION)));",
    "  let answer;",
    "  do answer = await hook('/api/hooks/permission', { tool: CALL.tool, input: CALL.input, tool_use_id: CALL.tool_use_id });",
    "  while (answer.decision === 'pending');",
    "})();",
    "process.stdin.resume();",
    '',
  ].join('\n'));
}

/** What Tars fingerprints a question with, computed here apart: sha256 of the tool and the asked fields, by name. */
const fingerprintOf = (tool: string, fields: Record<string, string>) =>
  createHash('sha256').update(JSON.stringify([tool, Object.keys(fields).sort().map((k) => [k, fields[k]])])).digest('hex');

test('a phone reads the asks Tars holds and the questions put to the owner, masked, cleaned, with what an answer must name', async () => {
  test.setTimeout(240_000);
  const sb = sandbox('dorothy-e2e-mobile-asks-', 31594);
  const project = path.join(sb.home, 'projects', 'tars');
  fs.mkdirSync(project, { recursive: true });
  // Hermes on but unreachable: the question waits, open, as when Hermes is down.
  fs.writeFileSync(path.join(sb.home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, hermesRelayEnabled: true }));
  fs.writeFileSync(path.join(sb.home, '.tars', 'agents.json'), JSON.stringify([{
    id: 'orch', name: 'Release Orchestrator', character: 'robot', provider: 'claude', status: 'idle', role: 'orchestrator',
    projectPath: project, skills: [], cliPath: asker(sb.home),
    createdAt: '2026-12-03T08:00:00.000Z', lastActivity: '2026-12-03T08:00:00.000Z',
  }], null, 2));
  const run = await launch(sb);
  const opened: Array<{ close?: () => void }> = [];
  try {
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    await pair(run.page, a);
    await run.page.evaluate(() => (window as unknown as { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } })
      .electronAPI.agent.start({ id: 'orch', prompt: '' }));
    await pastFirstMinute(a);
    const stream = await a.events();
    opened.push(stream);
    if (!stream.open) throw new Error(`the stream did not open: ${stream.answer.status}`);

    // The orchestrator asks: the stream names what changed, and the phone follows. Among the other names its turn
    // brings (`state`, and from step 3d the thread of its Main), the two this test is about.
    fs.writeFileSync(path.join(sb.home, 'go'), '');
    await expect.poll(() => [...new Set(stream.names)].filter((n) => n === 'asks' || n === 'questions').sort(), { timeout: 30_000 }).toEqual(['asks', 'questions']);
    const asked = JSON.parse(fs.readFileSync(path.join(sb.home, 'asked.json'), 'utf8'));
    const asks = await a.follow('asks');
    const questions = await a.follow('questions');
    const ask = asks.answer?.body?.asks?.[0];
    const q = questions.answer?.body?.questions?.[0];
    const fields = { command: CALL.input.command, description: CALL.input.description };

    // An answer altered in transit fails the check.
    const real = questions.answer!.answer;
    const altered = a.verifies({ ...real, raw: real.raw.replace('Staging', 'Prod') });

    sb.keep({
      names: stream.names, asked,
      asks: { status: asks.answer?.status, signed: asks.answer?.signed, revocations: asks.answer?.revocations, body: asks.answer?.body },
      questions: { status: questions.answer?.status, signed: questions.answer?.signed, body: questions.answer?.body },
      fingerprint: fingerprintOf(CALL.tool, fields), altered,
    });

    expect(asked).toMatchObject({ success: true });
    expect(asks.answer).toMatchObject({ status: 200, signed: true, accepted: true, revocations: 0 });
    expect(asks.answer!.body.asks).toHaveLength(1);
    expect(ask).toMatchObject({
      agent: { id: 'orch', name: 'Release Orchestrator' }, project: 'tars', tool: 'Bash', toolUseId: 'toolu_phone',
    });
    // A handle of what was asked, never the fingerprint, which would check a guess at a masked secret.
    expect(ask.handle).toMatch(/^[0-9a-f]{64}$/);
    expect(ask.handle).not.toBe(fingerprintOf(CALL.tool, fields));
    expect(JSON.stringify(asks.answer!.body)).not.toContain(fingerprintOf(CALL.tool, fields));
    expect(ask.fingerprint).toBeUndefined();
    expect(ask.leftMs).toBeGreaterThan(0);
    expect(ask.leftMs).toBeLessThanOrEqual(10 * 60_000);
    expect(ask.withheld).toBeUndefined();
    expect(ask.cut).toBeUndefined();
    // Masked, cleaned, its lines kept apart, the subject's as the command's; and marked, since it held a zero-width.
    expect(JSON.stringify(ask)).not.toContain('AbCdEfGh');
    expect(ask.fields.command).not.toContain('\u{200b}');
    expect(ask.fields.command.split('\n')).toEqual([expect.stringMatching(/^npm run release -- --token /), 'rm -rf ~/build']);
    expect(ask.subject.split('\n')).toEqual([expect.stringMatching(/^npm run release -- --token /), 'rm -rf ~/build']);
    expect(ask.hidden).toBe(true);

    expect(questions.answer).toMatchObject({ status: 200, signed: true, accepted: true });
    expect(questions.answer!.body.questions).toHaveLength(1);
    expect(q).toMatchObject({
      id: asked.id, agent: { id: 'orch', name: 'Release Orchestrator' }, project: 'tars',
      question: 'Ship 2.0.7 to staging first?', context: 'The release gate passed.',
      options: [{ index: 0, label: 'Staging', line: 'the safe one' }, { index: 1, label: 'Prod' }],
    });
    expect(q.leftMs).toBeGreaterThan(0);
    expect(altered).toBe(false);
  } finally {
    for (const s of opened) s.close?.();
    await run.app.close();
    await removeHome(sb.home);
  }
});

const S1 = 'e2e00000-0000-4000-8000-00000000d001';
let line = 0;
const at = () => new Date(Date.UTC(2026, 11, 3, 10, 0, line)).toISOString();
const entry = () => `00000000-0000-4000-8000-${String(++line).padStart(12, '0')}`;
const userLine = (text: string) => ({ type: 'user', uuid: entry(), timestamp: at(), sessionId: S1, version: '2.1.296', message: { role: 'user', content: text } });
const saidLine = (content: unknown[]) => ({ type: 'assistant', uuid: entry(), timestamp: at(), sessionId: S1, version: '2.1.296', message: { role: 'assistant', content } });

test('a phone reads the fleet and a thread, masked and cleaned, and is told when they change', async () => {
  test.setTimeout(240_000);
  const sb = sandbox('dorothy-e2e-mobile-state-', 31595);
  const project = path.join(sb.home, 'projects', 'tars');
  fs.mkdirSync(project, { recursive: true });
  const seeded = (id: string, name: string, more: Record<string, unknown> = {}) => ({
    id, name, character: 'robot', provider: 'claude', model: 'opus', status: 'idle', role: 'worker', projectPath: project, skills: [],
    createdAt: '2026-12-03T08:00:00.000Z', lastActivity: '2026-12-03T08:00:00.000Z', ...more,
  });
  fs.writeFileSync(path.join(sb.home, '.tars', 'agents.json'), JSON.stringify([
    seeded('lead', 'Release Lead', { role: 'orchestrator', orchestratorMode: true, resumableSessionId: S1 }),
    seeded('w1', 'Docs Worker'),
  ], null, 2));
  fs.writeFileSync(path.join(sb.home, '.tars', 'projects.json'), JSON.stringify([project]));
  // Main's conversation, where Claude Code files it.
  const transcripts = path.join(sb.home, '.claude', 'projects', fs.realpathSync(project).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(transcripts, { recursive: true });
  fs.writeFileSync(path.join(transcripts, `${S1}.jsonl`), [
    userLine(`deploy with ${KEY}`),
    saidLine([{ type: 'text', text: 'first\u{200b} line\nsecond line' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }]),
    userLine('and the docs'),
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const run = await launch(sb);
  const opened: Array<{ close?: () => void }> = [];
  try {
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    await pair(run.page, a);
    // The window's Chat page lists the chats, which makes each project's Main.
    const listed = await run.page.evaluate(() => (window as unknown as { electronAPI: { chat: { list(): Promise<{ chats: Array<{ id: string; number: number }> }> } } })
      .electronAPI.chat.list());
    const main = listed.chats.find((c) => c.number === 1)!.id;
    await pastFirstMinute(a);

    const state = await a.request('GET', '/api/mobile/v1/state');
    const rows = (state.body?.threads ?? []) as Array<Record<string, unknown>>;
    const history = await a.request('GET', `/api/mobile/v1/threads/${main}/history`);
    const items = (history.body?.items ?? []) as Array<{ n: number; kind: string; text: string }>;
    const last = await a.request('GET', `/api/mobile/v1/threads/${main}/history?limit=1`);
    const unknown = await a.request('GET', '/api/mobile/v1/threads/00000000-0000-4000-8000-0000000000ff/history');

    // A change in the fleet: lead's status is emitted as hooks-routes emits it.
    const stream = await a.events();
    opened.push(stream);
    if (!stream.open) throw new Error(`the stream did not open: ${stream.answer.status}`);
    const dist = path.resolve('electron', 'dist');
    await run.app.evaluate((_e, { dist }) => {
      const req = process.mainModule!.require;
      req(`${dist}/services/agent-events.js`).agentStatusEmitter.emit('fleet-change', 'lead');
    }, { dist });
    await expect.poll(() => [...new Set(stream.names)].sort(), { timeout: 15_000 }).toEqual(['state', `thread ${main}`]);
    const followed = await a.follow(`thread ${main}`);

    sb.keep({
      main, state: { status: state.status, signed: state.signed, rows },
      history: { status: history.status, signed: history.signed, total: history.body?.total, items },
      last: { status: last.status, items: last.body?.items }, unknown: { status: unknown.status, signed: unknown.signed },
      names: stream.names, followed: { fetched: followed.fetched, status: followed.answer?.status, signed: followed.answer?.signed },
    });

    expect(state).toMatchObject({ status: 200, signed: true, accepted: true });
    expect(rows.map((r) => `${r.kind}:${r.id}`).sort()).toEqual([`chat:${main}`, 'agent:w1'].sort());
    expect(rows.find((r) => r.id === main)).toMatchObject({
      thread: main, name: 'Main', number: 1, project: 'tars', agent: { id: 'lead', name: 'Release Lead' }, provider: 'claude', model: 'opus',
    });
    expect(rows.find((r) => r.id === 'w1')).toMatchObject({ thread: null, name: 'Docs Worker', role: 'worker', status: 'idle' });
    expect(JSON.stringify(rows)).not.toContain(sb.home);

    expect(history).toMatchObject({ status: 200, signed: true, accepted: true });
    expect(JSON.stringify(items)).not.toContain('AbCdEfGh');
    expect(items.map((i) => i.kind)).toEqual(['user', 'text', 'tool', 'user']);
    expect(items[1].text).toBe('first line\nsecond line');
    expect(last.body?.items).toEqual([items[3]]);
    expect(unknown).toMatchObject({ status: 404, signed: true });
    expect(followed).toMatchObject({ fetched: `/api/mobile/v1/threads/${main}/history`, answer: { status: 200, signed: true } });
  } finally {
    for (const s of opened) s.close?.();
    await run.app.close();
    await removeHome(sb.home);
  }
});

/** A stand-in of an orchestrator's claude: registers its session, then, once `go` exists, asks the owner, then writes twice. */
function writer(home: string): string {
  return writeNodeCli(path.join(home, 'writer.cjs'), [
    "const fs = require('fs'); const crypto = require('crypto');",
    "if (process.argv.includes('--version')) { console.log('2.1.289 (Claude Code)'); process.exit(0); }",
    "const session = crypto.randomUUID();",
    `const GO = ${JSON.stringify(path.join(home, 'go'))};`,
    `const SENT = ${JSON.stringify(path.join(home, 'sent.json'))};`,
    `const KEY = ${JSON.stringify(KEY)};`,
    "const api = (route, body) => fetch(process.env.CLAUDE_MGR_API_URL + route, {",
    "  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN },",
    "  body: JSON.stringify(body),",
    "}).then(async r => ({ status: r.status, body: await r.json() }));",
    "const pause = ms => new Promise(r => setTimeout(r, ms));",
    "(async () => {",
    "  process.stdout.write('writer ready\\r\\n');",
    "  await api('/api/hooks/status', { agent_id: process.env.CLAUDE_AGENT_ID, session_id: session, status: 'idle', source: 'startup' });",
    "  while (!fs.existsSync(GO)) await pause(200);",
    "  const asked = await api('/api/user/ask', { question: 'Ship 2.0.7 to staging first?' });",
    "  const kept = await api('/api/telegram/send', { message: 'Release 2.0.7 is out, signed with ' + KEY });",
    "  const refused = await api('/api/telegram/send', { message: 'x'.repeat(5000) });",
    "  fs.writeFileSync(SENT, JSON.stringify({ asked, kept, refused }));",
    "})();",
    "process.stdin.resume();",
    '',
  ].join('\n'));
}

test('a phone and the window read the owner\'s inbox, each message with its sender from Tars\'s record', async () => {
  test.setTimeout(240_000);
  const sb = sandbox('dorothy-e2e-mobile-inbox-', 31596);
  const project = path.join(sb.home, 'projects', 'tars');
  fs.mkdirSync(project, { recursive: true });
  // Hermes on but unreachable: what is sent waits, as when Hermes is down, and the inbox has it.
  fs.writeFileSync(path.join(sb.home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, hermesRelayEnabled: true }));
  fs.writeFileSync(path.join(sb.home, '.tars', 'agents.json'), JSON.stringify([{
    id: 'orch', name: 'Release Orchestrator', character: 'robot', provider: 'claude', status: 'idle', role: 'orchestrator',
    projectPath: project, skills: [], cliPath: writer(sb.home),
    createdAt: '2026-12-03T08:00:00.000Z', lastActivity: '2026-12-03T08:00:00.000Z',
  }], null, 2));
  const run = await launch(sb);
  const opened: Array<{ close?: () => void }> = [];
  try {
    const a = new FakePhone({ base: sb.url, name: 'Phone A' });
    await pair(run.page, a);
    await run.page.evaluate(() => (window as unknown as { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } })
      .electronAPI.agent.start({ id: 'orch', prompt: '' }));
    await pastFirstMinute(a);
    const stream = await a.events();
    opened.push(stream);
    if (!stream.open) throw new Error(`the stream did not open: ${stream.answer.status}`);
    // The window counts what it is told of the inbox.
    await run.page.evaluate(() => {
      const w = window as unknown as { inboxTold: number; electronAPI: { inbox: { onChanged(cb: () => void): () => void } } };
      w.inboxTold = 0;
      w.electronAPI.inbox.onChanged(() => { w.inboxTold += 1; });
    });

    // The orchestrator asks the owner, then writes to them; then Tars sends a notice of its own, after it.
    fs.writeFileSync(path.join(sb.home, 'go'), '');
    await expect.poll(() => fs.existsSync(path.join(sb.home, 'sent.json')), { timeout: 30_000 }).toBe(true);
    const sent = JSON.parse(fs.readFileSync(path.join(sb.home, 'sent.json'), 'utf8'));
    const dist = path.resolve('electron', 'dist');
    await run.app.evaluate(async (_e, { dist }) => {
      const req = process.mainModule!.require;
      await req(`${dist}/services/hermes-relay.js`).tellUser('Tars: the nightly check passed.');
    }, { dist });
    await expect.poll(() => stream.names.includes('inbox'), { timeout: 15_000 }).toBe(true);
    const read = await a.follow('inbox');
    const items = (read.answer?.body?.items ?? []) as Array<{ kind: string; from: Record<string, unknown>; text: string; project?: string }>;
    const windowItems = await run.page.evaluate(() => (window as unknown as { electronAPI: { inbox: { list(): Promise<unknown[]> } } })
      .electronAPI.inbox.list());
    const told = () => run.page.evaluate(() => (window as unknown as { inboxTold: number }).inboxTold);
    await expect.poll(told, { timeout: 10_000 }).toBe(3);

    sb.keep({ sent, names: stream.names, inbox: { status: read.answer?.status, signed: read.answer?.signed, items }, windowItems, windowTold: await told() });

    expect(sent.asked).toMatchObject({ status: 200, body: { success: true } });
    expect(sent.kept).toMatchObject({ status: 202, body: { queued: true } });
    expect(sent.refused.status).toBe(503);
    expect(read.answer).toMatchObject({ status: 200, signed: true, accepted: true });
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ kind: 'report', from: { kind: 'tars' }, text: 'Tars: the nightly check passed.' });
    expect(items[1]).toMatchObject({ kind: 'report', project: 'tars', from: { kind: 'agent', id: 'orch', name: 'Release Orchestrator' } });
    expect(items[1].text).toMatch(/Release 2\.0\.7 is out, signed with /);
    expect(items[2]).toMatchObject({ kind: 'question', project: 'tars', from: { kind: 'agent', id: 'orch', name: 'Release Orchestrator' } });
    expect(items[2].text).toContain('Ship 2.0.7 to staging first?');
    expect(JSON.stringify(items)).not.toContain('AbCdEfGh');
    expect(windowItems).toEqual(items);
  } finally {
    for (const s of opened) s.close?.();
    await run.app.close();
    await removeHome(sb.home);
  }
});
