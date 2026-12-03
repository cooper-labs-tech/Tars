import { test, expect, _electron as electron, type Page } from '@playwright/test';
import * as fs from 'fs';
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
