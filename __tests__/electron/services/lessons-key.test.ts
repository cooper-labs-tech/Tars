import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const fake = vi.hoisted(() => ({
  available: true,
  rotate: false,
  sealed: 0,
  syncCalls: 0,
  packaged: false,
}));
vi.mock('../../../electron/core/agent-manager', () => ({ agents: new Map() }));
vi.mock('electron', () => ({
  app: { get isPackaged() { return fake.packaged; }, getPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => fake.available,
    encryptStringAsync: async (s: string) => { fake.sealed++; return Buffer.from(`sealed:${Buffer.from(s).toString('base64')}`); },
    decryptStringAsync: async (b: Buffer) => {
      const t = b.toString();
      if (!t.startsWith('sealed:')) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
      return { result: Buffer.from(t.slice(7), 'base64').toString(), shouldReEncrypt: fake.rotate };
    },
    isEncryptionAvailable: () => { fake.syncCalls++; return true; },
    encryptString: () => { fake.syncCalls++; return Buffer.alloc(0); },
    decryptString: () => { fake.syncCalls++; return ''; },
  },
}));

import { loadLessonsKey } from '../../../electron/services/lessons-key';

/**
 * The key that signs the lessons (SECURITY.md §11).
 *
 * Every way it can fail, written before the code (K7 to K9 after a review found the guard on the test key untested:
 * each is shown red on a mutant that drops its half of the guard):
 * K1. With no encryption available, a key is made anyway, or written in clear: lessons would be signed with a key any
 *     process reads next to them.
 * K2. The key is written in clear beside the store, or a new one is made at each start (every lesson then untrusted).
 * K3. A sealed key that does not unseal (another app's, a keychain refused) is replaced: the lessons signed with it are
 *     lost for good, when the refusal may pass. Nothing is given this run; the file is kept.
 * K4. A key the store asks to seal again (rotated) is not resealed, or comes back different.
 * K5. The synchronous safeStorage calls are used: deprecated in Electron 45, removed in 46.
 * K6. The file is readable by others.
 * K7. A packaged Tars takes its key from DOROTHY_E2E_LESSONS_KEY: a packaged test build runs with DOROTHY_E2E=1, so
 *     whoever starts it could hand it the signing key and step around the keychain, the tripwire's one real strength.
 * K8. An unpackaged Tars outside a test run (no DOROTHY_E2E=1) takes it.
 * K9. A test build takes a key that is not 64 hex digits, or does not take a good one and reaches the keychain anyway.
 */

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-lessons-key-'));
  file = path.join(dir, 'lessons-key.sealed');
  Object.assign(fake, { available: true, rotate: false, sealed: 0, syncCalls: 0, packaged: false });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('the lessons key', () => {
  it('K1: no encryption, no key, no file', async () => {
    fake.available = false;
    expect(await loadLessonsKey(file)).toBeUndefined();
    expect(fs.existsSync(file)).toBe(false);
  });

  it('K2, K6: made once, sealed, 0600; the same key at the next start', async () => {
    const first = await loadLessonsKey(file);
    expect(first?.length).toBe(32);
    const onDisk = fs.readFileSync(file, 'utf8');
    expect(onDisk).not.toContain(first!.toString('hex'));
    expect(onDisk).not.toContain(first!.toString('base64'));
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const second = await loadLessonsKey(file);
    expect(second?.equals(first!)).toBe(true);
    expect(fake.sealed).toBe(1);
  });

  it('K3: a key that does not unseal gives no key, and the file is kept as it was', async () => {
    fs.writeFileSync(file, Buffer.from('not sealed by this app').toString('base64'));
    const before = fs.readFileSync(file, 'utf8');
    expect(await loadLessonsKey(file)).toBeUndefined();
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('K4: rotated, it is sealed again and stays the same key', async () => {
    const first = await loadLessonsKey(file);
    fake.rotate = true;
    const again = await loadLessonsKey(file);
    expect(again?.equals(first!)).toBe(true);
    expect(fake.sealed).toBe(2);
  });

  it('K5: never the synchronous calls', async () => {
    await loadLessonsKey(file);
    await loadLessonsKey(file);
    expect(fake.syncCalls).toBe(0);
  });
});

describe("a test build's key, DOROTHY_E2E_LESSONS_KEY", () => {
  const GOOD = '5a'.repeat(32);
  /** A fresh lessons-runtime, its key not yet taken: whether it took one, and whether it went to the keychain. */
  const taken = async (env: NodeJS.ProcessEnv, packaged: boolean) => {
    fake.packaged = packaged;
    vi.resetModules();
    const rt = await import('../../../electron/services/lessons-runtime');
    const { LESSONS_KEY_FILE } = await import('../../../electron/services/lessons-key');
    await rt.ensureLessonsKey(false, env);
    return { keyed: rt.lessonsStore().keyed(), sealed: fake.sealed, file: fs.existsSync(LESSONS_KEY_FILE()) };
  };

  it('K7: a packaged Tars never takes it, DOROTHY_E2E=1 or not', async () => {
    expect(await taken({ DOROTHY_E2E: '1', DOROTHY_E2E_LESSONS_KEY: GOOD }, true)).toEqual({ keyed: false, sealed: 0, file: false });
  });

  it('K8: nor an unpackaged one outside a test run', async () => {
    expect(await taken({ DOROTHY_E2E_LESSONS_KEY: GOOD }, false)).toEqual({ keyed: false, sealed: 0, file: false });
    expect(await taken({ DOROTHY_E2E: 'true', DOROTHY_E2E_LESSONS_KEY: GOOD }, false)).toEqual({ keyed: false, sealed: 0, file: false });
  });

  it('K9: a test build takes 64 hex digits, and nothing else, without the keychain', async () => {
    expect(await taken({ DOROTHY_E2E: '1', DOROTHY_E2E_LESSONS_KEY: GOOD }, false)).toEqual({ keyed: true, sealed: 0, file: false });
    expect(await taken({ DOROTHY_E2E: '1', DOROTHY_E2E_LESSONS_KEY: GOOD.slice(1) }, false)).toEqual({ keyed: false, sealed: 0, file: false });
    expect(await taken({ DOROTHY_E2E: '1', DOROTHY_E2E_LESSONS_KEY: `${GOOD.slice(2)}zz` }, false)).toEqual({ keyed: false, sealed: 0, file: false });
  });
});
