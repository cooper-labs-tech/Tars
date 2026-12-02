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
 */

import { describe, it, expect, beforeEach } from 'vitest';
import * as crypto from 'node:crypto';
import {
  PAIR_ALPHABET, newPairCode, normalizePairCode, displayPairCode, commitmentOf, comparisonCode, revealTranscript,
  extrasDigest, pointOf, signRaw, macKeyFingerprint, b64u,
} from '../../../../electron/services/mobile/pair-crypto';
import { PairingWindows, type PairingDeps } from '../../../../electron/services/mobile/pairing-window';
import type { MobileDevice, MobileRight } from '../../../../electron/services/mobile/device-registry';

const keyPair = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });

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
  const extras = { name: opts.signedName ?? p.name, platform: p.platform, pushToken: opts.pushToken ?? 'tok-1' };
  const transcript = revealTranscript({
    code, commitment: p.C, macKey: b64u.decode(answer.macKey, 65)!, nm: b64u.decode(answer.nm, 32)!,
    readKey: p.readKey, actKey: p.actKey, np: p.np, extras: extrasDigest(extras),
  });
  return {
    step: 'reveal', txid: answer.txid, readKey: b64u.encode(p.readKey), actKey: b64u.encode(p.actKey), np: b64u.encode(p.np),
    pushToken: extras.pushToken, signature: b64u.encode(signRaw(opts.signer ?? p.act.privateKey, transcript)),
  };
}

