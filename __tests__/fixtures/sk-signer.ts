/**
 * A stand-in for the owner's YubiKey in tests: software keys that sign in the exact `sk-ssh-ed25519@openssh.com` and
 * `sk-ecdsa-sha2-nistp256@openssh.com` formats a FIDO2 credential produces (OpenSSH's PROTOCOL.u2f and PROTOCOL.sshsig).
 * The Ed25519 layout was checked against `ssh-keygen -Y verify` (reports/hot-reload/measure, run-3). Every way a real
 * signature can differ is a knob: the flags, the application, the namespace, the hash, the bytes the authenticator signs.
 */
import crypto from 'node:crypto';

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
export const sshString = (b: Buffer | string) => { const x = Buffer.isBuffer(b) ? b : Buffer.from(b); return Buffer.concat([u32(x.length), x]); };
const sha = (alg: string, b: Buffer) => crypto.createHash(alg).update(b).digest();
const mpint = (b: Buffer) => { let x = b; while (x.length > 1 && x[0] === 0 && !(x[1] & 0x80)) x = x.subarray(1); if (x[0] & 0x80) x = Buffer.concat([Buffer.from([0]), x]); return sshString(x); };

export type SkKind = 'ed25519' | 'ecdsa';
export interface SkKey { kind: SkKind; application: string; blob: Buffer; line: string; sign: (data: Buffer) => Buffer }

export function makeSkKey(kind: SkKind = 'ed25519', application = 'ssh:tars-signing'): SkKey {
  if (kind === 'ed25519') {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url');
    const type = 'sk-ssh-ed25519@openssh.com';
    const blob = Buffer.concat([sshString(type), sshString(pub), sshString(application)]);
    return { kind, application, blob, line: `${type} ${blob.toString('base64')} test`, sign: (d) => crypto.sign(null, d, privateKey) };
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const q = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x as string, 'base64url'), Buffer.from(jwk.y as string, 'base64url')]);
  const type = 'sk-ecdsa-sha2-nistp256@openssh.com';
  const blob = Buffer.concat([sshString(type), sshString('nistp256'), sshString(q), sshString(application)]);
  return {
    kind, application, blob, line: `${type} ${blob.toString('base64')} test`,
    // The inner blob: mpint r, mpint s.
    sign: (d) => { const rs = crypto.sign('sha256', d, { key: privateKey, dsaEncoding: 'ieee-p1363' }); return Buffer.concat([mpint(rs.subarray(0, 32)), mpint(rs.subarray(32))]); },
  };
}

export interface SignOptions {
  namespace: string;
  flags?: number;
  counter?: number;
  hash?: 'sha512' | 'sha256';
  /** The authenticator is handed the file itself rather than the sshsig blob around it (the wrong construction). */
  bareFile?: boolean;
  /** An application other than the key's own, in the authenticator's data (a forgery). */
  signedApplication?: string;
  version?: number;
}

/** The armored `-----BEGIN SSH SIGNATURE-----` text of `message`, as `ssh-keygen -Y sign` with that key would write. */
export function skSign(key: SkKey, message: Buffer, o: SignOptions): string {
  const hash = o.hash ?? 'sha512';
  const flags = o.flags ?? 0x05;
  const counter = o.counter ?? 1;
  const toSign = o.bareFile ? message
    : Buffer.concat([Buffer.from('SSHSIG'), sshString(o.namespace), sshString(''), sshString(hash), sshString(sha(hash, message))]);
  const authData = Buffer.concat([sha('sha256', Buffer.from(o.signedApplication ?? key.application)), Buffer.from([flags]), u32(counter), sha('sha256', toSign)]);
  const type = key.kind === 'ed25519' ? 'sk-ssh-ed25519@openssh.com' : 'sk-ecdsa-sha2-nistp256@openssh.com';
  const sigBlob = Buffer.concat([sshString(type), sshString(key.sign(authData)), Buffer.from([flags]), u32(counter)]);
  const blob = Buffer.concat([Buffer.from('SSHSIG'), u32(o.version ?? 1), sshString(key.blob), sshString(o.namespace), sshString(''), sshString(hash), sshString(sigBlob)]);
  return `-----BEGIN SSH SIGNATURE-----\n${blob.toString('base64').match(/.{1,70}/g)!.join('\n')}\n-----END SSH SIGNATURE-----\n`;
}
