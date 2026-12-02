import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import Module from 'node:module';
import { sealedStore, safeStorageBackend, sealBackend, type SealBackend } from '../../../electron/services/sealed-store';

/**
 * A secret kept sealed by the system's own store (Electron's safeStorage: the macOS keychain, DPAPI, libsecret), for
 * the tokens of the kanbans and, later, the Claude proxy's key (the Audit's C1 on the CLIProxyAPI plan, S1 and S4 on
 * #718).
 *
 * How it fails, written before the code:
 *  1. A secret is written in clear: the file holds the token's text.
 *  2. The file or its folder can be read by another user (not 0600 in a 0700 folder).
 *  3. With no store to seal with (safeStorage unavailable), the secret is written anyway, in clear or under a key that
 *     protects nothing, instead of being refused with words a person can act on.
 *  4. On Linux with no secret service, safeStorage's `basic_text` (a key compiled into Electron) is taken as a seal.
 *  5. What is read back differs from what was written, or a second write leaves the first value.
 *  6. A file that is not sealed (planted in clear, or by an older Tars) is read as the secret.
 *  7. A damaged file throws, instead of answering that the secret cannot be read.
 *  8. Removing the secret leaves the file.
 *  9. (QA's gate at 04797cb5f, written after the code, which already met it.) The backends Tars really uses: Linux's
 *     `basic_text` taken as a seal by safeStorageBackend itself (item 4's case holds a stand-in that refuses it on its
 *     own), or the E2E suite's test key chosen in a packaged build, where it would sit beside the tokens it seals.
 * 10. (The Audit's S-I on #726, written before the code.) A sealed file edited without the key is read as a changed
 *     value. safeStorage is AES-CBC with no MAC on macOS and Linux (Chromium's OSCrypt): a byte flipped in one block
 *     garbles that block and flips the same byte of the next, so a blind edit can decrypt, without an error, into a
 *     value of the editor's choosing. read() must refuse it, saying the file was damaged or edited.
 * 11. The same edit on an authenticated backend (GCM, as the E2E suite's and Windows') is read as a value.
 */

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-')); });

