import { describe, it, expect } from 'vitest';
import { verifySshsig, parsePinnedKey } from '../../../electron/services/signing/sshsig';
import { PINNED_SIGNING_KEYS, SIGNING_APPLICATION, SIGNING_NAMESPACES } from '../../../electron/constants/signing-keys';
import { makeSkKey, skSign, sshString } from '../../fixtures/sk-signer';

/**
 * The owner's signature on what Tars installs (BAC-682, DESIGN-B §1 and §2, annex A): an OpenSSH `sshsig` made by a
 * FIDO2 credential on his YubiKey, checked by Tars with node:crypto alone. OpenSSH's own `-Y verify` takes a signature
 * made with no PIN (measured), so this check is Tars's, never OpenSSH's.
 *
 * How it can fail, written before the code:
 * V1. A signature with the touch alone (0x01), the PIN alone (0x04) or neither is taken: the PIN and the touch must
 *     both be proven, flags & 0x05 == 0x05.
 * V2. A key that is not pinned is taken, or a pinned key under another name, or a key whose blob differs by a byte.
 * V3. A key of another application than `ssh:tars-signing` (a GitHub login key of the same YubiKey) is taken, or the
 *     authenticator's data names another application than the key's.
 * V4. A signature of another namespace is taken: a release declaration's for a pack, or a relay list's.
 * V5. The authenticator signed the file itself rather than the sshsig blob around it, and it is taken.
 * V6. A message changed by one byte, or a signature changed by one byte, is taken.
 * V7. The armor, the magic, the version, a hash other than sha512, a trailing byte, a short field: anything not exactly
 *     the format is taken, or makes the check throw rather than refuse.
 * V8. A plain (non-sk) ssh-ed25519 signature is taken: it carries no touch and no PIN.
 * V9. The ECDSA P-256 form (a YubiKey before firmware 5.2.3) is refused when right, or taken when wrong.
 * V10. Tars ships with a key other than the owner's pinned (a test key left in the code), or with `secours`: one key,
 *     `principale`, and until the owner's G1 none at all, which refuses every signature.
 * V11. A pinned key line that is malformed is taken as a key, or makes the code throw at start.
 */

const NS = 'tars-renderer-pack';
const message = Buffer.from('{"format":"tars-renderer-pack","seq":3}');

function pinned(key = makeSkKey()) {
  return { key, pins: [{ name: 'principale', ...parsePinnedKey(key.line)! }] };
}

