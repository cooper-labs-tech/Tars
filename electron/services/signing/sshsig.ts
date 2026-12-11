/**
 * The owner's signature, checked by Tars with node:crypto alone (BAC-682, DESIGN-B §1 and §2, annex A).
 *
 * An OpenSSH `sshsig` (PROTOCOL.sshsig) made by a FIDO2 credential on the owner's YubiKey (PROTOCOL.u2f):
 * `sk-ssh-ed25519@openssh.com`, or `sk-ecdsa-sha2-nistp256@openssh.com` on a key older than firmware 5.2.3. The
 * authenticator signs `SHA256(application) || flags || counter || SHA256(signed data)`, where the signed data is the
 * sshsig blob (magic, namespace, reserved, hash algorithm, the message's digest), never the message itself.
 *
 * Taken only when all of these hold: the armor and the format exactly; version 1; the namespace of the place that
 * checks; sha512; a key pinned by its exact blob; the application `ssh:tars-signing`; the touch AND the PIN in the
 * signed flags (0x01 user present, 0x04 user verified: OpenSSH's own `-Y verify` takes a signature without the PIN,
 * measured, so this check is Tars's); the signature valid. Anything else is refused with a reason, never thrown.
 */
import crypto from 'node:crypto';
import { SIGNING_APPLICATION } from '../../constants/signing-keys';

export interface PinnedKey {
  name: string;
  /** The key blob, exactly as `ssh-keygen` writes it in the .pub line. */
  blob: Buffer;
}

export type SshsigResult = { ok: true; key: string; counter: number } | { ok: false; why: string };

const ED = 'sk-ssh-ed25519@openssh.com';
const EC = 'sk-ecdsa-sha2-nistp256@openssh.com';
/** User present (the touch) and user verified (the PIN). */
const TOUCH_AND_PIN = 0x05;

class Reader {
  private at = 0;
  constructor(private readonly b: Buffer) {}
  bytes(n: number): Buffer {
    if (n < 0 || this.at + n > this.b.length) throw new Error('short');
    const out = this.b.subarray(this.at, this.at + n);
    this.at += n;
    return out;
  }
  u32(): number { return this.bytes(4).readUInt32BE(0); }
  u8(): number { return this.bytes(1)[0]; }
  string(): Buffer { return this.bytes(this.u32()); }
  done(): boolean { return this.at === this.b.length; }
}

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const sshString = (b: Buffer | string) => { const x = Buffer.isBuffer(b) ? b : Buffer.from(b); return Buffer.concat([u32(x.length), x]); };
const sha = (alg: string, b: Buffer) => crypto.createHash(alg).update(b).digest();

/** A pinned key from its .pub line (`<type> <base64 blob> [comment]`), or null when the line is not an sk key Tars reads. */
export function parsePinnedKey(line: string): { blob: Buffer } | null {
  const parts = String(line ?? '').trim().split(/\s+/);
  if (parts.length < 2 || (parts[0] !== ED && parts[0] !== EC) || !/^[A-Za-z0-9+/]+={0,2}$/.test(parts[1])) return null;
  const blob = Buffer.from(parts[1], 'base64');
  try {
    const parsed = parseKeyBlob(blob);
    return parsed && parsed.type === parts[0] ? { blob } : null;
  } catch {
    return null;
  }
}

type ParsedKey = { type: typeof ED; pub: Buffer; application: string } | { type: typeof EC; point: Buffer; application: string };

function parseKeyBlob(blob: Buffer): ParsedKey | null {
  const r = new Reader(blob);
  const type = r.string().toString('latin1');
  if (type === ED) {
    const pub = r.string();
    const application = r.string().toString('utf8');
    return r.done() && pub.length === 32 ? { type: ED, pub, application } : null;
  }
  if (type === EC) {
    if (r.string().toString('latin1') !== 'nistp256') return null;
    const point = r.string();
    const application = r.string().toString('utf8');
    return r.done() && point.length === 65 && point[0] === 4 ? { type: EC, point, application } : null;
  }
  return null;
}

/** An mpint, as an unsigned big-endian of exactly `len` bytes, or null. */
function mpintTo(b: Buffer, len: number): Buffer | null {
  let x = b;
  while (x.length > 0 && x[0] === 0) x = x.subarray(1);
  if (x.length > len) return null;
  return Buffer.concat([Buffer.alloc(len - x.length), x]);
}

function verifyKey(key: ParsedKey, data: Buffer, sig: Buffer): boolean {
  if (key.type === ED) {
    if (sig.length !== 64) return false;
    const k = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key.pub.toString('base64url') }, format: 'jwk' });
    return crypto.verify(null, data, k, sig);
  }
  const inner = new Reader(sig);
  const r = mpintTo(inner.string(), 32);
  const s = mpintTo(inner.string(), 32);
  if (!r || !s || !inner.done()) return false;
  const k = crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: key.point.subarray(1, 33).toString('base64url'), y: key.point.subarray(33).toString('base64url') },
    format: 'jwk',
  });
  return crypto.verify('sha256', data, { key: k, dsaEncoding: 'ieee-p1363' }, Buffer.concat([r, s]));
}

/** Whether `armored` is the owner's signature of `message` for `namespace`, by a pinned key. Never throws. */
export function verifySshsig(message: Buffer, armored: string, opts: { namespace: string; pinned: ReadonlyArray<PinnedKey> }): SshsigResult {
  const no = (why: string): SshsigResult => ({ ok: false, why });
  try {
    const m = /^-----BEGIN SSH SIGNATURE-----\r?\n([A-Za-z0-9+/=\r\n]+?)\r?\n-----END SSH SIGNATURE-----\r?\n?$/.exec(String(armored ?? '').trim() + '\n');
    if (!m) return no('not an SSH signature');
    const r = new Reader(Buffer.from(m[1].replace(/\s+/g, ''), 'base64'));
    if (r.bytes(6).toString('latin1') !== 'SSHSIG') return no('not an SSH signature');
    if (r.u32() !== 1) return no('an SSH signature of another version');
    const keyBlob = r.string();
    const namespace = r.string().toString('utf8');
    r.string(); // reserved
    const hash = r.string().toString('latin1');
    const sigBlob = r.string();
    if (!r.done()) return no('bytes after the signature');
    if (namespace !== opts.namespace) return no(`signed for another namespace (${namespace})`);
    if (hash !== 'sha512') return no('not hashed with sha512');
    const pin = opts.pinned.find(p => p.blob.equals(keyBlob));
    if (!pin) return no('signed by a key that is not pinned');
    const key = parseKeyBlob(keyBlob);
    if (!key) return no('not a security key');
    if (key.application !== SIGNING_APPLICATION) return no(`a key of another application (${key.application})`);
    const s = new Reader(sigBlob);
    if (s.string().toString('latin1') !== key.type) return no('a signature of another key type');
    const sig = s.string();
    const flags = s.u8();
    const counter = s.u32();
    if (!s.done()) return no('bytes after the signature');
    if ((flags & TOUCH_AND_PIN) !== TOUCH_AND_PIN) return no('the touch and PIN are not both proven');
    const signedData = Buffer.concat([Buffer.from('SSHSIG'), sshString(namespace), sshString(''), sshString(hash), sshString(sha('sha512', message))]);
    const authData = Buffer.concat([sha('sha256', Buffer.from(key.application, 'utf8')), Buffer.from([flags]), u32(counter), sha('sha256', signedData)]);
    if (!verifyKey(key, authData, sig)) return no('bad signature');
    return { ok: true, key: pin.name, counter };
  } catch {
    return no('not an SSH signature Tars can read');
  }
}
