/**
 * The paired phones: their sealed registry, the proof every request carries, the Mac's signed answers
 * (reports/mobile/PLAN.md § 2.2 steps 6 to 9, PR 1; the Audit's M2 and M7). Written before the code, failures first.
 *
 * How the code can fail:
 *  1. The registry is kept where an agent can write it in clear: a plain file is read as one, so an agent appends
 *     its own phone (M2).
 *  2. A sealed registry edited by hand (a device added, a key swapped, a `revokedAt` removed) is read, instead of
 *     refused with why.
 *  3. The Mac's pairing key is made again at each start, so every phone's pinned key breaks; or it is kept outside
 *     the sealed registry.
 *  4. More than 3 phones are kept, a revoked phone still answers, or a phone unused for 30 days does.
 *  5. "Forget all phones" leaves one behind, or keeps the Mac key whose registry could not be read.
 *  6. A request is taken without its device and proof headers, with a proof not signed by the device's key, or with
 *     a proof whose device, method, path or body differ from the request's (M7).
 *  7. The path is read two ways: the proof names one spelling and the route reads another (a decoded `%2F`).
 *  8. A proof older or newer than 60 s, or dated before Tars's start or in its first minute, is taken: a request made
 *     just before a restart, by a phone whose clock runs up to 60 s ahead, replayed after it, since the nonce memory
 *     dies with the restart (the Audit's L2 of #747).
 *  9. The same proof is taken twice (replay).
 * 10. An act signed by the read key is taken (the act key is the one whose every use asks Face ID).
 * 11. A right the phone was not paired with is not refused, or is refused as if the proof were bad.
 * 12. The Mac's answer is not signed, or its signature holds for another body, another status, another device or
 *     another request (the Audit's S6: the tag, `tars-answer-v2` since PR 3 (item 25), the device id, the request's
 *     canonical string, the status, the count of revocations and the body).
 * 13. A request whose proof did not verify gets a signed answer: an agent that saw a nonce would then hold a signed
 *     "revoked" for it, and unpair the phone (S6). The verifier gives the canonical string only to a proof that held.
 * 14. A revoked or lapsed phone is answered as if it were unknown, so it never learns to forget the computer; or it is
 *     told "revoked" without its proof holding. Its proof checked against its own keys, it gets 410 and its
 *     standing, which the Mac signs (S6: the app forgets the computer only on a signed "revoked").
 *
 * Added for the Audit's gate of #747, before their code:
 * 15. An older copy of the sealed registry, put back in its place while Tars runs, is read: a phone revoked since
 *     answers again (S15). Tars must keep the highest generation it read or wrote in this run, refuse a lower one with
 *     why, and still let "Forget all phones" start again.
 * 16. A registry changed inside its seal is read: on a backend that only encrypts (AES-CBC, no MAC), a flipped byte can
 *     decrypt into a changed record. A byte flipped anywhere must be refused: by the sealed store's digest since #726
 *     (S16; the record's own digest until then).
 * 17. A push token outside its store's alphabet is kept: hex for APNs, FCM's own characters for Android (N13).
 * 18. After a restart, "Forget all phones" writes a generation below the record it replaces when Tars could not read
 *     that record (damaged, or put back): a copy from before put back after it then opens while Tars runs (S15).
 * 19. An older copy refused while Tars runs stays on disk, and a restart reads it: words that leave the owner to restart
 *     bring back the phone revoked since. They must point to "Forget all phones", and never to a restart (N18).
 *
 * Added for the count of revocations (PR 3; the Audit's M14, N21 and N25 on the plan), before its code:
 * 20. The count is lost or made up: a write drops it (`save()` writes its fields by name), or a record whose count is
 *     missing, negative, fractional or past a safe integer opens.
 * 21. Something other than the window's revoke moves it, up or down: a touch, a pairing, a phone's own unpair, a lapse.
 *     A phone's own unpair still ends that phone.
 * 22. The window's revoke raises it by other than one, or a revoke of a phone unknown or already revoked raises it.
 *     The key and the count an answer is signed with come from one read of the record (`macKey()`).
 * 23. "Forget all phones" keeps the count: the new record starts at 0, with a new Mac key.
 * 24. A phone's answer is signed without the count, or with it where another field could take its place: under
 *     `tars-answer-v2`, the count a decimal on its own line after the status; a count that is not a safe whole number
 *     of 0 or more is never signed; v1's input verifies nothing.
 * 25. A pairing answer is signed without the count: under `tars-pair-v2/answer`, the count on its own line after the
 *     status, before the request's and the answer's digests.
 *
 * Added for safeStorage's async calls (the Audit's section 3 on Electron 45, conditions 1 and 3), before their code,
 * on 2026-12-06. A read and the write after it are no longer one synchronous stretch:
 * 26. A touch reads the record, a revoke reads, changes and writes it, then the touch writes its older copy over it:
 *     the revoked phone answers again, under a higher generation.
 * 27. Saves that overlap write the same generation, or lose a change: three pairings at once keep fewer than three
 *     phones, or one of them is refused as an older copy that nobody put back.
 * 28. A store that cannot open the record for now (a locked keychain) reads as damaged or sends the owner to "Forget
 *     all phones"; or a step writes over the record it could not open: a pairing, a touch, a revoke, or the Mac key
 *     made again. Once the store opens again, the record reads as before.
 * 29. With the registry read asynchronously, one proof checked twice at once passes twice: the nonce noted only after
 *     a wait that the second check also went through.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sealedStore, e2eSealBackend, type SealBackend } from '../../../../electron/services/sealed-store';
import { deviceRegistry, MAX_DEVICES, LAPSE_MS, type MobileDevice } from '../../../../electron/services/mobile/device-registry';
import { proofVerifier } from '../../../../electron/services/mobile/device-auth';
import { pointOf, signRaw, verifyRaw, signAnswer, verifyAnswer, signPairAnswer, b64u } from '../../../../electron/services/mobile/pair-crypto';

const keyPair = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });

/** A push token as APNs issues one: 32 bytes in hex. */
const APNS_TOKEN = 'a1'.repeat(32);

