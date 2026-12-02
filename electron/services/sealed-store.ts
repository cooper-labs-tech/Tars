/**
 * One secret kept sealed by the system's own store: Electron's safeStorage, which seals with a key the macOS keychain
 * keeps for Tars's signed app, DPAPI on Windows, libsecret on Linux. For the kanbans' tokens (Linear's, GitHub's:
 * the Audit's S1 and S4 on #718) and, later, the Claude proxy's seal key (its C1 on the CLIProxyAPI plan).
 *
 * What it holds, by platform (the Audit's F2 on the CLIProxyAPI plan, and its condition on #726):
 * - everywhere: a file read, a copy of the folder, an indexer or a backup yields ciphertext;
 * - macOS: a boundary against an agent of the same user **only once the fuses PR (#729) is in and PR 2's eight paths
 *   are measured** (the CLIProxyAPI plan, F1, G1 to G3, and #729's M1). The fuses alone narrow it; they do not make it
 *   one. Until then it is not counted as a boundary;
 * - Windows (DPAPI) and Linux (libsecret, an unlocked keyring): **no boundary** against an agent of the same user that
 *   sets out to read it. Any process of the user opens the seal with no prompt. Better than a plain file, no more.
 * `~/.tars-private` is a convention, not an OS boundary (SECURITY.md).
 *
 * Refused, never weakened: with no store to seal with, or on Linux with no secret service (safeStorage's `basic_text`
 * seals under a key compiled into Electron, which protects nothing), the write is refused with why, and nothing is
 * written. A file that is not sealed is never read as the secret.
 *
 * A sealed file edited is refused (the Audit's S-I on #726). safeStorage is AES-CBC with no MAC on macOS and Linux
 * (Chromium's OSCrypt), so an edit made without the key can decrypt, without an error, into a changed value. What is
 * sealed is therefore the value's SHA-256 (64 hex characters) followed by the value, and read() refuses a value whose
 * digest does not match, as damaged or edited. A plain digest is enough: whoever cannot open the seal cannot see the
 * value, so cannot compute the digest of a value they chose. What it does not give is freshness: an older sealed copy
 * put back still opens. A caller that needs freshness keeps a generation of its own, as the mobile pairing's
 * registry does.
 *
 * In the E2E suite (DOROTHY_E2E, never a packaged build) the backend is a test key in the sandbox's private folder,
 * so a test run never creates an item in the owner's keychain (`e2eSealBackend`).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { writeSecretFileSync } from '../utils/secret-file';

/** What seals and opens. `available` says why it cannot, in words for a person. */
export interface SealBackend {
  available(): { ok: true } | { ok: false; why: string };
  encrypt(plain: string): Buffer;
  decrypt(sealed: Buffer): string;
}

export type SealedRead = { ok: true; value: string | null } | { ok: false; why: string };

/** A sealed file's first line: what it is, so a plain file is never taken for one. 2: the value sealed with its digest. */
const MARK = 'TARS-SEALED-STORE-2:';

/** The value's SHA-256, in hex: sealed before the value, checked when it is opened. */
const digestOf = (value: string): string => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const DIGEST_LENGTH = 64;

export function sealedStore(file: string, backend: SealBackend) {
  return {
    write(value: string): { ok: true } | { ok: false; why: string } {
      const can = backend.available();
      if (!can.ok) return can;
      let sealed: Buffer;
      try {
        sealed = backend.encrypt(digestOf(value) + value);
      } catch (err) {
        return { ok: false, why: `the system store could not seal it: ${err instanceof Error ? err.message : String(err)}` };
      }
      writeSecretFileSync(file, MARK + sealed.toString('base64'));
      return { ok: true };
    },
    read(): SealedRead {
      let raw: string;
      try {
        raw = fs.readFileSync(file, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, value: null };
        return { ok: false, why: `${path.basename(file)} cannot be read: ${(err as Error).message}` };
      }
      if (!raw.startsWith(MARK)) return { ok: false, why: `${path.basename(file)} is not sealed, so it is not read: Tars never writes one in clear.` };
      const can = backend.available();
      if (!can.ok) return can;
      let opened: string;
      try {
        opened = backend.decrypt(Buffer.from(raw.slice(MARK.length).trim(), 'base64'));
      } catch {
        return { ok: false, why: `${path.basename(file)} cannot be opened: it is damaged, or was sealed by another account or machine. Connect again.` };
      }
      const value = opened.slice(DIGEST_LENGTH);
      if (opened.length < DIGEST_LENGTH || opened.slice(0, DIGEST_LENGTH) !== digestOf(value)) {
        return { ok: false, why: `${path.basename(file)} was damaged or edited since Tars sealed it, so it is not read. Connect again.` };
      }
      return { ok: true, value };
    },
    remove(): void {
      fs.rmSync(file, { force: true });
    },
  };
}

/** Electron's safeStorage, refusing `basic_text` on Linux. Loaded at call time, so unit tests need no Electron. */
export function safeStorageBackend(): SealBackend {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { safeStorage } = require('electron') as typeof import('electron');
  return {
    available() {
      if (!safeStorage.isEncryptionAvailable()) return { ok: false, why: 'the system\'s secret store is not available to Tars, so the token is not kept.' };
      if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
        return { ok: false, why: 'this Linux has no secret service (GNOME Keyring or KWallet), so the token would be sealed by nothing. Install one, then connect again.' };
      }
      return { ok: true };
    },
    encrypt: plain => safeStorage.encryptString(plain),
    decrypt: sealed => safeStorage.decryptString(sealed),
  };
}

/**
 * The E2E suite's backend: AES-256-GCM under a test key kept in the sandbox's private folder. Used only under
 * DOROTHY_E2E in a build that is not packaged (sealBackend below), never in an owner's Tars.
 */
export function e2eSealBackend(keyFile: string): SealBackend {
  const key = (): Buffer => {
    if (!fs.existsSync(keyFile)) writeSecretFileSync(keyFile, crypto.randomBytes(32).toString('base64'));
    return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
  };
  return {
    available: () => ({ ok: true }),
    encrypt(plain) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    decrypt(sealed) {
      const d = crypto.createDecipheriv('aes-256-gcm', key(), sealed.subarray(0, 12));
      d.setAuthTag(sealed.subarray(12, 28));
      return Buffer.concat([d.update(sealed.subarray(28)), d.final()]).toString('utf8');
    },
  };
}

/** The backend Tars uses: safeStorage, or the E2E test key under DOROTHY_E2E in a build that is not packaged. */
export function sealBackend(privateDir: string): SealBackend {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { app } = require('electron') as typeof import('electron');
  if (process.env.DOROTHY_E2E === '1' && !app.isPackaged) return e2eSealBackend(path.join(privateDir, 'e2e-seal-key'));
  return safeStorageBackend();
}
