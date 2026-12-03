import * as crypto from 'crypto';

/**
 * The bytes a phone and Tars agree on (reports/mobile/PLAN.md § 2.2; the Audit's M7, M8, S6 and its nits 3 and 5).
 *
 * Every input has a fixed length (65-byte uncompressed P-256 points, 32-byte nonces and hashes, the 12-character code)
 * and every use its own tag, so no two transcripts read alike and no signature made for one use holds for another:
 * `tars-pair-v1/commit`, `/compare`, `/reveal` for the pairing's transcript, `tars-pair-v2/answer` for its answers and
 * `tars-answer-v2` for a paired phone's (PR 3: both carry the record's count of revocations, the Audit's M14).
 * `e2e/fake-phone.mjs` implements the same bytes apart from this file, as the store app will.
 */

export const PAIR_TAG = 'tars-pair-v1';
export const PAIR_ANSWER_TAG = 'tars-pair-v2/answer';
export const ANSWER_TAG = 'tars-answer-v2';
/** T3 Code's alphabet: 32 characters, no 0, 1, I or O. */
export const PAIR_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_LENGTH = 12;

const POINT_BYTES = 65;
const NONCE_BYTES = 32;
const HASH_BYTES = 32;
const CODE_PATTERN = new RegExp(`^[${PAIR_ALPHABET}]{${CODE_LENGTH}}$`);

/** base64url without padding, read in one spelling only: what does not encode back the same is no value. */
export const b64u = {
  encode: (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url'),
  decode(value: unknown, length?: number): Buffer | null {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value)) return null;
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value) return null;
    if (length !== undefined && bytes.length !== length) return null;
    return bytes;
  },
};

const sha256 = (...parts: Uint8Array[]): Buffer => {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};
const label = (what: string): Buffer => Buffer.from(`${PAIR_TAG}/${what}`, 'utf8');

function exact(bytes: Buffer, length: number, what: string): Buffer {
  if (!Buffer.isBuffer(bytes) || bytes.length !== length) throw new Error(`${what} must be ${length} bytes`);
  return bytes;
}

function codeBytes(code: string): Buffer {
  if (!CODE_PATTERN.test(code)) throw new Error(`the code must be ${CODE_LENGTH} characters of the pairing alphabet`);
  return Buffer.from(code, 'ascii');
}

/** A new code: 12 characters, 5 bits each from a secure source (32 divides 256, so no character is likelier). */
export function newPairCode(randomBytes: (n: number) => Buffer = crypto.randomBytes): string {
  return Array.from(randomBytes(CODE_LENGTH), (b) => PAIR_ALPHABET[b & 31]).join('');
}

/** A code as typed or scanned: dashes and spaces dropped, upper case; anything else is no code. */
export function normalizePairCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const code = input.replace(/[\s-]/g, '').toUpperCase();
  return CODE_PATTERN.test(code) ? code : null;
}

export const displayPairCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;

export const pairCodeHash = (code: string): Buffer => sha256(codeBytes(code));

/** A P-256 public key (or the public half of a private one) as its 65-byte uncompressed point. */
export function pointOf(key: crypto.KeyObject): Buffer {
  const pub = key.type === 'private' ? crypto.createPublicKey(key) : key;
  const jwk = pub.export({ format: 'jwk' });
  if (jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') throw new Error('not a P-256 key');
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
}

/** The key a 65-byte point names, or null when it is not a P-256 point. */
export function publicKeyOf(point: Buffer): crypto.KeyObject | null {
  if (!Buffer.isBuffer(point) || point.length !== POINT_BYTES || point[0] !== 4) return null;
  try {
    return crypto.createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: b64u.encode(point.subarray(1, 33)), y: b64u.encode(point.subarray(33, 65)) },
      format: 'jwk',
    });
  } catch {
    return null;
  }
}

export const macKeyFingerprint = (macKey: Buffer): string => b64u.encode(sha256(exact(macKey, POINT_BYTES, 'the Mac key')));

/** The phone's commitment (M8): its two keys and its nonce, fixed before it sees the Mac's key. */
export function commitmentOf(readKey: Buffer, actKey: Buffer, np: Buffer): Buffer {
  return sha256(label('commit'), exact(readKey, POINT_BYTES, 'the read key'), exact(actKey, POINT_BYTES, 'the act key'), exact(np, NONCE_BYTES, 'the nonce'));
}