/** A backend that only encrypts (AES-CBC, no MAC): the sealed store's digest is what refuses an edit. */
function encryptOnlyBackend(): SealBackend {
  const key = crypto.randomBytes(32);
  return {
    available: async () => ({ ok: true }),
    async encrypt(plain) {
      const iv = crypto.randomBytes(16);
      const c = crypto.createCipheriv('aes-256-cbc', key, iv);
      return Buffer.concat([iv, c.update(plain, 'utf8'), c.final()]);
    },
    async decrypt(sealed) {
      const d = crypto.createDecipheriv('aes-256-cbc', key, sealed.subarray(0, 16));
      return { plain: Buffer.concat([d.update(sealed.subarray(16)), d.final()]).toString('utf8'), reseal: false };
    },
  };
}

function store(backend?: SealBackend) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-mobile-registry-'));
  const file = path.join(dir, 'mobile-devices.sealed');
  return { dir, file, sealed: sealedStore(file, backend ?? e2eSealBackend(path.join(dir, 'key'))) };
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await pause(5); };

/**
 * The E2E suite's backend, each seal held at the test's word once `hold()` is called: an async seal leaves a gap
 * between a read and the write after it, which the cases below open wide (a step that read the record waits to write
 * it). Each open takes a little time, so steps that are not queued overlap. A store that is `locked` refuses to open,
 * as Electron's async decrypt says a locked keychain (`isTemporarilyUnavailable`).
 */
function heldBackend(dir: string) {
  const base = e2eSealBackend(path.join(dir, 'key'));
  const holds: Array<() => void> = [];
  const state = { holding: false, locked: false, sealedGens: [] as number[] };
  const backend: SealBackend = {
    available: base.available,
    async encrypt(plain) {
      state.sealedGens.push((JSON.parse(plain.slice(64)) as { gen: number }).gen);
      if (state.holding) await new Promise<void>((r) => holds.push(r));
      return base.encrypt(plain);
    },
    async decrypt(sealed) {
      if (state.locked) throw Object.assign(new Error('The keychain is locked'), { isTemporarilyUnavailable: true });
      const opened = await base.decrypt(sealed);
      await pause(1);
      return opened;
    },
  };
  return {
    backend,
    state,
    waiting: () => holds.length,
    hold: () => { state.holding = true; },
    /** The open held last goes on; the others wait. */
    releaseNewest: () => holds.pop()?.(),
    releaseAll: () => { state.holding = false; for (const f of holds.splice(0)) f(); },
  };
}

