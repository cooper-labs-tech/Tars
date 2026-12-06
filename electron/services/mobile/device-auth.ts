import * as crypto from 'crypto';
import { b64u, canonicalOf, verifyRaw } from './pair-crypto';
import { LAPSE_MS, type MobileDevice, type MobileRight } from './device-registry';

/**
 * The proof every paired phone's request carries (reports/mobile/PLAN.md § 2.2 step 6; the Audit's M7 and S6).
 *
 * `Tars-Device: <id>` and `Tars-Proof: <header>.<payload>.<signature>`, a compact JWS made by the phone's read key, or
 * by its act key for an act (whose every use asks the owner's Face ID). The payload names the device, the method, the
 * path with its query exactly as received, the time, a nonce and the body's SHA-256. There is no bearer token.
 *
 * Refused, unsigned and flat (401): a missing or malformed header, an unknown, revoked or lapsed phone, a signature that
 * does not hold, a field that is not the request's, a time out of 60 s, or before Tars started or in its first minute
 * (the nonce memory dies with a restart, and a phone's clock may run 60 s ahead: the Audit's L2 of #747), a nonce seen
 * in the last 120 s. A phone is answered again a minute after Tars starts. Refused 403, the proof good: an act signed
 * by the read key, a right the phone was not paired with. Only a proof that held gives the canonical string the Mac
 * signs its answer over.
 */

const SKEW_S = 60;
const NONCE_KEEP_MS = 120_000;
const DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A phone refused a right it was not paired with: by a route, here, or by an act that needs more than its route (phone-acts.ts). */
export const NOT_PAIRED_FOR = 'This phone was not paired with that right.';

export interface ProofCheck {
  method: string;
  /** The path and query as received (`req.url`), never a decoded form. */
  rawUrl: string;
  body: Buffer;
  deviceHeader: unknown;
  proofHeader: unknown;
  need: 'read' | 'act';
  right?: MobileRight;
}

export type ProofResult =
  | { ok: true; device: MobileDevice; kid: 'read' | 'act'; canonical: string }
  /** A revoked or lapsed phone whose proof held against its own keys: told so, in an answer the Mac signs (S6). */
  | { ok: false; status: 410; error: string; standing: 'revoked' | 'lapsed'; device: MobileDevice; canonical: string }
  /** A proof that held, for an act signed by the read key or a right not granted: refused, in an answer the Mac signs. */
  | { ok: false; status: 403; error: string; device: MobileDevice; canonical: string }
  /** No proof that held: refused flat, and never signed. */
  | { ok: false; status: 401; error: string };

interface Payload { d: string; m: string; p: string; t: number; n: string; h: string }

function parseJson(part: string): Record<string, unknown> | null {
  const bytes = b64u.decode(part);
  if (!bytes) return null;
  try {
    const v: unknown = JSON.parse(bytes.toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function payloadOf(v: Record<string, unknown> | null): Payload | null {
  if (!v) return null;
  const { d, m, p, t, n, h } = v;
  if (typeof d !== 'string' || typeof m !== 'string' || typeof p !== 'string' || typeof n !== 'string' || typeof h !== 'string') return null;
  if (typeof t !== 'number' || !Number.isInteger(t)) return null;
  if (!/^[A-Z]{1,10}$/.test(m) || p.length > 2048 || /[\r\n]/.test(p) || !/^[A-Za-z0-9_-]{16,64}$/.test(n)) return null;
  return { d, m, p, t, n, h };
}

/**
 * `find` gives the phone whatever its standing, revoked and lapsed ones included, from a registry that opened: a
 * revoked phone's proof is checked against its own keys before it is told so. It answers after a wait (the sealed
 * registry's async read): everything after it, the nonce's note included, runs in one stretch once it answered, so
 * one proof checked twice at once passes once.
 */
export function proofVerifier(deps: { now(): number; startedAt: number; find(id: string): Promise<MobileDevice | undefined> }) {
  const seen = new Map<string, number>();
  const unauthorized: ProofResult = { ok: false, status: 401, error: 'Unauthorized' };

  return {
    async verify(c: ProofCheck): Promise<ProofResult> {
      if (typeof c.deviceHeader !== 'string' || !DEVICE_ID.test(c.deviceHeader)) return unauthorized;
      if (typeof c.proofHeader !== 'string' || c.proofHeader.length > 4096) return unauthorized;
      const parts = c.proofHeader.split('.');
      if (parts.length !== 3) return unauthorized;
      const header = parseJson(parts[0]);
      const payload = payloadOf(parseJson(parts[1]));
      if (!header || header.alg !== 'ES256' || header.typ !== 'tars-proof' || (header.kid !== 'read' && header.kid !== 'act') || !payload) return unauthorized;
      const kid = header.kid;
      if (payload.d !== c.deviceHeader) return unauthorized;
      const device = await deps.find(payload.d);
      if (!device) return unauthorized;
      const point = b64u.decode(kid === 'act' ? device.actKey : device.readKey, 65);
      if (!point || !verifyRaw(point, Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'), b64u.decode(parts[2], 64))) return unauthorized;
      if (payload.m !== c.method || payload.p !== c.rawUrl) return unauthorized;
      if (payload.h !== b64u.encode(crypto.createHash('sha256').update(c.body).digest())) return unauthorized;
      const now = deps.now();
      const nowS = Math.floor(now / 1000);
      // Dated in Tars's first minute, a proof may have been made before the restart by a phone whose clock runs ahead.
      if (Math.abs(payload.t - nowS) > SKEW_S || payload.t < Math.floor(deps.startedAt / 1000) + SKEW_S) return unauthorized;
      for (const [k, until] of seen) if (until <= now) seen.delete(k);
      const nonceKey = `${payload.d}:${payload.n}`;
      if (seen.has(nonceKey)) return unauthorized;
      seen.set(nonceKey, now + NONCE_KEEP_MS);
      const canonical = canonicalOf(payload);
      const standing = device.revokedAt !== undefined ? 'revoked' : now - device.lastSeenAt > LAPSE_MS ? 'lapsed' : 'live';
      if (standing !== 'live') return { ok: false, status: 410, error: standing, standing, device, canonical };
      if (c.need === 'act' && kid !== 'act') return { ok: false, status: 403, error: 'This act is signed with the key that asks for Face ID.', device, canonical };
      if (c.right && !device.rights.includes(c.right)) return { ok: false, status: 403, error: NOT_PAIRED_FOR, device, canonical };
      return { ok: true, device, kid, canonical };
    },
  };
}

export type ProofVerifier = ReturnType<typeof proofVerifier>;
