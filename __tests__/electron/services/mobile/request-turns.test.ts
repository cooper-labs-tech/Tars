/**
 * A paired phone's request across the sealed registry's turns (the Audit's S1 on #803, reports/audit-803.md). Written
 * before the code, failures first, on 2026-12-06.
 *
 * Since #803 the registry answers in turns of its own: the proof is checked against the phone read in one (`lookup`),
 * the request's `touch` runs in a second, and the route after it. Before #803 the three were one synchronous stretch.
 * The ways the request can fail:
 *  1. A window revoke whose turn falls between the proof's check and the request's touch completes (the window says
 *     the phone is revoked), and the act still runs: an approval, or a message sent as the owner.
 *  2. That phone is refused in a way it cannot act on: it must get the 410 with its standing, signed by the Mac with
 *     the count of revocations the revoke raised, as a revoked phone's proof gets, so the app forgets the computer.
 *  3. "Forget all phones" in the same place: the phone is gone from the record, and the act still runs. It is refused
 *     flat, never signed (401), as a phone the record does not hold is (the Mac key is a new one).
 *  4. A phone still live is refused, or its last use is no longer written (at most once a minute) by the touch.
 *
 * The request is driven through the phones' own HTTP handler, with the real registry, sealed store and proof checker;
 * the seal is held open at the test's word, so the revoke is queued while the proof's read is under way. The acts are
 * stood in for by one that notes it ran: what is asserted is the answer the phone gets, and whether the act ran.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';

const held = vi.hoisted(() => ({ svc: null as unknown, acts: [] as string[] }));

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../../../electron/core/agent-manager', () => ({ agents: new Map() }));
vi.mock('../../../../electron/services/mobile/mobile-service', () => ({ mobileService: () => held.svc }));
vi.mock('../../../../electron/services/mobile/phone-acts', () => ({
  answerAsk: (_phone: unknown, agentId: string) => { held.acts.push(`allow ${agentId}`); return { status: 200, body: { state: 'allowed' } }; },
  answerQuestion: async () => { held.acts.push('answer'); return { status: 200, body: {} }; },
  sendMessage: async () => { held.acts.push('message'); return { status: 200, body: {} }; },
}));

import { sealedStore, e2eSealBackend, type SealBackend } from '../../../../electron/services/sealed-store';
import { deviceRegistry, type MobileDevice } from '../../../../electron/services/mobile/device-registry';
import { proofVerifier } from '../../../../electron/services/mobile/device-auth';
import { b64u, canonicalOf, pointOf, signRaw, verifyAnswer } from '../../../../electron/services/mobile/pair-crypto';
import { handleMobileRequest } from '../../../../electron/services/mobile/mobile-http';

const keyPair = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The E2E suite's backend, each open held while `holding`, until `release()`. */
function heldOpens(dir: string) {
  const base = e2eSealBackend(path.join(dir, 'key'));
  const waiting: Array<() => void> = [];
  const state = { holding: false };
  const backend: SealBackend = {
    available: base.available,
    encrypt: (plain) => base.encrypt(plain),
    async decrypt(sealed) {
      if (state.holding) await new Promise<void>((r) => waiting.push(r));
      return base.decrypt(sealed);
    },
  };
  return {
    backend,
    hold: () => { state.holding = true; },
    held: () => waiting.length,
    release: () => { state.holding = false; for (const go of waiting.splice(0)) go(); },
  };
}