function newDevice(over: Partial<MobileDevice> = {}) {
  const read = keyPair();
  const act = keyPair();
  return {
    keys: { read, act },
    device: {
      name: 'iPhone', platform: 'ios' as const, readKey: b64u.encode(pointOf(read.publicKey)), actKey: b64u.encode(pointOf(act.publicKey)),
      rights: ['read', 'write', 'answer'] as MobileDevice['rights'], pushToken: APNS_TOKEN, ...over,
    },
  };
}

describe('the registry of paired phones', () => {
  let t = 10_000_000;
  const now = () => t;
  beforeEach(() => { t = 10_000_000; });

  it('1. a plain registry file is refused with why, never read', async () => {
    const s = store();
    const { device } = newDevice();
    fs.writeFileSync(s.file, JSON.stringify({ v: 1, devices: [{ ...device, id: 'planted', pairedAt: 1, lastSeenAt: t }] }));
    const r = deviceRegistry(s.sealed, { now });
    const active = await r.active();
    expect(active.ok).toBe(false);
    if (!active.ok) expect(active.why).toMatch(/not sealed/);
    expect(await r.find('planted')).toBeUndefined();
  });

  it('2. a sealed registry edited by hand is refused with why', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const added = await r.add(newDevice().device);
    expect(added.ok).toBe(true);
    const raw = fs.readFileSync(s.file, 'utf8');
    const head = raw.slice(0, raw.indexOf(':') + 1);
    const bytes = Buffer.from(raw.slice(head.length), 'base64');
    for (const at of [20, Math.floor(bytes.length / 2), bytes.length - 1]) {
      const edited = Buffer.from(bytes);
      edited[at] ^= 0x01;
      fs.writeFileSync(s.file, head + edited.toString('base64'));
      const back = await deviceRegistry(s.sealed, { now }).active();
      expect(back.ok, `byte ${at}`).toBe(false);
    }
  });

  it('3. the Mac key is made once and kept in the sealed registry', async () => {
    const s = store();
    const first = await deviceRegistry(s.sealed, { now }).macKey();
    const second = await deviceRegistry(s.sealed, { now }).macKey();
    if (!first.ok || !second.ok) throw new Error('mac key');
    expect(second.point.equals(first.point)).toBe(true);
    expect(fs.readFileSync(s.file, 'utf8')).not.toContain(b64u.encode(first.point));
  });

  it('4. at most 3 phones; a revoked one and one unused for 30 days answer nothing', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const ids: string[] = [];
    for (let i = 0; i < MAX_DEVICES; i++) {
      const a = await r.add(newDevice({ name: `p${i}` }).device);
      if (!a.ok) throw new Error(a.why);
      ids.push(a.device.id);
    }
    expect((await r.add(newDevice().device)).ok).toBe(false);
    expect((await r.revoke(ids[0])).ok).toBe(true);
    expect(await r.find(ids[0])).toBeUndefined();
    expect(await deviceRegistry(s.sealed, { now }).find(ids[0])).toBeUndefined();
    expect((await r.find(ids[1]))?.name).toBe('p1');
    t += LAPSE_MS + 1;
    expect(await r.find(ids[1])).toBeUndefined();
    const active = await r.active();
    expect(active.ok && active.devices.length).toBe(0);
  });

  it('5. forgetting all phones leaves none, and a fresh Mac key when the registry could not be read', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const key = await r.macKey();
    await r.add(newDevice().device);
    fs.writeFileSync(s.file, 'damaged');
    expect((await r.active()).ok).toBe(false);
    expect((await r.forgetAll()).ok).toBe(true);
    const after = deviceRegistry(s.sealed, { now });
    const active = await after.active();
    expect(active.ok && active.devices.length).toBe(0);
    const fresh = await after.macKey();
    if (!key.ok || !fresh.ok) throw new Error('mac key');
    expect(fresh.point.equals(key.point)).toBe(false);
  });

  it('15. an older copy put back while Tars runs is refused with why, and "forget all" still starts again', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const a = await r.add(newDevice({ name: 'kept' }).device);
    const b = await r.add(newDevice({ name: 'lost' }).device);
    if (!a.ok || !b.ok) throw new Error('add');
    const older = fs.readFileSync(s.file);
    expect((await r.revoke(b.device.id)).ok).toBe(true);
    fs.writeFileSync(s.file, older);
    const active = await r.active();
    expect(active.ok).toBe(false);
    if (!active.ok) expect(active.why).toMatch(/older/);
    expect(await r.lookup(b.device.id)).toBeUndefined();
    expect(await r.find(b.device.id)).toBeUndefined();
    expect((await r.add(newDevice().device)).ok).toBe(false);
    expect((await r.forgetAll()).ok).toBe(true);
    expect(await r.active()).toEqual({ ok: true, devices: [] });
    fs.writeFileSync(s.file, older);
    expect((await r.active()).ok).toBe(false);
  });

  it('16. on a store that only encrypts, every byte flipped is refused', async () => {
    const s = store(encryptOnlyBackend());
    const r = deviceRegistry(s.sealed, { now });
    const a = await r.add(newDevice().device);
    if (!a.ok) throw new Error(a.why);
    expect((await r.revoke(a.device.id)).ok).toBe(true);
    const raw = fs.readFileSync(s.file, 'utf8');
    const head = raw.slice(0, raw.indexOf(':') + 1);
    const bytes = Buffer.from(raw.slice(head.length), 'base64');
    const opened: number[] = [];
    for (let at = 0; at < bytes.length; at++) {
      const edited = Buffer.from(bytes);
      edited[at] ^= 0x01;
      fs.writeFileSync(s.file, head + edited.toString('base64'));
      if ((await deviceRegistry(s.sealed, { now }).active()).ok) opened.push(at);
    }
    expect(opened, `bytes whose flip still opened, of ${bytes.length}`).toEqual([]);
  });

  it('17. a push token outside its store\'s alphabet is refused', async () => {
    const r = deviceRegistry(store().sealed, { now });
    for (const bad of ['tok', 'a1'.repeat(31), `${'a1'.repeat(32)} `, `${'a1'.repeat(31)}zz`, 'a1'.repeat(101)]) {
      expect((await r.add(newDevice({ pushToken: bad }).device)).ok, bad).toBe(false);
    }
    expect((await r.add(newDevice({ platform: 'android', pushToken: `${'x'.repeat(40)}${String.fromCodePoint(0x202e)}` }).device)).ok).toBe(false);
    expect((await r.add(newDevice({ platform: 'android', pushToken: `fXk3:APA91b${'Qz_-9'.repeat(28)}` }).device)).ok).toBe(true);
    expect((await r.add(newDevice({ pushToken: 'A1'.repeat(32) }).device)).ok).toBe(true);
    expect((await r.add(newDevice({ pushToken: undefined }).device)).ok).toBe(true);
  });

  it('18. after a restart, "forget all" writes above every record before it, even one that did not open', async () => {
    const s = store();
    const before = deviceRegistry(s.sealed, { now });
    const a = await before.add(newDevice().device);
    if (!a.ok) throw new Error(a.why);
    const older = fs.readFileSync(s.file);
    fs.writeFileSync(s.file, 'damaged');
    t += 60_000;
    const r = deviceRegistry(s.sealed, { now });
    expect((await r.active()).ok).toBe(false);
    expect((await r.forgetAll()).ok).toBe(true);
    fs.writeFileSync(s.file, older);
    const back = await r.active();
    expect(back.ok).toBe(false);
    if (!back.ok) expect(back.why).toMatch(/older/);
    expect(await r.find(a.device.id)).toBeUndefined();
  });

  it('19. an older copy refused while Tars runs tells the owner to forget all phones, not to restart', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const b = await r.add(newDevice({ name: 'lost' }).device);
    if (!b.ok) throw new Error(b.why);
    const older = fs.readFileSync(s.file);
    expect((await r.revoke(b.device.id)).ok).toBe(true);
    fs.writeFileSync(s.file, older);
    const refused = await r.active();
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.why).toMatch(/Forget all phones/);
    expect(refused.why).not.toMatch(/restart/i);
  });

  /** The count as an answer would be signed with it: one read, with the key. */
  const countOf = async (r: ReturnType<typeof deviceRegistry>) => {
    const k = await r.macKey();
    if (!k.ok) throw new Error(k.why);
    return k.revocations;
  };

  it('20. the count is kept by every write, and a record whose count is not a whole number of 0 or more is refused', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const a = await r.add(newDevice({ name: 'a' }).device);
    const b = await r.add(newDevice({ name: 'b' }).device);
    if (!a.ok || !b.ok) throw new Error('not added');
    expect((await r.revoke(b.device.id)).ok).toBe(true);
    t += 61_000;
    await r.touch(a.device.id);
    expect((await r.add(newDevice({ name: 'c' }).device)).ok).toBe(true);
    expect(await countOf(deviceRegistry(s.sealed, { now }))).toBe(1);

    const read = await s.sealed.read();
    if (!read.ok || read.value === null) throw new Error('no record');
    const record = JSON.parse(read.value) as Record<string, unknown>;
    const without = { ...record };
    delete without.revocations;
    for (const bad of [without, { ...record, revocations: -1 }, { ...record, revocations: 1.5 }, { ...record, revocations: 2 ** 53 }, { ...record, revocations: '1' }]) {
      expect((await s.sealed.write(JSON.stringify(bad))).ok).toBe(true);
      const opened = await deviceRegistry(s.sealed, { now }).active();
      expect(opened.ok, JSON.stringify(bad.revocations)).toBe(false);
    }
  });

  it('21. a touch, a pairing, a phone\'s own unpair and a lapse leave the count as it is', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const ids: string[] = [];
    for (const name of ['a', 'b', 'c']) {
      const added = await r.add(newDevice({ name }).device);
      if (!added.ok) throw new Error(added.why);
      ids.push(added.device.id);
    }
    expect(await countOf(r)).toBe(0);
    expect((await r.revoke(ids[0])).ok).toBe(true);
    expect(await countOf(r)).toBe(1);
    t += 61_000;
    await r.touch(ids[1]);
    expect(await countOf(r)).toBe(1);
    expect((await r.unpair(ids[2])).ok).toBe(true);
    expect(await r.find(ids[2])).toBeUndefined();
    expect(await countOf(r)).toBe(1);
    expect((await r.add(newDevice({ name: 'd' }).device)).ok).toBe(true);
    expect(await countOf(r)).toBe(1);
    t += LAPSE_MS + 1;
    expect(await r.find(ids[1])).toBeUndefined();
    expect((await r.add(newDevice({ name: 'e' }).device)).ok).toBe(true);
    expect(await countOf(deviceRegistry(s.sealed, { now }))).toBe(1);
  });

  it('22. the window\'s revoke raises the count by one, and only for a phone it revokes', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const a = await r.add(newDevice({ name: 'a' }).device);
    const b = await r.add(newDevice({ name: 'b' }).device);
    if (!a.ok || !b.ok) throw new Error('not added');
    const before = await r.macKey();
    if (!before.ok) throw new Error(before.why);
    expect((await r.revoke(a.device.id)).ok).toBe(true);
    expect((await r.revoke(a.device.id)).ok).toBe(false);
    expect((await r.revoke('dv_unknownphone')).ok).toBe(false);
    expect(await countOf(r)).toBe(1);
    expect((await r.revoke(b.device.id)).ok).toBe(true);
    const after = await r.macKey();
    if (!after.ok) throw new Error(after.why);
    expect(after.revocations).toBe(2);
    expect(after.point.equals(before.point)).toBe(true);
  });

  it('23. "forget all phones" starts a new record at 0, with a new Mac key', async () => {
    const s = store();
    const r = deviceRegistry(s.sealed, { now });
    const a = await r.add(newDevice().device);
    if (!a.ok) throw new Error(a.why);
    expect((await r.revoke(a.device.id)).ok).toBe(true);
    const old = await r.macKey();
    if (!old.ok) throw new Error(old.why);
    expect((await r.forgetAll()).ok).toBe(true);
    const fresh = await deviceRegistry(s.sealed, { now }).macKey();
    if (!fresh.ok) throw new Error(fresh.why);
    expect(fresh.revocations).toBe(0);
    expect(fresh.point.equals(old.point)).toBe(false);
  });

  it('26. a revoke racing a touch keeps the revocation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-mobile-registry-'));
    const held = heldBackend(dir);
    const r = deviceRegistry(sealedStore(path.join(dir, 'mobile-devices.sealed'), held.backend), { now });
    const a = await r.add(newDevice().device);
    if (!a.ok) throw new Error(a.why);
    // Past a minute, so the touch writes.
    t += 61_000;
    held.hold();
    const touching = r.touch(a.device.id);
    const revoking = r.revoke(a.device.id);
    await until(() => held.waiting() >= 1);
    await pause(30);
    // Had both read the record and waited to write it, the revoke would write first, and the touch its older copy after.
    held.releaseNewest();
    await pause(30);
    held.releaseAll();
    await touching;
    expect(await revoking).toEqual({ ok: true });
    expect(await r.find(a.device.id)).toBeUndefined();
    expect((await r.lookup(a.device.id))?.revokedAt).toBe(t);
    const later = deviceRegistry(sealedStore(path.join(dir, 'mobile-devices.sealed'), held.backend), { now });
    expect(await later.find(a.device.id)).toBeUndefined();
    expect(await countOf(later)).toBe(1);
  });

  it('27. saves that overlap each write a generation above the last, and keep every change', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-mobile-registry-'));
    const held = heldBackend(dir);
    const r = deviceRegistry(sealedStore(path.join(dir, 'mobile-devices.sealed'), held.backend), { now });
    expect((await r.macKey()).ok).toBe(true);
    const added = await Promise.all([r.add(newDevice({ name: 'a' }).device), r.add(newDevice({ name: 'b' }).device), r.add(newDevice({ name: 'c' }).device)]);
    expect(added.map((x) => x.ok)).toEqual([true, true, true]);
    const gens = held.state.sealedGens;
    expect(gens.length).toBe(4);
    for (let i = 1; i < gens.length; i++) expect(gens[i], `write ${i}`).toBeGreaterThan(gens[i - 1]);
    const active = await r.active();
    expect(active.ok && active.devices.map((d) => d.name).sort()).toEqual(['a', 'b', 'c']);
  });

  it('28. a store locked for now: said so, and nothing written over the record it could not open', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-mobile-registry-'));
    const file = path.join(dir, 'mobile-devices.sealed');
    const held = heldBackend(dir);
    const r = deviceRegistry(sealedStore(file, held.backend), { now });
    const a = await r.add(newDevice().device);
    if (!a.ok) throw new Error(a.why);
    const before = fs.readFileSync(file);
    held.state.locked = true;
    t += 61_000;
    const active = await r.active();
    expect(active.ok).toBe(false);
    if (active.ok) return;
    expect(active.why).not.toMatch(/damaged|Connect again|Forget all phones/);
    expect('temporary' in active && active.temporary).toBe(true);
    await r.touch(a.device.id);
    expect((await r.add(newDevice().device)).ok).toBe(false);
    expect((await r.revoke(a.device.id)).ok).toBe(false);
    expect((await r.unpair(a.device.id)).ok).toBe(false);
    expect((await r.macKey()).ok).toBe(false);
    expect(await r.find(a.device.id)).toBeUndefined();
    expect(fs.readFileSync(file)).toEqual(before);
    held.state.locked = false;
    expect((await r.find(a.device.id))?.id).toBe(a.device.id);
  });
});