/** A stand-in for safeStorage: a real cipher under a key the test holds, so a seal is a seal. */
function fakeSafeStorage(opts: { available?: boolean; backend?: string } = {}): SealBackend {
  const key = crypto.randomBytes(32);
  return {
    available: () => opts.available === false
      ? { ok: false, why: 'safeStorage is not available' }
      : opts.backend === 'basic_text'
        ? { ok: false, why: 'no secret service: basic_text' }
        : { ok: true },
    encrypt: (plain: string) => {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    decrypt: (sealed: Buffer) => {
      const d = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
      d.setAuthTag(sealed.subarray(12, 28));
      return Buffer.concat([d.update(sealed.subarray(28)), d.final()]).toString('utf8');
    },
  };
}

/**
 * A stand-in for safeStorage on macOS and Linux, as Chromium's OSCrypt seals there: AES-CBC under a fixed IV, PKCS#7
 * padding, and no MAC, so an edit that keeps the padding right decrypts without an error.
 */
function cbcSafeStorage(): SealBackend {
  const key = crypto.randomBytes(32);
  const iv = Buffer.alloc(16, 0x20);
  return {
    available: () => ({ ok: true }),
    encrypt: (plain: string) => {
      const c = crypto.createCipheriv('aes-256-cbc', key, iv);
      return Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    },
    decrypt: (sealed: Buffer) => {
      const d = crypto.createDecipheriv('aes-256-cbc', key, iv);
      return Buffer.concat([d.update(sealed), d.final()]).toString('utf8');
    },
  };
}

const SECRET = JSON.stringify({ access_token: 'lin_oauth_ACCESS-7719', refresh_token: 'lin_REFRESH-7719' });

describe('sealed store', () => {
  it('1 and 2. writes ciphertext only, 0600 in a 0700 folder', () => {
    const s = sealedStore(path.join(dir, 'private', 'linear-token.sealed'), fakeSafeStorage());
    expect(s.write(SECRET)).toEqual({ ok: true });
    const file = path.join(dir, 'private', 'linear-token.sealed');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('7719');
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
  });

  it('3. refuses to write without a store to seal with, and writes nothing', () => {
    const file = path.join(dir, 'a.sealed');
    const r = sealedStore(file, fakeSafeStorage({ available: false })).write(SECRET);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/not available/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('4. refuses basic_text, a key compiled into Electron', () => {
    const file = path.join(dir, 'b.sealed');
    const r = sealedStore(file, fakeSafeStorage({ backend: 'basic_text' })).write(SECRET);
    expect(!r.ok && r.why).toMatch(/basic_text|secret service/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('5. reads back what was written, the last write winning', () => {
    const s = sealedStore(path.join(dir, 'c.sealed'), fakeSafeStorage());
    s.write('first');
    s.write(SECRET);
    expect(s.read()).toEqual({ ok: true, value: SECRET });
    expect(sealedStore(path.join(dir, 'none.sealed'), fakeSafeStorage()).read()).toEqual({ ok: true, value: null });
  });

  it('6. never reads a file that is not sealed', () => {
    const file = path.join(dir, 'd.sealed');
    fs.writeFileSync(file, SECRET, { mode: 0o600 });
    const r = sealedStore(file, fakeSafeStorage()).read();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/not sealed/);
  });

  it('7. a damaged file is said, never thrown', () => {
    const file = path.join(dir, 'e.sealed');
    const s = sealedStore(file, fakeSafeStorage());
    s.write(SECRET);
    // One character of the sealed text changed for another base64 one, in the middle (the end may be padding, which
    // decoding drops, and would change nothing).
    const raw = fs.readFileSync(file, 'utf8');
    const at = Math.floor(raw.length / 2);
    fs.writeFileSync(file, raw.slice(0, at) + (raw[at] === 'A' ? 'B' : 'A') + raw.slice(at + 1));
    const r = s.read();
    expect(r.ok).toBe(false);
    const other = sealedStore(file, fakeSafeStorage());
    expect(other.read().ok).toBe(false);
  });

  it('10. a blind edit of a CBC seal (safeStorage on macOS and Linux) is refused as damaged or edited', () => {
    const backend = cbcSafeStorage();
    const file = path.join(dir, 'g.sealed');
    const s = sealedStore(file, backend);
    expect(s.write(SECRET)).toEqual({ ok: true });
    const raw = fs.readFileSync(file, 'utf8');
    const head = raw.slice(0, raw.indexOf(':') + 1);
    const sealed = Buffer.from(raw.slice(head.length).trim(), 'base64');
    // The edit: one byte of the third block from the end flipped, so that the next block (the second from the end,
    // before the padding's) decrypts with one character of the editor's choosing, and nothing fails.
    const plain = Buffer.from(backend.decrypt(sealed), 'utf8');
    const at = sealed.length - 32 + 3;
    const wanted = plain[at] === 0x58 ? 0x59 : 0x58; // 'X', or 'Y' where it already is one
    const edited = Buffer.from(sealed);
    edited[at - 16] ^= plain[at] ^ wanted;
    // The stand-in is CBC with no MAC: the edit decrypts, as on the owner's Mac. The garbled block reads back as UTF-8's
    // replacement characters, which shifts what comes before; what comes after is intact, so it is counted from the end.
    const opened = Buffer.from(backend.decrypt(edited), 'utf8');
    expect(opened[opened.length - (plain.length - at)]).toBe(wanted);
    expect(opened.subarray(opened.length - (plain.length - at) + 1)).toEqual(plain.subarray(at + 1));
    fs.writeFileSync(file, head + edited.toString('base64'));
    const r = s.read();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/damaged or edited/);
  });

  it('11. a byte flipped in a GCM seal (the E2E suite, Windows) is refused too', () => {
    const file = path.join(dir, 'h.sealed');
    const s = sealedStore(file, fakeSafeStorage());
    s.write(SECRET);
    const raw = fs.readFileSync(file, 'utf8');
    const head = raw.slice(0, raw.indexOf(':') + 1);
    const edited = Buffer.from(raw.slice(head.length).trim(), 'base64');
    edited[edited.length - 20] ^= 0x01;
    fs.writeFileSync(file, head + edited.toString('base64'));
    const r = s.read();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/damaged/);
  });

  it('8. removes the file', () => {
    const file = path.join(dir, 'f.sealed');
    const s = sealedStore(file, fakeSafeStorage());
    s.write(SECRET);
    s.remove();
    expect(fs.existsSync(file)).toBe(false);
    expect(s.read()).toEqual({ ok: true, value: null });
  });
});

describe('9. the backends Tars really uses', () => {
  // sealed-store.ts loads Electron with require() at call time, which vi.mock does not reach: the loader is asked for
  // a stand-in of `electron` for the length of each case, and given back after.
  const electron = { backend: 'gnome_libsecret', packaged: false };
  const standIn = {
    safeStorage: {
      isEncryptionAvailable: () => true, getSelectedStorageBackend: () => electron.backend,
      encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString(),
    },
    app: { get isPackaged() { return electron.packaged; } },
  };
  const realPlatform = process.platform;
  const realE2e = process.env.DOROTHY_E2E;
  let realLoad: unknown;
  beforeEach(() => {
    const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
    realLoad = loader._load;
    const load = loader._load;
    loader._load = function (this: unknown, request: string, ...rest: unknown[]) {
      return request === 'electron' ? standIn : load.call(this, request, ...rest);
    };
    Object.assign(electron, { backend: 'gnome_libsecret', packaged: false });
  });
  afterEach(() => {
    (Module as unknown as { _load: unknown })._load = realLoad;
    Object.defineProperty(process, 'platform', { value: realPlatform });
    if (realE2e === undefined) delete process.env.DOROTHY_E2E; else process.env.DOROTHY_E2E = realE2e;
  });

  it('safeStorage on Linux with basic_text: refused with why; with a secret service: taken', () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    electron.backend = 'basic_text';
    const refused = safeStorageBackend().available();
    expect(refused.ok).toBe(false);
    expect(refused.ok ? '' : refused.why).toMatch(/secret service/);
    electron.backend = 'gnome_libsecret';
    expect(safeStorageBackend().available()).toEqual({ ok: true });
  });

  it('the E2E test key only in a build that is not packaged', () => {
    process.env.DOROTHY_E2E = '1';
    const keyFile = path.join(dir, 'e2e-seal-key');
    sealBackend(dir).encrypt('x');
    expect(fs.existsSync(keyFile)).toBe(true);
    fs.rmSync(keyFile);
    electron.packaged = true;
    expect(sealBackend(dir).encrypt('x').toString()).toBe('x');
    expect(fs.existsSync(keyFile)).toBe(false);
  });
});
