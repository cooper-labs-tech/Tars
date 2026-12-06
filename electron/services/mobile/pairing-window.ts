import * as crypto from 'crypto';
import {
  b64u, commitmentOf, comparisonCode, displayPairCode, extrasDigest, macKeyFingerprint, newPairCode, normalizePairCode,
  pairCodeHash, publicKeyOf, revealTranscript, verifyRaw,
} from './pair-crypto';
import { MAX_DEVICES, MOBILE_RIGHTS, pushTokenOk, type MobileDevice, type MobileRight, type NewDevice } from './device-registry';
import { withoutHidden } from '../../utils/reveal';

/**
 * One pairing at a time, in memory (reports/mobile/PLAN.md § 2.2 steps 1 to 5; the Audit's M6, M8 and nits 1 to 4).
 *
 * The window opens it (no route can); it lasts 5 minutes; a restart ends it. The phone commits to its two keys and its
 * nonce with the code (step 1), the Mac answers its key, its nonce and a transaction id (step 2), the phone reveals
 * under that id, signed by its act key over the whole transcript (step 3), both show the comparison code, and only the
 * owner's approval pairs, with the rights he ticked. The route says 404 whenever no window is open; the code is spent
 * on its first presentation; 5 wrong codes end the window; a second commitment of the code ends it and refuses both;
 * a reveal that does not match its commitment ends it. Each end has its reason, which the window shows.
 */

export type PairEnded = 'approved' | 'refused' | 'expired' | 'wrong-codes' | 'second-presentation' | 'reveal-mismatch' | 'replaced';

const WINDOW_MS = 5 * 60_000;

/**
 * How long a pairing window stays open: 5 minutes. An E2E run may shorten it (DOROTHY_PAIR_WINDOW_MS, under DOROTHY_E2E
 * only, 2 s at least), never lengthen it, and a packaged build never reads the knob (the Audit's N10 of #747).
 */
export function pairWindowMs(env: Record<string, string | undefined>, packaged: boolean): number {
  const asked = Number(env.DOROTHY_PAIR_WINDOW_MS);
  const shortened = !packaged && env.DOROTHY_E2E === '1' && !!env.DOROTHY_PAIR_WINDOW_MS?.trim()
    && Number.isFinite(asked) && asked >= 2_000 && asked <= WINDOW_MS;
  return shortened ? asked : WINDOW_MS;
}

export interface PairingDeps {
  now(): number;
  randomBytes(n: number): Buffer;
  windowMs: number;
  macName: string;
  version: string;
  /** The words shown while the system's store is no boundary against an agent; null where it is one. */
  limit(): string | null;
  /** The Mac's address on the tailnet, when Tars knows one (PR 5); the QR then carries it. */
  baseUrl?(): string | undefined;
  /** Something the window shows changed: a pairing started, ended, or waits for the owner. */
  onChange?(): void;
  /** Runs `fn` once after `ms`: the window's end at its time, said when it comes. */
  schedule?(fn: () => void, ms: number): void;
  /** The sealed registry, which answers after a wait (device-registry.ts); `temporary`: its store is locked for now. */
  registry: {
    active(): Promise<{ ok: true; devices: MobileDevice[] } | { ok: false; why: string; temporary?: true }>;
    macKey(): Promise<{ ok: true; privateKey: crypto.KeyObject; point: Buffer; revocations: number } | { ok: false; why: string }>;
    add(device: NewDevice): Promise<{ ok: true; device: MobileDevice } | { ok: false; why: string }>;
    unpair(id: string): Promise<{ ok: true } | { ok: false; why: string }>;
  };
}

export interface PairStatus {
  open: boolean;
  phase?: 'open' | 'committed' | 'pending' | 'ended';
  expiresAt?: number;
  wrongCodes?: number;
  ended?: PairEnded;
  pending?: { name: string; platform: string; comparison: string };
}

export type PairAnswer = { status: number; body: Record<string, unknown> };

type Started = { ok: true; code: string; display: string; qr: string; expiresAt: number; limit: string | null } | { ok: false; why: string };

interface Window {
  code: string;
  codeHash: Buffer;
  rights: MobileRight[];
  expiresAt: number;
  wrong: number;
  phase: 'open' | 'committed' | 'pending' | 'ended';
  ended?: PairEnded;
  macPoint: Buffer;
  /** `name` as the window shows it and the registry keeps it; `sentName` as the phone sent and signed it. */
  commit?: { C: Buffer; name: string; sentName: string; platform: 'ios' | 'android'; nm: Buffer; txid: string };
  pending?: { readKey: Buffer; actKey: Buffer; pushToken?: string; comparison: string };
  deviceId?: string;
  /** The owner's approval is being written to the registry: a second one waits for nothing and pairs nothing. */
  approving?: boolean;
  waiters: Array<() => void>;
}

