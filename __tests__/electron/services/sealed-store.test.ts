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
 *
 * The move to safeStorage's async calls (the Audit's section 3 on Electron 45, condition 1, 3 and 4; written before
 * the code, on 2026-12-06). The sync calls are deprecated in 45 and removed in 46, and on macOS they can block the
 * main process on a keychain prompt; the async ones leave a gap between a read and the write that follows it:
 * 12. Two steps on one file overlap: a read the system asked to seal again (a key rotated) writes its older value
 *     after a write that came later, and the newer value is lost; or two stores on the same file keep two queues.
 * 13. A value the system asks to seal again (safeStorage's `shouldReEncrypt`) is not sealed again, or reads back
 *     changed once it is.
 * 14. A store that cannot open the file for now (a locked keychain: the error says it is temporarily unavailable, or
 *     the store says right after that it is not available) is read as "damaged ... Connect again", which sends the
 *     owner to pair again for nothing; or the file is changed.
 * 15. A step that fails keeps every later one waiting: the file can no longer be read or written in this run.
 * 16. safeStorageBackend still calls the sync methods, or drops `shouldReEncrypt`; on Linux, a backend it cannot name
 *     (`unknown`: the sync store's name, asked before the app is ready, and on the async path unmeasured) is taken as
 *     a seal rather than refused, or its refusal promises a retry nobody measured (the Audit's N2 on #803). The E2E
 *     suite's key is not behind the same async calls.
 */

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-')); });

/** A stand-in for safeStorage's async calls: a real cipher under a key the test holds, so a seal is a seal. */
function fakeSafeStorage(opts: { available?: boolean; backend?: string } = {}): SealBackend {
  const key = crypto.randomBytes(32);
  return {
    available: async () => opts.available === false
      ? { ok: false, why: 'safeStorage is not available' }
      : opts.backend === 'basic_text'
        ? { ok: false, why: 'no secret service: basic_text' }
        : { ok: true },
    encrypt: async (plain: string) => {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    decrypt: async (sealed: Buffer) => {
      const d = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
      d.setAuthTag(sealed.subarray(12, 28));
      return { plain: Buffer.concat([d.update(sealed.subarray(28)), d.final()]).toString('utf8'), reseal: false };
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
    available: async () => ({ ok: true }),
    encrypt: async (plain: string) => {
      const c = crypto.createCipheriv('aes-256-cbc', key, iv);
      return Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    },
    decrypt: async (sealed: Buffer) => {
      const d = crypto.createDecipheriv('aes-256-cbc', key, iv);
      return { plain: Buffer.concat([d.update(sealed), d.final()]).toString('utf8'), reseal: false };
    },
  };
}

const SECRET = JSON.stringify({ access_token: 'lin_oauth_ACCESS-7719', refresh_token: 'lin_REFRESH-7719' });
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('sealed store', () => {
  it('1 and 2. writes ciphertext only, 0600 in a 0700 folder', async () => {
    const s = sealedStore(path.join(dir, 'private', 'linear-token.sealed'), fakeSafeStorage());
    expect(await s.write(SECRET)).toEqual({ ok: true });
    const file = path.join(dir, 'private', 'linear-token.sealed');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('7719');
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
  });

  it('3. refuses to write without a store to seal with, and writes nothing', async () => {
    const file = path.join(dir, 'a.sealed');
    const r = await sealedStore(file, fakeSafeStorage({ available: false })).write(SECRET);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/not available/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('4. refuses basic_text, a key compiled into Electron', async () => {
    const file = path.join(dir, 'b.sealed');
    const r = await sealedStore(file, fakeSafeStorage({ backend: 'basic_text' })).write(SECRET);
    expect(!r.ok && r.why).toMatch(/basic_text|secret service/);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('5. reads back what was written, the last write winning', async () => {
    const s = sealedStore(path.join(dir, 'c.sealed'), fakeSafeStorage());
    await s.write('first');
    await s.write(SECRET);
    expect(await s.read()).toEqual({ ok: true, value: SECRET });
    expect(await sealedStore(path.join(dir, 'none.sealed'), fakeSafeStorage()).read()).toEqual({ ok: true, value: null });
  });

  it('6. never reads a file that is not sealed', async () => {
    const file = path.join(dir, 'd.sealed');
    fs.writeFileSync(file, SECRET, { mode: 0o600 });
    const r = await sealedStore(file, fakeSafeStorage()).read();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/not sealed/);
  });

  it('7. a damaged file is said, never thrown', async () => {
    const file = path.join(dir, 'e.sealed');
    const s = sealedStore(file, fakeSafeStorage());
    await s.write(SECRET);
    // One character of the sealed text changed for another base64 one, in the middle (the end may be padding, which
    // decoding drops, and would change nothing).
    const raw = fs.readFileSync(file, 'utf8');
    const at = Math.floor(raw.length / 2);
    fs.writeFileSync(file, raw.slice(0, at) + (raw[at] === 'A' ? 'B' : 'A') + raw.slice(at + 1));
    const r = await s.read();
    expect(r.ok).toBe(false);
    const other = sealedStore(file, fakeSafeStorage());
    expect((await other.read()).ok).toBe(false);
  });

  it('10. a blind edit of a CBC seal (safeStorage on macOS and Linux) is refused as damaged or edited', async () => {
    const backend = cbcSafeStorage();
    const file = path.join(dir, 'g.sealed');
    const s = sealedStore(file, backend);
    expect(await s.write(SECRET)).toEqual({ ok: true });
    const raw = fs.readFileSync(file, 'utf8');
    const head = raw.slice(0, raw.indexOf(':') + 1);
    const sealed = Buffer.from(raw.slice(head.length).trim(), 'base64');
    // The edit: one byte of the third block from the end flipped, so that the next block (the second from the end,
    // before the padding's) decrypts with one character of the editor's choosing, and nothing fails.
    const plain = Buffer.from((await backend.decrypt(sealed)).plain, 'utf8');
    const at = sealed.length - 32 + 3;
    const wanted = plain[at] === 0x58 ? 0x59 : 0x58; // 'X', or 'Y' where it already is one
    const edited = Buffer.from(sealed);
    edited[at - 16] ^= plain[at] ^ wanted;
    // The stand-in is CBC with no MAC: the edit decrypts, as on the owner's Mac. The garbled block reads back as UTF-8's
    // replacement characters, which shifts what comes before; what comes after is intact, so it is counted from the end.
    const opened = Buffer.from((await backend.decrypt(edited)).plain, 'utf8');
    expect(opened[opened.length - (plain.length - at)]).toBe(wanted);
    expect(opened.subarray(opened.length - (plain.length - at) + 1)).toEqual(plain.subarray(at + 1));
    fs.writeFileSync(file, head + edited.toString('base64'));
    const r = await s.read();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/damaged or edited/);
  });

  it('11. a byte flipped in a GCM seal (the E2E suite, Windows) is refused too', async () => {
    const file = path.join(dir, 'h.sealed');
    const s = sealedStore(file, fakeSafeStorage());
    await s.write(SECRET);
    const raw = fs.readFileSync(file, 'utf8');
    const head = raw.slice(0, raw.indexOf(':') + 1);
    const edited = Buffer.from(raw.slice(head.length).trim(), 'base64');
    edited[edited.length - 20] ^= 0x01;
    fs.writeFileSync(file, head + edited.toString('base64'));
    const r = await s.read();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/damaged/);
  });

  it('8. removes the file', async () => {
    const file = path.join(dir, 'f.sealed');
    const s = sealedStore(file, fakeSafeStorage());
    await s.write(SECRET);
    await s.remove();
    expect(fs.existsSync(file)).toBe(false);
    expect(await s.read()).toEqual({ ok: true, value: null });
  });

  it('12. a read that seals again and a later write, through two stores on one file: the later write stays', async () => {
    const file = path.join(dir, 'i.sealed');
    const base = fakeSafeStorage();
    let rotated = false;
    let reached!: () => void;
    let release!: () => void;
    const atDecrypt = new Promise<void>((r) => { reached = r; });
    const backend: SealBackend = {
      ...base,
      // The first decrypt after the rotation waits for the test, then asks for the value to be sealed again.
      decrypt: async (sealed) => {
        const opened = await base.decrypt(sealed);
        if (!rotated) return opened;
        rotated = false;
        reached();
        await new Promise<void>((r) => { release = r; });
        return { ...opened, reseal: true };
      },
    };
    const reader = sealedStore(file, backend);
    const writer = sealedStore(file, backend);
    expect(await reader.write('older')).toEqual({ ok: true });
    rotated = true;
    const reading = reader.read();
    const writing = writer.write('newer');
    await atDecrypt;
    // Every chance for the write to land first, had it not waited for the read to end.
    await pause(30);
    release();
    expect(await reading).toEqual({ ok: true, value: 'older' });
    expect(await writing).toEqual({ ok: true });
    expect(await reader.read()).toEqual({ ok: true, value: 'newer' });
  });

  it('13. a value the system asks to seal again is sealed again, and reads back the same', async () => {
    const file = path.join(dir, 'j.sealed');
    const base = fakeSafeStorage();
    let seals = 0;
    let rotateOnce = false;
    const backend: SealBackend = {
      ...base,
      encrypt: async (plain) => { seals += 1; return base.encrypt(plain); },
      decrypt: async (sealed) => {
        const opened = await base.decrypt(sealed);
        const reseal = rotateOnce;
        rotateOnce = false;
        return { ...opened, reseal };
      },
    };
    const s = sealedStore(file, backend);
    await s.write(SECRET);
    const before = fs.readFileSync(file, 'utf8');
    rotateOnce = true;
    expect(await s.read()).toEqual({ ok: true, value: SECRET });
    expect(seals).toBe(2);
    expect(fs.readFileSync(file, 'utf8')).not.toBe(before);
    expect(await s.read()).toEqual({ ok: true, value: SECRET });
    expect(seals).toBe(2);
  });

  it('14. a store locked for now is said so, never "damaged", and the file is left as it was', async () => {
    const file = path.join(dir, 'k.sealed');
    const base = fakeSafeStorage();
    await sealedStore(file, base).write(SECRET);
    const before = fs.readFileSync(file);
    // As Electron's async decrypt says it (its 45 doc: `isTemporarilyUnavailable`).
    const locked: SealBackend = {
      ...base,
      decrypt: async () => { throw Object.assign(new Error('The keychain is locked'), { isTemporarilyUnavailable: true }); },
    };
    const r = await sealedStore(file, locked).read();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).not.toMatch(/damaged|Connect again/);
    expect(!r.ok && r.why).toMatch(/right now/);
    expect(!r.ok && 'temporary' in r && r.temporary).toBe(true);
    // An error that says nothing, from a store that says right after that it is not available.
    let up = true;
    const gone: SealBackend = {
      ...base,
      available: async () => (up ? { ok: true } : { ok: false, why: 'the system\'s secret store is not available' }),
      decrypt: async () => { up = false; throw new Error('decrypt failed'); },
    };
    const r2 = await sealedStore(file, gone).read();
    expect(!r2.ok && r2.why).not.toMatch(/damaged|Connect again/);
    expect(!r2.ok && 'temporary' in r2 && r2.temporary).toBe(true);
    expect(fs.readFileSync(file)).toEqual(before);
    expect(await sealedStore(file, base).read()).toEqual({ ok: true, value: SECRET });
  });

  it('15. a step that fails keeps no later one waiting', async () => {
    const file = path.join(dir, 'l.sealed');
    const s = sealedStore(file, fakeSafeStorage());
    await expect(s.exclusive(async () => { throw new Error('a step failed'); })).rejects.toThrow('a step failed');
    const broken: SealBackend = { ...fakeSafeStorage(), encrypt: async () => { throw new Error('no seal'); } };
    expect(await sealedStore(file, broken).write(SECRET)).toMatchObject({ ok: false, why: expect.stringMatching(/could not seal/) });
    expect(await s.write('after')).toEqual({ ok: true });
    expect(await s.read()).toEqual({ ok: true, value: 'after' });
  });
});

describe('9 and 16. the backends Tars really uses', () => {
  // sealed-store.ts loads Electron with require() at call time, which vi.mock does not reach: the loader is asked for
  // a stand-in of `electron` for the length of each case, and given back after. The stand-in has safeStorage's async
  // calls only, and getSelectedStorageBackend (which 45 keeps): a sync seal or open would throw.
  const electron = { backend: 'gnome_libsecret', packaged: false, available: true, rotated: false };
  const standIn = {
    safeStorage: {
      isAsyncEncryptionAvailable: async () => electron.available,
      getSelectedStorageBackend: () => electron.backend,
      encryptStringAsync: async (s: string) => Buffer.from(s),
      decryptStringAsync: async (b: Buffer) => ({ shouldReEncrypt: electron.rotated, result: b.toString() }),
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
    Object.assign(electron, { backend: 'gnome_libsecret', packaged: false, available: true, rotated: false });
  });
  afterEach(() => {
    (Module as unknown as { _load: unknown })._load = realLoad;
    Object.defineProperty(process, 'platform', { value: realPlatform });
    if (realE2e === undefined) delete process.env.DOROTHY_E2E; else process.env.DOROTHY_E2E = realE2e;
  });

  it('safeStorage on Linux with basic_text or a backend it cannot name: refused with why; with a secret service: taken', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    electron.backend = 'basic_text';
    const refused = await safeStorageBackend().available();
    expect(refused.ok).toBe(false);
    expect(refused.ok ? '' : refused.why).toMatch(/secret service/);
    electron.backend = 'unknown';
    const unnamed = await safeStorageBackend().available();
    expect(unnamed.ok).toBe(false);
    // Said why, and no retry promised: whether `unknown` ever turns into a name on the async path is unmeasured.
    expect(unnamed.ok ? '' : unnamed.why).toMatch(/cannot tell which secret store/);
    expect(unnamed.ok ? '' : unnamed.why).not.toMatch(/again|in a moment/i);
    electron.backend = 'gnome_libsecret';
    expect(await safeStorageBackend().available()).toEqual({ ok: true });
  });

  it('safeStorage through its async calls: not available is refused, and a rotated key asks for a new seal', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    electron.available = false;
    expect((await safeStorageBackend().available()).ok).toBe(false);
    electron.available = true;
    expect(await safeStorageBackend().available()).toEqual({ ok: true });
    const sealed = await safeStorageBackend().encrypt('x');
    expect(await safeStorageBackend().decrypt(sealed)).toEqual({ plain: 'x', reseal: false });
    electron.rotated = true;
    expect(await safeStorageBackend().decrypt(sealed)).toEqual({ plain: 'x', reseal: true });
  });

  it('the E2E test key only in a build that is not packaged, behind the same async calls', async () => {
    process.env.DOROTHY_E2E = '1';
    const keyFile = path.join(dir, 'e2e-seal-key');
    const test = sealBackend(dir);
    const sealed = await test.encrypt('x');
    expect(fs.existsSync(keyFile)).toBe(true);
    expect(await test.decrypt(sealed)).toEqual({ plain: 'x', reseal: false });
    expect(await test.available()).toEqual({ ok: true });
    fs.rmSync(keyFile);
    electron.packaged = true;
    expect((await sealBackend(dir).encrypt('x')).toString()).toBe('x');
    expect(fs.existsSync(keyFile)).toBe(false);
  });
});