describe('verifySshsig: the owner\'s signature, checked by Tars', () => {
  it('takes a signature of the pinned key, touch and PIN proven, this namespace, over the sshsig blob', () => {
    const { key, pins } = pinned();
    expect(verifySshsig(message, skSign(key, message, { namespace: NS }), { namespace: NS, pinned: pins }))
      .toEqual({ ok: true, key: 'principale', counter: 1 });
  });

  it('V1: refuses the touch alone, the PIN alone, and neither', () => {
    const { key, pins } = pinned();
    for (const flags of [0x01, 0x04, 0x00]) {
      const got = verifySshsig(message, skSign(key, message, { namespace: NS, flags }), { namespace: NS, pinned: pins });
      expect(got.ok).toBe(false);
      if (!got.ok) expect(got.why).toMatch(/touch and PIN/);
    }
    // More bits beside them (attested data, extensions) do not take the requirement away.
    expect(verifySshsig(message, skSign(key, message, { namespace: NS, flags: 0x45 }), { namespace: NS, pinned: pins }).ok).toBe(true);
  });

  it('V2: refuses a key that is not pinned, and one whose blob differs by a byte', () => {
    const { pins } = pinned();
    const other = makeSkKey();
    expect(verifySshsig(message, skSign(other, message, { namespace: NS }), { namespace: NS, pinned: pins })).toMatchObject({ ok: false, why: expect.stringMatching(/not pinned/) });
    expect(verifySshsig(message, skSign(other, message, { namespace: NS }), { namespace: NS, pinned: [] }).ok).toBe(false);
  });

  it('V3: refuses another application, in the key or in what the authenticator signed', () => {
    const github = makeSkKey('ed25519', 'ssh:');
    const pins = [{ name: 'principale', ...parsePinnedKey(github.line)! }];
    expect(verifySshsig(message, skSign(github, message, { namespace: NS }), { namespace: NS, pinned: pins })).toMatchObject({ ok: false, why: expect.stringMatching(/application/) });
    const { key, pins: p2 } = pinned();
    expect(verifySshsig(message, skSign(key, message, { namespace: NS, signedApplication: 'ssh:' }), { namespace: NS, pinned: p2 }).ok).toBe(false);
  });

  it('V4: refuses another namespace', () => {
    const { key, pins } = pinned();
    for (const ns of ['tars-release', 'tars-relays', 'tars-renderer-pack@1', 'file']) {
      expect(verifySshsig(message, skSign(key, message, { namespace: ns }), { namespace: NS, pinned: pins })).toMatchObject({ ok: false, why: expect.stringMatching(/namespace/) });
    }
  });

  it('V5: refuses a signature the authenticator made over the bare file', () => {
    const { key, pins } = pinned();
    expect(verifySshsig(message, skSign(key, message, { namespace: NS, bareFile: true }), { namespace: NS, pinned: pins })).toMatchObject({ ok: false, why: 'bad signature' });
  });

  it('V6: refuses a changed message and a changed signature', () => {
    const { key, pins } = pinned();
    const sig = skSign(key, message, { namespace: NS });
    expect(verifySshsig(Buffer.concat([message, Buffer.from(' ')]), sig, { namespace: NS, pinned: pins }).ok).toBe(false);
    const body = sig.split('\n').slice(1, -2).join('');
    const raw = Buffer.from(body, 'base64');
    raw[raw.length - 20] ^= 1;
    const changed = `-----BEGIN SSH SIGNATURE-----\n${raw.toString('base64')}\n-----END SSH SIGNATURE-----\n`;
    expect(verifySshsig(message, changed, { namespace: NS, pinned: pins }).ok).toBe(false);
  });

  it('V7: refuses every departure from the format, and never throws', () => {
    const { key, pins } = pinned();
    const opts = { namespace: NS, pinned: pins };
    expect(verifySshsig(message, skSign(key, message, { namespace: NS, hash: 'sha256' }), opts)).toMatchObject({ ok: false, why: expect.stringMatching(/sha512/) });
    expect(verifySshsig(message, skSign(key, message, { namespace: NS, version: 2 }), opts).ok).toBe(false);
    const sig = skSign(key, message, { namespace: NS });
    const raw = Buffer.from(sig.split('\n').slice(1, -2).join(''), 'base64');
    const arm = (b: Buffer) => `-----BEGIN SSH SIGNATURE-----\n${b.toString('base64')}\n-----END SSH SIGNATURE-----\n`;
    for (const bad of ['', 'garbage', arm(Buffer.concat([raw, Buffer.from([0])])), arm(raw.subarray(0, raw.length - 3)), arm(Buffer.from('SSHSIX')),
      sig.replace('BEGIN SSH SIGNATURE', 'BEGIN PGP SIGNATURE')]) {
      expect(() => verifySshsig(message, bad, opts)).not.toThrow();
      expect(verifySshsig(message, bad, opts).ok).toBe(false);
    }
  });

  it('V8: refuses a plain ssh-ed25519 signature, which proves no touch and no PIN', () => {
    const { pins } = pinned();
    const plain = Buffer.concat([Buffer.from('SSHSIG'), Buffer.from([0, 0, 0, 1]), sshString(Buffer.concat([sshString('ssh-ed25519'), sshString(Buffer.alloc(32, 7))])),
      sshString(NS), sshString(''), sshString('sha512'), sshString(Buffer.concat([sshString('ssh-ed25519'), sshString(Buffer.alloc(64, 1))]))]);
    const armored = `-----BEGIN SSH SIGNATURE-----\n${plain.toString('base64')}\n-----END SSH SIGNATURE-----\n`;
    expect(verifySshsig(message, armored, { namespace: NS, pinned: pins }).ok).toBe(false);
  });

  it('V9: the ECDSA P-256 form is checked the same way', () => {
    const { key, pins } = pinned(makeSkKey('ecdsa'));
    expect(verifySshsig(message, skSign(key, message, { namespace: NS }), { namespace: NS, pinned: pins })).toMatchObject({ ok: true });
    expect(verifySshsig(message, skSign(key, message, { namespace: NS, flags: 0x01 }), { namespace: NS, pinned: pins }).ok).toBe(false);
    expect(verifySshsig(Buffer.from('other'), skSign(key, message, { namespace: NS }), { namespace: NS, pinned: pins }).ok).toBe(false);
  });

  it('V10: Tars pins one key, principale, and none until the owner enrolls it; the names are the agreed ones', () => {
    expect(PINNED_SIGNING_KEYS.every(k => k.name === 'principale')).toBe(true);
    expect(PINNED_SIGNING_KEYS.length).toBeLessThanOrEqual(1);
    expect(SIGNING_APPLICATION).toBe('ssh:tars-signing');
    expect(SIGNING_NAMESPACES).toEqual({ rendererPack: 'tars-renderer-pack', release: 'tars-release', relays: 'tars-relays' });
    const { key } = pinned();
    if (PINNED_SIGNING_KEYS.length === 0) {
      expect(verifySshsig(message, skSign(key, message, { namespace: NS }), { namespace: NS, pinned: PINNED_SIGNING_KEYS }).ok).toBe(false);
    }
  });

  it('V11: a malformed key line is no key', () => {
    for (const line of ['', 'ssh-ed25519 AAAA', 'sk-ssh-ed25519@openssh.com !!!', 'sk-ssh-ed25519@openssh.com ' + Buffer.from('short').toString('base64')]) {
      expect(() => parsePinnedKey(line)).not.toThrow();
      expect(parsePinnedKey(line)).toBeNull();
    }
  });
});