const NOT_FOUND: PairAnswer = { status: 404, body: { error: 'Not found' } };
const MAX_WAIT_MS = 25_000;
const WRONG_CODES_MAX = 5;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export class PairingWindows {
  private w: Window | null = null;

  constructor(private readonly deps: PairingDeps) {}

  async start(rights: unknown): Promise<Started> {
    if (!Array.isArray(rights) || rights.length === 0 || new Set(rights).size !== rights.length
      || !rights.every((r) => MOBILE_RIGHTS.includes(r as MobileRight))) {
      return { ok: false, why: 'Choose what the phone may do: read, write, answer.' };
    }
    const active = await this.deps.registry.active();
    // A store locked for now needs unlocking, not every phone forgotten.
    if (!active.ok) return { ok: false, why: active.temporary ? active.why : `${active.why} Forget all phones to pair again.` };
    if (active.devices.length >= MAX_DEVICES) return { ok: false, why: `${MAX_DEVICES} phones are paired: revoke one first.` };
    const mac = await this.deps.registry.macKey();
    if (!mac.ok) return mac;
    if (this.w && this.w.phase !== 'ended') this.end('replaced');
    const code = newPairCode(this.deps.randomBytes);
    const expiresAt = this.deps.now() + this.deps.windowMs;
    this.w = { code, codeHash: pairCodeHash(code), rights: rights as MobileRight[], expiresAt, wrong: 0, phase: 'open', macPoint: mac.point, waiters: [] };
    const window = this.w;
    this.deps.schedule?.(() => { if (this.w === window) this.expireIfDue(); }, this.deps.windowMs + 50);
    this.deps.onChange?.();
    const u = this.deps.baseUrl?.();
    const qr = `tars://pair?v=1${u ? `&u=${encodeURIComponent(u)}` : ''}&c=${code}&k=${macKeyFingerprint(mac.point)}`;
    return { ok: true, code, display: displayPairCode(code), qr, expiresAt, limit: this.deps.limit() };
  }

  status(): PairStatus {
    this.expireIfDue();
    const w = this.w;
    if (!w) return { open: false };
    return {
      open: w.phase !== 'ended', phase: w.phase, expiresAt: w.expiresAt, wrongCodes: w.wrong,
      ...(w.ended ? { ended: w.ended } : {}),
      ...(w.phase === 'pending' && w.commit && w.pending ? { pending: { name: w.commit.name, platform: w.commit.platform, comparison: w.pending.comparison } } : {}),
    };
  }

  /** Step 1: the code and the phone's commitment. */
  commit(body: unknown): PairAnswer {
    this.expireIfDue();
    const w = this.w;
    if (!w || w.phase === 'ended') return NOT_FOUND;
    if (!isObject(body)) return { status: 400, body: { error: 'A pairing request is a JSON object.' } };
    const C = b64u.decode(body.commitment, 32);
    const sentName = typeof body.name === 'string' && body.name.length <= 256 ? body.name : '';
    // Shown without the characters that do not show (the Audit's N12 of #747): the window shows the name it holds.
    const name = withoutHidden(sentName);
    const platform = body.platform;
    if (!C || !name || name.length > 64 || (platform !== 'ios' && platform !== 'android')) {
      return { status: 400, body: { error: 'A commitment, a name and a platform are needed.' } };
    }
    const code = normalizePairCode(body.code);
    if (!code || !crypto.timingSafeEqual(pairCodeHash(code), w.codeHash)) {
      w.wrong += 1;
      if (w.wrong >= WRONG_CODES_MAX) this.end('wrong-codes');
      else this.deps.onChange?.();
      return { status: 403, body: { error: 'That code is not valid.' } };
    }
    if (w.phase !== 'open') {
      this.end('second-presentation');
      return { status: 409, body: { error: 'This code was already used.' } };
    }
    const nm = this.deps.randomBytes(32);
    const txid = b64u.encode(this.deps.randomBytes(16));
    w.phase = 'committed';
    w.commit = { C, name, sentName, platform, nm, txid };
    this.deps.onChange?.();
    return { status: 200, body: { macKey: b64u.encode(w.macPoint), macName: this.deps.macName, version: this.deps.version, rights: w.rights, nm: b64u.encode(nm), txid } };
  }

  /** Step 3: the keys and nonce under the transaction id, signed by the act key over the whole transcript. */
  reveal(body: unknown): PairAnswer {
    this.expireIfDue();
    const w = this.w;
    if (!w || w.phase === 'ended' || !w.commit || !isObject(body) || typeof body.txid !== 'string' || body.txid !== w.commit.txid) return NOT_FOUND;
    if (w.phase !== 'committed') return { status: 409, body: { error: 'This pairing was already revealed.' } };
    const readKey = b64u.decode(body.readKey, 65);
    const actKey = b64u.decode(body.actKey, 65);
    const np = b64u.decode(body.np, 32);
    const signature = b64u.decode(body.signature, 64);
    // A push token as its store issues it, or none (the Audit's N13 of #747): anything else ends nothing.
    if (body.pushToken !== undefined && !pushTokenOk(w.commit.platform, body.pushToken)) {
      return { status: 400, body: { error: 'A push token is the one the phone\'s store issued: hex from APNs, or FCM\'s own.' } };
    }
    const pushToken = body.pushToken as string | undefined;
    const mismatch = (): PairAnswer => {
      this.end('reveal-mismatch');
      return { status: 403, body: { error: 'The reveal does not match the commitment.' } };
    };
    if (!readKey || !actKey || !np || !signature || !publicKeyOf(readKey) || !publicKeyOf(actKey)) return mismatch();
    if (!crypto.timingSafeEqual(commitmentOf(readKey, actKey, np), w.commit.C)) return mismatch();
    const transcript = revealTranscript({
      code: w.code, commitment: w.commit.C, macKey: w.macPoint, nm: w.commit.nm, readKey, actKey, np,
      extras: extrasDigest({ name: w.commit.sentName, platform: w.commit.platform, pushToken }),
    });
    if (!verifyRaw(actKey, transcript, signature)) return mismatch();
    w.phase = 'pending';
    w.pending = { readKey, actKey, pushToken, comparison: comparisonCode({ macKey: w.macPoint, readKey, actKey, nm: w.commit.nm, np, code: w.code }) };
    this.deps.onChange?.();
    return { status: 200, body: { state: 'pending' } };
  }

  /** The phone waits for the owner's decision, at most `maxMs` per request. */
  wait(body: unknown, maxMs = MAX_WAIT_MS): Promise<PairAnswer> {
    this.expireIfDue();
    const w = this.w;
    if (!w || !w.commit || !isObject(body) || body.txid !== w.commit.txid) return Promise.resolve(NOT_FOUND);
    const answer = (): PairAnswer => {
      if (w.phase !== 'ended') return { status: 200, body: { state: 'pending' } };
      if (w.ended === 'approved') return { status: 200, body: { state: 'approved', deviceId: w.deviceId } };
      return { status: 200, body: { state: w.ended === 'refused' ? 'refused' : 'ended' } };
    };
    if (w.phase === 'ended') return Promise.resolve(answer());
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(answer()); };
      const timer = setTimeout(() => { w.waiters = w.waiters.filter((f) => f !== done); resolve(answer()); }, Math.min(maxMs, MAX_WAIT_MS));
      w.waiters.push(done);
    });
  }

  /**
   * The owner's approval, given for the comparison code the window showed (the Audit's N11 of #747): if the phone that
   * waits is not the one that code belongs to, nothing is paired.
   */
  async approve(comparison: unknown): Promise<{ ok: true; deviceId: string } | { ok: false; why: string }> {
    this.expireIfDue();
    const w = this.w;
    if (!w || w.phase !== 'pending' || !w.commit || !w.pending) return { ok: false, why: 'No phone waits for your approval.' };
    if (w.approving) return { ok: false, why: 'This phone is being paired already.' };
    if (comparison !== w.pending.comparison) {
      return { ok: false, why: 'The code you approved is not the one of the phone that waits: compare the codes again.' };
    }
    // The registry answers after a wait, in which the window can end (refused, replaced, past its time): a phone added
    // to a window that ended is unpaired again, so nothing is paired that the window says was not.
    w.approving = true;
    let added: Awaited<ReturnType<PairingDeps['registry']['add']>>;
    try {
      added = await this.deps.registry.add({
        name: w.commit.name, platform: w.commit.platform, readKey: b64u.encode(w.pending.readKey), actKey: b64u.encode(w.pending.actKey),
        rights: w.rights, ...(w.pending.pushToken ? { pushToken: w.pending.pushToken } : {}),
      });
    } finally {
      w.approving = false;
    }
    if (!added.ok) return added;
    // Read again after the wait: TypeScript keeps the check above's 'pending', which the wait may have ended.
    if ((w.phase as Window['phase']) === 'ended') {
      const undone = await this.deps.registry.unpair(added.device.id);
      if (!undone.ok) console.error(`[mobile] a phone added after its pairing ended was not unpaired: ${undone.why}`);
      return { ok: false, why: 'The pairing ended while the phone was being added, so it is not paired.' };
    }
    w.deviceId = added.device.id;
    this.end('approved');
    return { ok: true, deviceId: added.device.id };
  }

  refuse(): void {
    if (this.w && this.w.phase !== 'ended') this.end('refused');
  }

  private expireIfDue(): void {
    if (this.w && this.w.phase !== 'ended' && this.deps.now() >= this.w.expiresAt) this.end('expired');
  }

  private end(reason: PairEnded): void {
    const w = this.w;
    if (!w || w.phase === 'ended') return;
    w.phase = 'ended';
    w.ended = reason;
    const waiters = w.waiters;
    w.waiters = [];
    for (const f of waiters) f();
    this.deps.onChange?.();
  }
}