/** The 8 characters both screens show: 40 bits of the transcript, in the pairing alphabet, as `ABCD-EFGH`. */
export function comparisonCode(i: { macKey: Buffer; readKey: Buffer; actKey: Buffer; nm: Buffer; np: Buffer; code: string }): string {
  const digest = sha256(
    label('compare'), exact(i.macKey, POINT_BYTES, 'the Mac key'), exact(i.readKey, POINT_BYTES, 'the read key'),
    exact(i.actKey, POINT_BYTES, 'the act key'), exact(i.nm, NONCE_BYTES, 'the Mac nonce'), exact(i.np, NONCE_BYTES, 'the phone nonce'),
    codeBytes(i.code),
  );
  // 40 bits fit a number exactly (2^40 < 2^53).
  let v = digest.readUIntBE(0, 5);
  let out = '';
  for (let k = 0; k < 8; k++) {
    out = PAIR_ALPHABET[v % 32] + out;
    v = Math.floor(v / 32);
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/** What the reveal binds besides the keys: the name and platform as the phone sent them, and its push token. */
export function extrasDigest(e: { name: string; platform: string; pushToken?: string }): Buffer {
  return sha256(Buffer.from(JSON.stringify([e.name, e.platform, e.pushToken ?? '']), 'utf8'));
}

/** The whole transcript the reveal is signed over by the act key (the Audit's nit 4). */
export function revealTranscript(i: {
  code: string; commitment: Buffer; macKey: Buffer; nm: Buffer; readKey: Buffer; actKey: Buffer; np: Buffer; extras: Buffer;
}): Buffer {
  return Buffer.concat([
    label('reveal'), pairCodeHash(i.code), exact(i.commitment, HASH_BYTES, 'the commitment'), exact(i.macKey, POINT_BYTES, 'the Mac key'),
    exact(i.nm, NONCE_BYTES, 'the Mac nonce'), exact(i.readKey, POINT_BYTES, 'the read key'), exact(i.actKey, POINT_BYTES, 'the act key'),
    exact(i.np, NONCE_BYTES, 'the phone nonce'), exact(i.extras, HASH_BYTES, 'the extras'),
  ]);
}

/** ES256 with the raw 64-byte r || s signature. */
export const signRaw = (privateKey: crypto.KeyObject, data: Buffer): Buffer =>
  crypto.sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });

export function verifyRaw(point: Buffer, data: Buffer, signature: Buffer | null): boolean {
  const key = publicKeyOf(point);
  if (!key || !signature || signature.length !== 64) return false;
  try {
    return crypto.verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
}

/** A request's canonical string: what its proof signed, the device apart (M7). No field holds a newline. */
export const canonicalOf = (f: { m: string; p: string; t: number; n: string; h: string }): string =>
  [f.m, f.p, String(f.t), f.n, f.h].join('\n');

/** The record's count of revocations as it is signed: a decimal safe whole number of 0 or more, never anything else (N21). */
const countLine = (revocations: number): string => {
  if (!Number.isSafeInteger(revocations) || revocations < 0) throw new Error(`not a count of revocations: ${revocations}`);
  return String(revocations);
};

/** What the Mac signs on a pairing answer: its own tag, the status, the count of revocations, the request's body, the answer's. */
const pairAnswerInput = (requestBody: Buffer, status: number, revocations: number, body: string): Buffer =>
  Buffer.concat([Buffer.from(`${PAIR_ANSWER_TAG}\n${status}\n${countLine(revocations)}\n`, 'utf8'), sha256(requestBody), sha256(Buffer.from(body, 'utf8'))]);

export const signPairAnswer = (privateKey: crypto.KeyObject, requestBody: Buffer, status: number, revocations: number, body: string): string =>
  b64u.encode(signRaw(privateKey, pairAnswerInput(requestBody, status, revocations, body)));

export interface DeviceAnswer { deviceId: string; canonical: string; status: number; revocations: number; body: string }

/**
 * What the Mac signs on a paired phone's answer (S6): the tag, the device, the request it verified, the status, the
 * record's count of revocations on its own line (M14, N21), the body.
 */
const deviceAnswerInput = (a: DeviceAnswer): Buffer =>
  Buffer.concat([Buffer.from(`${ANSWER_TAG}\n${a.deviceId}\n${a.canonical}\n${a.status}\n${countLine(a.revocations)}\n`, 'utf8'), sha256(Buffer.from(a.body, 'utf8'))]);

export const signAnswer = (privateKey: crypto.KeyObject, a: DeviceAnswer): string => b64u.encode(signRaw(privateKey, deviceAnswerInput(a)));

export const verifyAnswer = (macKey: Buffer, a: DeviceAnswer, signature: string): boolean =>
  Number.isSafeInteger(a.revocations) && a.revocations >= 0 && verifyRaw(macKey, deviceAnswerInput(a), b64u.decode(signature, 64));
