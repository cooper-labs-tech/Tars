/**
 * The phone's pairing (reports/mobile/PLAN.md § 2.2, PR 1; the Audit's M6, M8 and its four nits; the owner's
 * decisions of 02/12). Written before the code, failures first.
 *
 * How the code can fail:
 *  1. A code that is not 12 characters of the pairing alphabet (no 0, 1, I, O) is made, or one is read loosely: a
 *     typed code with dashes or spaces and in lower case is the same code, anything else is no code.
 *  2. The commitment, the comparison code or the reveal's transcript can be made from inputs of another length (a
 *     key that is not a 65-byte point, a nonce that is not 32 bytes): two different transcripts then read alike.
 *  3. The comparison code does not cover the Mac's key, both phone keys, both nonces and the code: a change of any
 *     one of them leaves the same 8 characters.
 *  4. A pairing window opens without the window asking for it, opens with rights outside read, write and answer or
 *     with none, or opens while 3 phones are paired.
 *  5. The pair route answers anything but 404 when no window is open, or after it ended, or once its time is up.
 *  6. A wrong code is not counted, or the fifth does not end the window; or a malformed body is counted as a wrong code.
 *  7. The right code is not spent on its first presentation (the commitment): presented again, it opens anything.
 *  8. A second presentation of the code (a second commitment) while the first is pending does not refuse both and
 *     end the window (the Audit's nit 1): whoever watches a screen share would then leave the owner a request.
 *  9. The reveal is not tied to its commitment by the transaction id (nit 2): an unknown id ends the window, or a
 *     reveal under another id is taken.
 * 10. A reveal whose keys or nonce do not match the commitment is taken, or does not end the window.
 * 11. A reveal not signed by its act key over the whole transcript (nit 4) is taken: signed by the read key, or over
 *     the keys alone, or with another name or push token than the one signed.
 * 12. **A stand-in in the middle** holding keys of its own on both sides (the Audit's M8) gets the same comparison
 *     code on the owner's two screens.
 * 13. Approval is not required: a reveal pairs by itself; or a refused, ended or expired pairing still pairs; or an
 *     approval pairs with other rights than the window's.
 * 14. The phone's wait does not end with the window's decision, or gives a device id before approval.
 * 15. The status the window shows does not say why a window ended (wrong codes, a second presentation, a mismatch,
 *     the time, the owner's refusal), so the owner cannot see something hostile.
 * 16. The Mac key's fingerprint `k` in the QR does not name the key the Mac answers with.
 *
 * Added for the Audit's gate of #747, before their code:
 * 17. The approval pairs a phone other than the one the owner saw: given without the comparison code the window
 *     showed, or with another one, it pairs (N11).
 * 18. A phone's name keeps characters that do not show (controls, bidi and zero-width marks), so the window shows a
 *     name other than the one it holds (N12). The name is cleaned for the window and the registry, an emoji keeping
 *     its joiners; a name of hidden characters only is no name; the reveal is still checked over the name as sent.
 * 19. A push token outside its store's alphabet is taken at the reveal: hex for APNs, FCM's own characters for
 *     Android (N13). It is a 400 that ends nothing.
 * 20. The pairing window lasts longer than 5 minutes, or the E2E knob that shortens it is read by a packaged build
 *     (N10).
 *
 * Added for safeStorage's async calls (the Audit's section 3 on Electron 45), before their code, on 2026-12-06. The
 * registry answers after a wait, and the window may change while it waits:
 * 21. An approval given twice at once (a double click) pairs the phone twice.
 * 22. A pairing that ends while its phone is being added (the owner refuses it, a new window replaces it, its time
 *     runs out) still leaves that phone paired: the window says it ended, the registry keeps a phone nobody approved.
 *     The phone is unpaired again, the approval says why, and the phone's wait says how the window ended.
 * 23. A registry the system's store cannot open for now (a locked keychain) refuses a pairing with words that send the
 *     owner to "Forget all phones", which would drop every phone for a store that only needs unlocking.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import * as crypto from 'node:crypto';
import {
  PAIR_ALPHABET, newPairCode, normalizePairCode, displayPairCode, commitmentOf, comparisonCode, revealTranscript,
  extrasDigest, pointOf, signRaw, macKeyFingerprint, b64u,
} from '../../../../electron/services/mobile/pair-crypto';
import { PairingWindows, pairWindowMs, type PairingDeps } from '../../../../electron/services/mobile/pairing-window';
import type { MobileDevice, MobileRight } from '../../../../electron/services/mobile/device-registry';

const keyPair = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });

/** A push token as APNs issues one: 32 bytes in hex. */
const APNS_TOKEN = '0f'.repeat(32);