function harness(opts: { active?: number } = {}) {
  let t = 1_000_000;
  const mac = keyPair();
  const added: Array<Omit<MobileDevice, 'id' | 'pairedAt' | 'lastSeenAt'>> = [];
  const deps: PairingDeps = {
    now: () => t,
    randomBytes: (n) => crypto.randomBytes(n),
    windowMs: 5 * 60_000,
    macName: 'studio-mac',
    version: '9.9.9',
    limit: () => 'the limit words',
    registry: {
      active: () => ({ ok: true, devices: Array.from({ length: opts.active ?? 0 }, (_, i) => ({ id: `d${i}` }) as MobileDevice) }),
      macKey: () => ({ ok: true, privateKey: mac.privateKey, point: pointOf(mac.publicKey) }),
      add: (d) => { added.push(d); return { ok: true, device: { ...d, id: `dv${added.length}`, pairedAt: t, lastSeenAt: t } as MobileDevice }; },
      revoke: () => ({ ok: true }),
    },
  };
  const w = new PairingWindows(deps);
  return { w, mac, added, tick: (ms: number) => { t += ms; } };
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

  it('16. k names the key the Mac answers with', () => {
    const { w, mac } = harness();
    const started = w.start(['read']);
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

  const opened = (rights: MobileRight[] = ['read', 'write', 'answer']) => {
    const s = h.w.start(rights);
    if (!s.ok) throw new Error(s.why);
    return s;
  };

  it('4. a window opens only with rights among read, write and answer, and not past 3 phones', () => {
    for (const bad of [[], ['read', 'shell'], 'read', null]) expect(h.w.start(bad).ok, JSON.stringify(bad)).toBe(false);
    const full = harness({ active: 3 });
    const refused = full.w.start(['read']);
    expect(refused.ok).toBe(false);
    expect(opened(['read', 'answer']).code).toHaveLength(12);
  });

  it('5. the route says 404 with no window, after it ended and past its time', () => {
    const p = phone();
    expect(h.w.commit(commitBody(p, newPairCode())).status).toBe(404);
    const s = opened();
    h.tick(5 * 60_000 + 1);
    expect(h.w.commit(commitBody(p, s.code)).status).toBe(404);
    expect(h.w.status().ended).toBe('expired');
    const again = opened();
    h.w.refuse();
    expect(h.w.commit(commitBody(p, again.code)).status).toBe(404);
  });

  it('6. a wrong code is counted, the fifth ends the window, a malformed body is not counted', () => {
    const s = opened();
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

  it('7, 8. the code is spent on its commitment; a second commitment refuses both and ends the window', () => {
    const s = opened();
    const a = phone('A');
    const b = phone('B');
    const first = h.w.commit(commitBody(a, s.code));
    expect(first.status).toBe(200);
    expect(h.w.commit(commitBody(b, s.code)).status).toBe(409);
    expect(h.w.status().ended).toBe('second-presentation');
    const reveal = revealBody(a, s.code, first.body as { macKey: string; nm: string; txid: string });
    expect(h.w.reveal(reveal).status).toBe(404);
    expect(h.w.approve().ok).toBe(false);
    expect(h.added).toHaveLength(0);
  });

  it('9. the reveal goes under its transaction id; an unknown id says 404 and ends nothing', () => {
    const s = opened();
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    expect(b64u.decode(answer.txid, 16)).not.toBeNull();
    expect(h.w.reveal({ ...revealBody(p, s.code, answer), txid: b64u.encode(crypto.randomBytes(16)) }).status).toBe(404);
    expect(h.w.status().ended).toBeUndefined();
    expect(h.w.reveal(revealBody(p, s.code, answer)).status).toBe(200);
  });

  it('10. a reveal that does not match the commitment is refused and ends the window', () => {
    const s = opened();
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    const other = phone();
    const swapped = { ...revealBody(p, s.code, answer), readKey: b64u.encode(other.readKey) };
    expect(h.w.reveal(swapped).status).toBe(403);
    expect(h.w.status().ended).toBe('reveal-mismatch');
  });

  it('10. keys changed after the Mac\'s nonce, the reveal well signed by them, still do not match the commitment', () => {
    // M8's adaptive case: the commitment fixed one set of keys, the reveal brings another, signed by its own act key
    // over a transcript that names the first commitment. Only the commitment check refuses it (mutant M3 survived the
    // case above, whose signature was already wrong).
    const s = opened();
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    const later = { ...phone(), C: p.C };
    expect(h.w.reveal(revealBody(later, s.code, answer)).status).toBe(403);
    expect(h.w.status().ended).toBe('reveal-mismatch');
  });

  it('11. a reveal must be signed by the act key over the whole transcript', () => {
    for (const bad of ['read-key', 'other-name']) {
      const hh = harness();
      const s = hh.w.start(['read']);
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

  it('12. a stand-in in the middle gets different codes on the two screens', () => {
    const s = opened();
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
    const s = opened(['write', 'answer']);
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    expect(h.w.reveal(revealBody(p, s.code, answer)).status).toBe(200);
    expect(h.added).toHaveLength(0);
    const mine = comparisonCode({ macKey: b64u.decode(answer.macKey, 65)!, readKey: p.readKey, actKey: p.actKey, nm: b64u.decode(answer.nm, 32)!, np: p.np, code: s.code });
    expect(h.w.status().pending?.comparison).toBe(mine);
    const early = await h.w.wait({ step: 'wait', txid: answer.txid }, 10);
    expect(early.body).toEqual({ state: 'pending' });
    const waiting = h.w.wait({ step: 'wait', txid: answer.txid }, 5_000);
    const approved = h.w.approve();
    expect(approved.ok).toBe(true);
    expect((await waiting).body).toMatchObject({ state: 'approved', deviceId: 'dv1' });
    expect(h.added[0]).toMatchObject({ name: 'iPhone', platform: 'ios', rights: ['write', 'answer'], pushToken: 'tok-1' });
    expect(h.added[0].readKey).toBe(b64u.encode(p.readKey));
    expect(h.added[0].actKey).toBe(b64u.encode(p.actKey));
  });

  it('13. a refused pairing pairs nothing, and its wait says so', async () => {
    const s = opened();
    const p = phone();
    const answer = h.w.commit(commitBody(p, s.code)).body as { macKey: string; nm: string; txid: string };
    h.w.reveal(revealBody(p, s.code, answer));
    const waiting = h.w.wait({ step: 'wait', txid: answer.txid }, 5_000);
    h.w.refuse();
    expect((await waiting).body).toEqual({ state: 'refused' });
    expect(h.w.approve().ok).toBe(false);
    expect(h.added).toHaveLength(0);
  });

  it('15. the status says why the window ended', () => {
    opened();
    h.w.refuse();
    expect(h.w.status()).toMatchObject({ open: false, ended: 'refused' });
    const s = opened();
    expect(h.w.status()).toMatchObject({ open: true, wrongCodes: 0 });
    expect(h.w.status().expiresAt).toBeGreaterThan(0);
    expect(s.limit).toBe('the limit words');
  });
});