describe('a phone\'s act across the registry\'s turns', () => {
  let t = 0;
  let dir = '';
  let server: http.Server;
  let base = '';
  let opens: ReturnType<typeof heldOpens>;
  let registry: ReturnType<typeof deviceRegistry>;
  let phone: { id: string; act: crypto.KeyObject };

  beforeEach(async () => {
    t = Date.now();
    held.acts = [];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-mobile-turns-'));
    opens = heldOpens(dir);
    registry = deviceRegistry(sealedStore(path.join(dir, 'mobile-devices.sealed'), opens.backend), { now: () => t });
    // Past Tars's first minute, when a phone's proofs are taken.
    const verifier = proofVerifier({ now: () => t, startedAt: t - 120_000, find: (id) => registry.lookup(id) });
    held.svc = { registry, verifier, macName: 'mac', version: '0.0.0' };
    const read = keyPair();
    const act = keyPair();
    const added = await registry.add({
      name: 'iPhone', platform: 'ios', readKey: b64u.encode(pointOf(read.publicKey)), actKey: b64u.encode(pointOf(act.publicKey)),
      rights: ['read', 'write', 'answer'] as MobileDevice['rights'], pushToken: 'a1'.repeat(32),
    });
    if (!added.ok) throw new Error(added.why);
    phone = { id: added.device.id, act: act.privateKey };
    server = http.createServer((req, res) => { void handleMobileRequest(req, res); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    opens.release();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  /** An approval of agent "worker"'s held call, signed by the act key, with the canonical string the phone keeps. */
  function approve() {
    const p = '/api/mobile/v1/asks/worker';
    const body = '{"decision":"allow"}';
    const fields = { m: 'POST', p, t: Math.floor(t / 1000), n: b64u.encode(crypto.randomBytes(16)), h: b64u.encode(crypto.createHash('sha256').update(body).digest()) };
    const header = b64u.encode(Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'tars-proof', kid: 'act' })));
    const payload = b64u.encode(Buffer.from(JSON.stringify({ d: phone.id, ...fields })));
    const proof = `${header}.${payload}.${b64u.encode(signRaw(phone.act, Buffer.from(`${header}.${payload}`)))}`;
    const sent = fetch(`${base}${p}`, { method: 'POST', body, headers: { 'Tars-Device': phone.id, 'Tars-Proof': proof, 'Content-Type': 'application/json' } });
    return { sent, canonical: canonicalOf(fields) };
  }

  /** Sends the approval with the proof's read held open, runs `between` once that read waits, then lets it go on. */
  async function withStepBetween(between: () => Promise<unknown>) {
    opens.hold();
    const { sent, canonical } = approve();
    for (let i = 0; i < 400 && opens.held() === 0; i++) await pause(5);
    expect(opens.held()).toBe(1);
    const step = between();
    opens.release();
    expect(await step).toMatchObject({ ok: true });
    const res = await sent;
    return { res, canonical, text: await res.text() };
  }

  it('1 and 2. a revoke landing between the proof\'s check and the act: the act does not run, and the phone gets its signed 410', async () => {
    const { res, canonical, text } = await withStepBetween(() => registry.revoke(phone.id));
    expect(held.acts).toEqual([]);
    expect(res.status).toBe(410);
    expect(JSON.parse(text)).toEqual({ state: 'revoked' });
    const mac = await registry.macKey();
    if (!mac.ok) throw new Error(mac.why);
    expect(mac.revocations).toBe(1);
    expect(res.headers.get('tars-revocations')).toBe('1');
    const signature = res.headers.get('tars-answer-signature') ?? '';
    expect(verifyAnswer(mac.point, { deviceId: phone.id, canonical, status: 410, revocations: 1, body: text }, signature)).toBe(true);
  });

  it('3. "Forget all phones" landing in the same place: the act does not run, and the refusal is flat, never signed', async () => {
    const { res, text } = await withStepBetween(() => registry.forgetAll());
    expect(held.acts).toEqual([]);
    expect(res.status).toBe(401);
    expect(JSON.parse(text)).toEqual({ error: 'Unauthorized' });
    expect(res.headers.get('tars-answer-signature')).toBeNull();
  });

  it('4. a phone still live acts once, and its last use is written when a minute has passed', async () => {
    t += 61_000;
    const { sent } = approve();
    const res = await sent;
    expect(res.status).toBe(200);
    expect(held.acts).toEqual(['allow worker']);
    expect((await registry.lookup(phone.id))?.lastSeenAt).toBe(t);
  });
});
