import * as fs from 'fs';
import * as crypto from 'crypto';
import { safeStorage } from 'electron';
import { privatePath } from '../constants';
import { writeSecretFileSync } from '../utils/secret-file';

/**
 * The key that signs the lessons (services/lessons.ts; reports/self-learning/PLAN.md §9, S3).
 *
 * 32 random bytes, sealed by the system's store through Electron's safeStorage and kept sealed beside the lessons,
 * in ~/.tars-private/lessons-key.sealed. Only the asynchronous calls are used (the Audit's N8: the synchronous ones are
 * deprecated in Electron 45 and gone in 46).
 *
 * What it is worth depends on the system (N6). On macOS the sealing key is a keychain item bound to Tars's signature:
 * another process of the account cannot unseal it without a prompt, so an entry it writes into the store does not
 * verify. On Windows (DPAPI) any process of the account unseals it, and on Linux without a secret service safeStorage
 * keeps a fixed key: there the hash catches a careless or partial edit, not a deliberate one.
 *
 * Fails closed: no encryption available, no key; a sealed key that does not unseal is left as it is (the refusal may
 * pass, and a new key would leave every lesson unverifiable for good), and no lesson is given or recorded this run.
 */
export const LESSONS_KEY_FILE = () => privatePath('lessons-key.sealed');

export async function loadLessonsKey(file = LESSONS_KEY_FILE()): Promise<Buffer | undefined> {
  let sealed: string | undefined;
  try { sealed = fs.readFileSync(file, 'utf8').trim(); } catch { sealed = undefined; }
  if (sealed) {
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64'));
      const key = Buffer.from(result, 'hex');
      if (key.length !== 32) throw new Error(`the unsealed key is ${key.length} bytes, not 32`);
      if (shouldReEncrypt) await seal(file, key);
      return key;
    } catch (err) {
      console.warn(`[lessons] the lessons key in ${file} does not unseal, kept as it is: no lesson is given or recorded this run (${(err as Error).message})`);
      return undefined;
    }
  }
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    console.warn('[lessons] no system store to seal a key with: no lesson is given or recorded');
    return undefined;
  }
  const key = crypto.randomBytes(32);
  await seal(file, key);
  return key;
}

async function seal(file: string, key: Buffer): Promise<void> {
  const sealed = await safeStorage.encryptStringAsync(key.toString('hex'));
  writeSecretFileSync(file, `${sealed.toString('base64')}\n`);
}