/** Characters by their code points: the source itself holds no invisible one (source-invisible-characters.test.ts). */
const cp = (...points: number[]) => String.fromCodePoint(...points);

/** A phone as the plan describes it: two keys, its nonce, its commitment. */
function phone(name = 'iPhone', platform = 'ios') {
  const read = keyPair();
  const act = keyPair();
  const np = crypto.randomBytes(32);
  const readKey = pointOf(read.publicKey);
  const actKey = pointOf(act.publicKey);
  return { name, platform, read, act, np, readKey, actKey, C: commitmentOf(readKey, actKey, np) };
}

type Phone = ReturnType<typeof phone>;

function revealBody(p: Phone, code: string, answer: { macKey: string; nm: string; txid: string }, opts: { signer?: crypto.KeyObject; pushToken?: string; signedName?: string } = {}) {
  const extras = { name: opts.signedName ?? p.name, platform: p.platform, pushToken: opts.pushToken ?? APNS_TOKEN };
  const transcript = revealTranscript({
    code, commitment: p.C, macKey: b64u.decode(answer.macKey, 65)!, nm: b64u.decode(answer.nm, 32)!,
    readKey: p.readKey, actKey: p.actKey, np: p.np, extras: extrasDigest(extras),
  });
  return {
    step: 'reveal', txid: answer.txid, readKey: b64u.encode(p.readKey), actKey: b64u.encode(p.actKey), np: b64u.encode(p.np),
    pushToken: extras.pushToken, signature: b64u.encode(signRaw(opts.signer ?? p.act.privateKey, transcript)),
  };
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A pairing window over a stand-in registry that answers after a wait, as the sealed one does. `gate.hold` keeps the
 * next pairing's add waiting until `gate.release()`.
 */
function harness(opts: { active?: number; refused?: { why: string; temporary?: true } } = {}) {
  let t = 1_000_000;
  const mac = keyPair();
  const added: Array<Omit<MobileDevice, 'id' | 'pairedAt' | 'lastSeenAt'>> = [];
  const unpaired: string[] = [];
  const gate = { hold: false, held: false, release: () => {} };
  const deps: PairingDeps = {
    now: () => t,
    randomBytes: (n) => crypto.randomBytes(n),
    windowMs: 5 * 60_000,
    macName: 'studio-mac',
    version: '9.9.9',
    limit: () => 'the limit words',
    registry: {
      active: async () => {
        await pause(1);
        if (opts.refused) return { ok: false, ...opts.refused };
        return { ok: true, devices: Array.from({ length: opts.active ?? 0 }, (_, i) => ({ id: `d${i}` }) as MobileDevice) };
      },
      macKey: async () => { await pause(1); return { ok: true, privateKey: mac.privateKey, point: pointOf(mac.publicKey), revocations: 0 }; },
      add: async (d) => {
        await pause(1);
        if (gate.hold) {
          gate.held = true;
          await new Promise<void>((r) => { gate.release = r; });
        }
        added.push(d);
        return { ok: true, device: { ...d, id: `dv${added.length}`, pairedAt: t, lastSeenAt: t } as MobileDevice };
      },
      unpair: async (id) => { unpaired.push(id); return { ok: true }; },
    },
  };
  const w = new PairingWindows(deps);
  return { w, mac, added, unpaired, gate, tick: (ms: number) => { t += ms; } };
}

const commitBody = (p: Phone, code: string) => ({ step: 'commit', code, commitment: b64u.encode(p.C), name: p.name, platform: p.platform });

describe('the pairing crypto', () => {
  it('1. a code is 12 characters of the alphabet, and a typed one is read the same way', () => {
    const code = newPairCode();
    expect(code).toMatch(new RegExp(`^[${PAIR_ALPHABET}]{12}$`));
    expect(PAIR_ALPHABET).not.toMatch(/[01IO]/);
    expect(normalizePairCode(displayPairCode(code).toLowerCase().replace(/-/g, ' - '))).toBe(code);
    for (const bad of ['', 'K7QM-29PD-4XW', 'K7QM-29PD-4XWAB', 'K7QM-29PD-4XW0', 'K7QM-29PD-4XWI', 42, null]) {
      expect(normalizePairCode(bad), String(bad)).toBeNull();
    }
  });

  it('2. the commitment, the comparison code and the transcript refuse inputs of another length', () => {
    const p = phone();
    expect(() => commitmentOf(p.readKey.subarray(1), p.actKey, p.np)).toThrow();
    expect(() => commitmentOf(p.readKey, p.actKey, p.np.subarray(1))).toThrow();
    expect(() => comparisonCode({ macKey: p.readKey, readKey: p.readKey, actKey: p.actKey, nm: p.np, np: p.np.subarray(4), code: newPairCode() })).toThrow();
    expect(() => comparisonCode({ macKey: p.readKey, readKey: p.readKey, actKey: p.actKey, nm: p.np, np: p.np, code: 'SHORT' })).toThrow();
  });

  it('3. the comparison code changes with each of its inputs', () => {
    const p = phone();
    const base = { macKey: pointOf(keyPair().publicKey), readKey: p.readKey, actKey: p.actKey, nm: crypto.randomBytes(32), np: p.np, code: newPairCode() };
    const code = comparisonCode(base);
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    const other = phone();
    for (const [what, changed] of Object.entries({
      macKey: pointOf(keyPair().publicKey), readKey: other.readKey, actKey: other.actKey, nm: crypto.randomBytes(32), np: other.np, code: newPairCode(),
    })) {
      expect(comparisonCode({ ...base, [what]: changed }), what).not.toBe(code);
    }
  });

  it('16. k names the key the Mac answers with', async () => {
    const { w, mac } = harness();
    const started = await w.start(['read']);
    if (!started.ok) throw new Error(started.why);
    const k = new URL(started.qr.replace('tars://', 'https://')).searchParams.get('k');
    expect(k).toBe(macKeyFingerprint(pointOf(mac.publicKey)));
    const p = phone();
    const answer = w.commit(commitBody(p, started.code)).body as { macKey: string };
    expect(macKeyFingerprint(b64u.decode(answer.macKey, 65)!)).toBe(k);
  });
});

describe('the pairing window', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => { h = harness(); });

  const opened = async (rights: MobileRight[] = ['read', 'write', 'answer']) => {
    const s = await h.w.start(rights);
    if (!s.ok) throw new Error(s.why);
    return s;
  };

  it('4. a window opens only with rights among read, write and answer, and not past 3 phones', async () => {
    for (const bad of [[], ['read', 'shell'], 'read', null]) expect((await h.w.start(bad)).ok, JSON.stringify(bad)).toBe(false);
    const full = harness({ active: 3 });
    const refused = await full.w.start(['read']);
    expect(refused.ok).toBe(false);
    expect((await opened(['read', 'answer'])).code).toHaveLength(12);
  });

  it('5. the route says 404 with no window, after it ended and past its time', async () => {
    const p = phone();
    expect(h.w.commit(commitBody(p, newPairCode())).status).toBe(404);
    const s = await opened();
    h.tick(5 * 60_000 + 1);
    expect(h.w.commit(commitBody(p, s.code)).status).toBe(404);
    expect(h.w.status().ended).toBe('expired');
    const again = await opened();
    h.w.refuse();
    expect(h.w.commit(commitBody(p, again.code)).status).toBe(404);
  });

  it('6. a wrong code is counted, the fifth ends the window, a malformed body is not counted', async () => {
    const s = await opened();
    const p = phone();
    expect(h.w.commit({ ...commitBody(p, s.code), commitment: 'short' }).status).toBe(400);
    expect(h.w.status().wrongCodes).toBe(0);
    for (let i = 1; i <= 4; i++) {
      expect(h.w.commit(commitBody(p, newPairCode())).status).toBe(403);
      expect(h.w.status().wrongCodes).toBe(i);
    }
    expect(h.w.commit(commitBody(p, newPairCode())).status).toBe(403);
    expect(h.w.status().ended).toBe('wrong-codes');
    expect(h.w.commit(commitBody(p, s.code)).status).toBe(404);
  });

  it('7, 8. the code is spent on its commitment; a second commitment refuses both and ends the window', async () => {
    const s = await opened();
    const a = phone('A');
    const b = phone('B');
    const first = h.w.commit(commitBody(a, s.code));
    expect(first.status).toBe(200);
    expect(h.w.commit(commitBody(b, s.code)).status).toBe(409);
    expect(h.w.status().ended).toBe('second-presentation');
    const reveal = revealBody(a, s.code, first.body as { macKey: string; nm: string; txid: string });
    expect(h.w.reveal(reveal).status).toBe(404);
    const answered = first.body as { macKey: string; nm: string };
    const onA = comparisonCode({ macKey: b64u.decode(answered.macKey, 65)!, readKey: a.readKey, actKey: a.actKey, nm: b64u.decode(answered.nm, 32)!, np: a.np, code: s.code });
    expect((await h.w.approve(onA)).ok).toBe(false);
    expect(h.added).toHaveLength(0);
  });

  it('9. the reveal goes under its transaction id; an unknown id says 404 and ends nothing', async () => {
    const s = await opened();
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    expect(b64u.decode(answer.txid, 16)).not.toBeNull();
    expect(h.w.reveal({ ...revealBody(p, s.code, answer), txid: b64u.encode(crypto.randomBytes(16)) }).status).toBe(404);
    expect(h.w.status().ended).toBeUndefined();
    expect(h.w.reveal(revealBody(p, s.code, answer)).status).toBe(200);
  });

  it('10. a reveal that does not match the commitment is refused and ends the window', async () => {
    const s = await opened();
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    const other = phone();
    const swapped = { ...revealBody(p, s.code, answer), readKey: b64u.encode(other.readKey) };
    expect(h.w.reveal(swapped).status).toBe(403);
    expect(h.w.status().ended).toBe('reveal-mismatch');
  });

  it('10. keys changed after the Mac\'s nonce, the reveal well signed by them, still do not match the commitment', async () => {
    // M8's adaptive case: the commitment fixed one set of keys, the reveal brings another, signed by its own act key
    // over a transcript that names the first commitment. Only the commitment check refuses it (mutant M3 survived the
    // case above, whose signature was already wrong).
    const s = await opened();
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    const later = { ...phone(), C: p.C };
    expect(h.w.reveal(revealBody(later, s.code, answer)).status).toBe(403);
    expect(h.w.status().ended).toBe('reveal-mismatch');
  });

  it('11. a reveal must be signed by the act key over the whole transcript', async () => {
    for (const bad of ['read-key', 'other-name']) {
      const hh = harness();
      const s = await hh.w.start(['read']);
      if (!s.ok) throw new Error(s.why);
      const p = phone();
      const answer = hh.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
      const body = bad === 'read-key'
        ? revealBody(p, s.code, answer, { signer: p.read.privateKey })
        : revealBody(p, s.code, answer, { signedName: 'Someone else' });
      expect(hh.w.reveal(body).status, bad).toBe(403);
      expect(hh.w.status().ended, bad).toBe('reveal-mismatch');
    }
  });

  it('12. a stand-in in the middle gets different codes on the two screens', async () => {
    const s = await opened();
    const owner = phone('Owner');
    // The stand-in commits to the Mac with keys of its own, before it can see the phone's nonce.
    const middle = phone('Owner');
    const macAnswer = h.w.commit(commitBody(middle, s.code)).body as { macKey: string; nm: string; txid: string };
    // To the phone it answers as the Mac, with a key and a nonce of its own (the typed path has no k to check).
    const fakeMac = keyPair();
    const fakeAnswer = { macKey: b64u.encode(pointOf(fakeMac.publicKey)), nm: b64u.encode(crypto.randomBytes(32)), txid: 'x' };
    expect(h.w.reveal(revealBody(middle, s.code, macAnswer)).status).toBe(200);
    const onPhone = comparisonCode({
      macKey: b64u.decode(fakeAnswer.macKey, 65)!, readKey: owner.readKey, actKey: owner.actKey,
      nm: b64u.decode(fakeAnswer.nm, 32)!, np: owner.np, code: s.code,
    });
    const onMac = h.w.status().pending?.comparison;
    expect(onMac).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    expect(onPhone).not.toBe(onMac);
  });

  it('13, 14. only the owner\'s approval pairs, with the window\'s rights, and the wait ends with it', async () => {
    const s = await opened(['write', 'answer']);
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    expect(h.w.reveal(revealBody(p, s.code, answer)).status).toBe(200);
    expect(h.added).toHaveLength(0);
    const mine = comparisonCode({ macKey: b64u.decode(answer.macKey, 65)!, readKey: p.readKey, actKey: p.actKey, nm: b64u.decode(answer.nm, 32)!, np: p.np, code: s.code });
    expect(h.w.status().pending?.comparison).toBe(mine);
    const early = await h.w.wait({ step: 'wait', txid: answer.txid }, 10);
    expect(early.body).toEqual({ state: 'pending' });
    const waiting = h.w.wait({ step: 'wait', txid: answer.txid }, 5_000);
    const approved = await h.w.approve(mine);
    expect(approved.ok).toBe(true);
    expect((await waiting).body).toMatchObject({ state: 'approved', deviceId: 'dv1' });
    expect(h.added[0]).toMatchObject({ name: 'iPhone', platform: 'ios', rights: ['write', 'answer'], pushToken: APNS_TOKEN });
    expect(h.added[0].readKey).toBe(b64u.encode(p.readKey));
    expect(h.added[0].actKey).toBe(b64u.encode(p.actKey));
  });

  it('13. a refused pairing pairs nothing, and its wait says so', async () => {
    const s = await opened();
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    h.w.reveal(revealBody(p, s.code, answer));
    const shown = h.w.status().pending?.comparison;
    const waiting = h.w.wait({ step: 'wait', txid: answer.txid }, 5_000);
    h.w.refuse();
    expect((await waiting).body).toEqual({ state: 'refused' });
    expect((await h.w.approve(shown)).ok).toBe(false);
    expect(h.added).toHaveLength(0);
  });

  it('15. the status says why the window ended', async () => {
    await opened();
    h.w.refuse();
    expect(h.w.status()).toMatchObject({ open: false, ended: 'refused' });
    const s = await opened();
    expect(h.w.status()).toMatchObject({ open: true, wrongCodes: 0 });
    expect(h.w.status().expiresAt).toBeGreaterThan(0);
    expect(s.limit).toBe('the limit words');
  });

  /** A window with one phone revealed and waiting: its answer and what the window shows. */
  const revealed = async (p = phone(), body?: (answer: { macKey: string; nm: string; txid: string }, code: string) => Record<string, unknown>) => {
    const s = await opened();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    const r = h.w.reveal(body ? body(answer, s.code) : revealBody(p, s.code, answer));
    return { s, answer, r };
  };

  it('17. the approval names the comparison code the owner saw; another one pairs nothing', async () => {
    const { r } = await revealed();
    expect(r.status).toBe(200);
    const shown = h.w.status().pending!.comparison;
    const other = `${PAIR_ALPHABET[(PAIR_ALPHABET.indexOf(shown[0]) + 1) % 32]}${shown.slice(1)}`;
    for (const wrong of [undefined, '', other, shown.replace('-', ''), 42]) {
      const refused = await h.w.approve(wrong);
      expect(refused.ok, String(wrong)).toBe(false);
      if (!refused.ok) expect(refused.why).toMatch(/code/);
    }
    expect(h.added).toHaveLength(0);
    expect(h.w.status().phase).toBe('pending');
    expect((await h.w.approve(shown)).ok).toBe(true);
    expect(h.added).toHaveLength(1);
  });

  it('18. the name is shown and kept without the characters that do not show; the reveal is checked as sent', async () => {
    const { r } = await revealed(phone(`Pho${cp(0x200b)}ne${cp(0x202e)} A${cp(0x07)}`));
    expect(r.status).toBe(200);
    const pending = h.w.status().pending!;
    expect(pending.name).toBe('Phone A');
    expect((await h.w.approve(pending.comparison)).ok).toBe(true);
    expect(h.added[0].name).toBe('Phone A');
    const coder = `${cp(0x1f469, 0x200d, 0x1f4bb)} Dev`;
    const emoji = await revealed(phone(coder));
    expect(emoji.r.status).toBe(200);
    expect(h.w.status().pending?.name).toBe(coder);
    const s = await opened();
    const hidden = h.w.commit(commitBody(phone(cp(0x202e, 0x200b, 0x2066)), s.code));
    expect(hidden.status).toBe(400);
    expect(h.w.status()).toMatchObject({ open: true, wrongCodes: 0 });
  });

  it('19. a push token outside its store\'s alphabet is a 400 at the reveal, and ends nothing', async () => {
    const p = phone();
    const { s, answer, r } = await revealed(p, (a, code) => revealBody(p, code, a, { pushToken: 'tok-1' }));
    expect(r.status).toBe(400);
    expect(h.w.status()).toMatchObject({ open: true, phase: 'committed' });
    expect(h.w.reveal(revealBody(p, s.code, answer)).status).toBe(200);
    const pixel = phone('Pixel', 'android');
    const fcm = `fXk3:APA91b${'Qz_-9'.repeat(28)}`;
    expect((await revealed(pixel, (a, code) => revealBody(pixel, code, a, { pushToken: fcm }))).r.status).toBe(200);
    const other = phone('Pixel', 'android');
    expect((await revealed(other, (a, code) => revealBody(other, code, a, { pushToken: `${fcm} x` }))).r.status).toBe(400);
  });

  it('21. an approval given twice at once pairs the phone once', async () => {
    const { r } = await revealed();
    expect(r.status).toBe(200);
    const shown = h.w.status().pending!.comparison;
    const both = await Promise.all([h.w.approve(shown), h.w.approve(shown)]);
    expect(both.map((x) => x.ok).sort()).toEqual([false, true]);
    expect(h.added).toHaveLength(1);
    expect(h.unpaired).toEqual([]);
  });

  it('22. a pairing that ends while its phone is added pairs nothing: the phone is unpaired, and the wait says how it ended', async () => {
    for (const ending of ['refused', 'replaced', 'expired'] as const) {
      h = harness();
      const { answer, r } = await revealed();
      expect(r.status).toBe(200);
      const shown = h.w.status().pending!.comparison;
      const waiting = h.w.wait({ step: 'wait', txid: answer.txid }, 5_000);
      h.gate.hold = true;
      const approving = h.w.approve(shown);
      for (let i = 0; i < 200 && !h.gate.held; i++) await pause(5);
      expect(h.gate.held, ending).toBe(true);
      if (ending === 'refused') h.w.refuse();
      if (ending === 'replaced') await opened();
      if (ending === 'expired') {
        h.tick(5 * 60_000 + 1);
        h.w.status();
      }
      h.gate.release();
      const done = await approving;
      expect(done.ok, ending).toBe(false);
      if (!done.ok) expect(done.why, ending).toMatch(/ended/);
      expect(h.added, ending).toHaveLength(1);
      expect(h.unpaired, ending).toEqual(['dv1']);
      expect((await waiting).body, ending).toEqual({ state: ending === 'refused' ? 'refused' : 'ended' });
    }
  });

  it('23. a store that cannot open the registry for now refuses a pairing without pointing to "Forget all phones"', async () => {
    const locked = harness({ refused: { why: 'mobile-devices.sealed cannot be opened right now: unlock the store, then try again.', temporary: true } });
    const now = await locked.w.start(['read']);
    expect(now.ok).toBe(false);
    if (!now.ok) expect(now.why).not.toMatch(/Forget all phones/);
    const older = harness({ refused: { why: 'The paired phones\' record is older than the one Tars last read or wrote.' } });
    const kept = await older.w.start(['read']);
    expect(!kept.ok && kept.why).toMatch(/Forget all phones/);
  });
});

describe('the pairing window\'s length', () => {
  it('20. 5 minutes; an E2E run may only shorten it, and a packaged build never reads the knob', () => {
    const five = 5 * 60_000;
    const e2e = (ms: string) => ({ DOROTHY_E2E: '1', DOROTHY_PAIR_WINDOW_MS: ms });
    expect(pairWindowMs({}, false)).toBe(five);
    expect(pairWindowMs(e2e('8000'), false)).toBe(8000);
    expect(pairWindowMs(e2e('8000'), true)).toBe(five);
    expect(pairWindowMs(e2e(String(60 * 60_000)), false)).toBe(five);
    expect(pairWindowMs(e2e('1000'), false)).toBe(five);
    expect(pairWindowMs(e2e('soon'), false)).toBe(five);
    expect(pairWindowMs({ DOROTHY_PAIR_WINDOW_MS: '8000' }, false)).toBe(five);
  });
});