describe('the count signed into every answer', () => {
  const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest();
  const mac = keyPair();
  const point = pointOf(mac.publicKey);
  const answer = { deviceId: 'dv1', canonical: 'GET\n/api/mobile/v1/state\n1700000000\nnonce\nhash', status: 200, revocations: 7, body: '{"ok":true}' };

  it('24. a phone\'s answer: tars-answer-v2, the count a decimal on its own line after the status', () => {
    // The input written out here, apart from the code: a signature over it is the code's own.
    const v2 = Buffer.concat([Buffer.from(`tars-answer-v2\ndv1\n${answer.canonical}\n200\n7\n`, 'utf8'), sha(answer.body)]);
    expect(verifyAnswer(point, answer, b64u.encode(signRaw(mac.privateKey, v2)))).toBe(true);
    const sig = signAnswer(mac.privateKey, answer);
    expect(verifyAnswer(point, { ...answer, revocations: 6 }, sig)).toBe(false);
    expect(verifyAnswer(point, { ...answer, revocations: 70 }, sig)).toBe(false);
    const v1 = Buffer.concat([Buffer.from(`tars-answer-v1\ndv1\n${answer.canonical}\n200\n`, 'utf8'), sha(answer.body)]);
    expect(verifyAnswer(point, answer, b64u.encode(signRaw(mac.privateKey, v1)))).toBe(false);
    for (const bad of [-1, 1.5, 2 ** 53, Number.NaN]) expect(() => signAnswer(mac.privateKey, { ...answer, revocations: bad }), String(bad)).toThrow();
  });

  it('25. a pairing answer: tars-pair-v2/answer, the count on its own line after the status', () => {
    const request = Buffer.from('{"step":"wait"}');
    const body = '{"state":"approved"}';
    const sig = signPairAnswer(mac.privateKey, request, 200, 3, body);
    const v2 = Buffer.concat([Buffer.from('tars-pair-v2/answer\n200\n3\n', 'utf8'), sha(request), sha(body)]);
    expect(verifyRaw(point, v2, b64u.decode(sig, 64))).toBe(true);
    const v1 = Buffer.concat([Buffer.from('tars-pair-v1/answer\n200\n', 'utf8'), sha(request), sha(body)]);
    expect(verifyRaw(point, v1, b64u.decode(sig, 64))).toBe(false);
    for (const bad of [-1, 0.5, 2 ** 53]) expect(() => signPairAnswer(mac.privateKey, request, 200, bad, body), String(bad)).toThrow();
  });
});

