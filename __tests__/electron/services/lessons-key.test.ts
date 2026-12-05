import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const fake = vi.hoisted(() => ({
  available: true,
  rotate: false,
  sealed: 0,
  syncCalls: 0,
}));
vi.mock('electron', () => ({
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
 * The key that signs the lessons (reports/self-learning/PLAN.md §9, S3; the Audit's N6, N8).
 *
 * Every way it can fail, written before the code:
 * K1. With no encryption available, a key is made anyway, or written in clear: lessons would be signed with a key any
 *     process reads next to them.
 * K2. The key is written in clear beside the store, or a new one is made at each start (every lesson then untrusted).
 * K3. A sealed key that does not unseal (another app's, a keychain refused) is replaced: the lessons signed with it are
 *     lost for good, when the refusal may pass. Nothing is given this run; the file is kept.
 * K4. A key the store asks to seal again (rotated) is not resealed, or comes back different.
 * K5. (N8) The synchronous safeStorage calls are used: deprecated in Electron 45, removed in 46.
 * K6. The file is readable by others.
 */

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-lessons-key-'));
  file = path.join(dir, 'lessons-key.sealed');
  Object.assign(fake, { available: true, rotate: false, sealed: 0, syncCalls: 0 });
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

  it('K5 (N8): never the synchronous calls', async () => {
    await loadLessonsKey(file);
    await loadLessonsKey(file);
    expect(fake.syncCalls).toBe(0);
  });
});
