import { test, expect, _electron as electron, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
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