describe('the proof every request carries', () => {
  const startedAt = 50_000_000;
  // Past Tars's first minute, when a phone's proofs are taken (item 8).
  let t = startedAt + 120_000;
  let devices: Map<string, MobileDevice>;
  let keys: ReturnType<typeof newDevice>['keys'];
  // One verifier per case: its memory of nonces is what a replay meets.
  let current: ReturnType<typeof proofVerifier>;
  const verifier = () => current;

  beforeEach(() => {
    t = startedAt + 120_000;
    const made = newDevice({ rights: ['read', 'answer'] });
    keys = made.keys;
    devices = new Map([['dv1', { ...made.device, id: 'dv1', pairedAt: 1, lastSeenAt: t } as MobileDevice]]);
    // The registry is read through the sealed store's async calls: the phone comes after a wait.
    current = proofVerifier({ now: () => t, startedAt, find: async (id) => { await pause(1); return devices.get(id); } });
  });

  const proof = (o: { kid?: 'read' | 'act'; d?: string; m?: string; p?: string; t?: number; n?: string; body?: string; key?: crypto.KeyObject } = {}) => {
    const kid = o.kid ?? 'read';
    const header = b64u.encode(Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'tars-proof', kid })));
    const payload = b64u.encode(Buffer.from(JSON.stringify({
      d: o.d ?? 'dv1', m: o.m ?? 'GET', p: o.p ?? '/api/mobile/v1/state', t: o.t ?? Math.floor(t / 1000),
      n: o.n ?? b64u.encode(crypto.randomBytes(16)), h: b64u.encode(crypto.createHash('sha256').update(o.body ?? '').digest()),
    })));
    const key = o.key ?? (kid === 'act' ? keys.act.privateKey : keys.read.privateKey);
    return `${header}.${payload}.${b64u.encode(signRaw(key, Buffer.from(`${header}.${payload}`)))}`;
  };
  const check = (proofHeader: string | undefined, over: Partial<{ method: string; rawUrl: string; body: string; device: string; need: 'read' | 'act'; right: 'read' | 'write' | 'answer' }> = {}) =>
    verifier().verify({
      method: over.method ?? 'GET', rawUrl: over.rawUrl ?? '/api/mobile/v1/state', body: Buffer.from(over.body ?? ''),
      deviceHeader: over.device ?? 'dv1', proofHeader, need: over.need ?? 'read', right: over.right ?? 'read',
    });

  it('6. a request without its headers, or with a proof that does not match it, is refused', async () => {
    expect((await check(proof())).ok).toBe(true);
    expect((await check(undefined)).ok).toBe(false);
    expect((await check(proof(), { device: 'dv2' })).ok).toBe(false);
    expect((await check(proof({ key: keyPair().privateKey }))).ok).toBe(false);
    expect((await check(proof({ m: 'POST' }))).ok).toBe(false);
    expect((await check(proof({ p: '/api/mobile/v1/device' }))).ok).toBe(false);
    expect((await check(proof({ body: '{"a":1}' }), { method: 'GET', body: '{"a":2}' })).ok).toBe(false);
    const refused = await check(proof({ key: keyPair().privateKey }));
    expect(!refused.ok && refused.status).toBe(401);
  });

  it('7. the path is the one received, spelled one way', async () => {
    expect((await check(proof({ p: '/api/mobile/v1/threads/a%2Fb' }), { rawUrl: '/api/mobile/v1/threads/a/b' })).ok).toBe(false);
    expect((await check(proof({ p: '/api/mobile/v1/state?x=1' }), { rawUrl: '/api/mobile/v1/state?x=1' })).ok).toBe(true);
  });

  it('8. a proof out of 60 s, or dated before Tars started or in its first minute, is refused', async () => {
    expect((await check(proof({ t: Math.floor(t / 1000) - 61 }))).ok).toBe(false);
    expect((await check(proof({ t: Math.floor(t / 1000) + 61 }))).ok).toBe(false);
    t = startedAt + 2_000;
    expect((await check(proof({ t: Math.floor(startedAt / 1000) - 1 }))).ok).toBe(false);
    // Made 30 s before the restart by a phone 50 s ahead: dated after the start, within 60 s of now.
    t = startedAt + 10_000;
    expect((await check(proof({ t: Math.floor(startedAt / 1000) + 20 }))).ok).toBe(false);
    expect((await check(proof({ t: Math.floor(startedAt / 1000) + 59 }))).ok).toBe(false);
    t = startedAt + 60_000;
    expect((await check(proof({ t: Math.floor(startedAt / 1000) + 60 }))).ok).toBe(true);
  });

  it('9. the same proof twice is a replay', async () => {
    const p = proof();
    expect((await check(p)).ok).toBe(true);
    expect((await check(p)).ok).toBe(false);
  });

  it('29. the same proof twice at once is still a replay', async () => {
    const p = proof();
    const both = await Promise.all([check(p), check(p)]);
    expect(both.map((x) => x.ok).sort()).toEqual([false, true]);
  });

  it('10. an act needs the act key', async () => {
    const asked = { method: 'POST', rawUrl: '/api/mobile/v1/asks/a1', need: 'act' as const, right: 'answer' as const };
    expect((await check(proof({ kid: 'read', m: 'POST', p: '/api/mobile/v1/asks/a1' }), asked)).ok).toBe(false);
    expect((await check(proof({ kid: 'act', m: 'POST', p: '/api/mobile/v1/asks/a1' }), asked)).ok).toBe(true);
    const liar = await check(proof({ kid: 'act', key: keys.read.privateKey, m: 'POST', p: '/api/mobile/v1/asks/a1' }), asked);
    expect(liar.ok).toBe(false);
  });

  it('11. a right not granted is a 403, with the proof good', async () => {
    const r = await check(proof({ kid: 'act', m: 'POST', p: '/api/mobile/v1/agents/a1/stop' }), { method: 'POST', rawUrl: '/api/mobile/v1/agents/a1/stop', need: 'act', right: 'write' });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.status).toBe(403);
  });

  it('12. the Mac\'s answer is signed for its device, request, status and body', async () => {
    const mac = keyPair();
    const point = pointOf(mac.publicKey);
    const ok = await check(proof());
    if (!ok.ok) throw new Error('proof');
    const answer = { deviceId: 'dv1', canonical: ok.canonical, status: 200, revocations: 2, body: '{"ok":true}' };
    const sig = signAnswer(mac.privateKey, answer);
    expect(verifyAnswer(point, answer, sig)).toBe(true);
    expect(verifyAnswer(point, { ...answer, body: '{"ok":false}' }, sig)).toBe(false);
    expect(verifyAnswer(point, { ...answer, status: 403 }, sig)).toBe(false);
    expect(verifyAnswer(point, { ...answer, revocations: 3 }, sig)).toBe(false);
    expect(verifyAnswer(point, { ...answer, deviceId: 'dv2' }, sig)).toBe(false);
    const other = await check(proof());
    if (!other.ok) throw new Error('proof');
    expect(verifyAnswer(point, { ...answer, canonical: other.canonical }, sig)).toBe(false);
    expect(verifyAnswer(pointOf(keyPair().publicKey), answer, sig)).toBe(false);
  });

  it('14. a revoked or lapsed phone, its proof good, is told so (410), and only then', async () => {
    devices.set('dv1', { ...devices.get('dv1')!, revokedAt: t - 1 });
    const revoked = await check(proof());
    expect(revoked).toMatchObject({ ok: false, status: 410, standing: 'revoked' });
    expect(!revoked.ok && 'canonical' in revoked && typeof revoked.canonical).toBe('string');
    expect(await check(proof({ key: keyPair().privateKey }))).toEqual({ ok: false, status: 401, error: 'Unauthorized' });
    devices.set('dv1', { ...devices.get('dv1')!, revokedAt: undefined, lastSeenAt: t - LAPSE_MS - 1 });
    expect(await check(proof())).toMatchObject({ ok: false, status: 410, standing: 'lapsed' });
  });

  it('13. only a proof that held gives the canonical string an answer is signed over', async () => {
    const good = await check(proof());
    expect(good.ok && typeof good.canonical).toBe('string');
    const bad = await check(proof({ key: keyPair().privateKey }));
    expect(bad.ok).toBe(false);
    expect('canonical' in bad).toBe(false);
  });
});
