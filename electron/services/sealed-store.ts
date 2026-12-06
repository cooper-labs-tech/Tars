/**
 * One secret kept sealed by the system's own store: Electron's safeStorage, which seals with a key the macOS keychain
 * keeps for Tars's signed app, DPAPI on Windows, libsecret on Linux. For the kanbans' tokens (Linear's, GitHub's:
 * the Audit's S1 and S4 on #718) and, later, the Claude proxy's seal key (its C1 on the CLIProxyAPI plan).
 *
 * What it holds, by platform (the Audit's F2 on the CLIProxyAPI plan, and its condition on #726):
 * - everywhere: a file read, a copy of the folder, an indexer or a backup yields ciphertext;
 * - macOS: a boundary against an agent of the same user **only once the fuses PR (#729) is in and PR 2's eight paths
 *   are measured** (the CLIProxyAPI plan, F1, G1 to G3, and #729's M1), on the async calls this store makes: the
 *   keychain item is the same, the path into it is not, so a measure of the sync calls does not carry over (the
 *   Audit's condition 4 on Electron 45). The fuses alone narrow it; they do not make it one. Until then it is not
 *   counted as a boundary;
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
 *
 * safeStorage's async calls (the Audit's section 3 on Electron 45): the sync ones are deprecated in 45 and gone in 46,
 * and on macOS they can block the main process, its terminals and the API with it, on a keychain prompt. The async
 * ones leave a gap between a read and the write after it, so every read and write of one file takes its turn in one
 * queue, whichever store object asks (`exclusive`): a caller that reads, changes and writes a record does all three
 * in one turn. What the system asks to seal again (a key rotated: `shouldReEncrypt`) is sealed again in the read's
 * turn. A store that cannot open the file for now (a locked keychain) says so, `temporary`, never "damaged", and
 * nothing is written over a file that could not be opened.
 * A turn has no time bound (the Audit's N3 on #803): on macOS a keychain prompt holds the turn that asked until the
 * owner answers it, and every later step on the same file waits behind it. The main process no longer waits; the
 * callers of that file do (for the paired phones' record, every phone request and the window's calls on it).
 *
 * Linux, unmeasured: the async calls choose among their own providers (the Secret portal, the Secret Service, and a
 * fallback "for environments without a secret service"), and Electron does not say that getSelectedStorageBackend()
 * reports that choice. The sync backend's name is still read and `basic_text` refused, and a name it cannot give
 * (`unknown`) is refused too: the refusal holds until a Linux run measures the async path (SECURITY.md).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { writeSecretFileSync } from '../utils/secret-file';

/** What seals and opens, through the system's async calls. `available` says why it cannot, in words for a person. */
export interface SealBackend {
  available(): Promise<{ ok: true } | { ok: false; why: string }>;
  encrypt(plain: string): Promise<Buffer>;
  /** The value, and whether the system asks for it to be sealed again (a key rotated: safeStorage's `shouldReEncrypt`). */
  decrypt(sealed: Buffer): Promise<{ plain: string; reseal: boolean }>;
}

/** `temporary`: the store could not open the file now (locked, or not available): the file is not damaged, nor replaced. */
export type SealedRead = { ok: true; value: string | null } | { ok: false; why: string; temporary?: true };
export type SealedWrite = { ok: true } | { ok: false; why: string };

/** One sealed file's steps, for whoever holds its turn. */
export interface SealedFileSteps {
  read(): Promise<SealedRead>;
  write(value: string): Promise<SealedWrite>;
  remove(): Promise<void>;
}

/** A sealed file's first line: what it is, so a plain file is never taken for one. 2: the value sealed with its digest. */
const MARK = 'TARS-SEALED-STORE-2:';

/** The value's SHA-256, in hex: sealed before the value, checked when it is opened. */
const digestOf = (value: string): string => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const DIGEST_LENGTH = 64;

/** Each file's queue, by its full path: two stores on one file share it. A step that fails ends its own turn only. */
const turns = new Map<string, Promise<void>>();

function inTurn<T>(key: string, step: () => Promise<T>): Promise<T> {
  const run = (turns.get(key) ?? Promise.resolve()).then(step);
  const settled = run.then(() => undefined, () => undefined);
  turns.set(key, settled);
  void settled.then(() => { if (turns.get(key) === settled) turns.delete(key); });
  return run;
}

/** safeStorage's async decrypt says a locked keychain this way (its 45 doc); unmeasured, so the store is asked too. */
const saysTemporary = (err: unknown): boolean =>
  !!err && typeof err === 'object' && (err as { isTemporarilyUnavailable?: unknown }).isTemporarilyUnavailable === true;

export function sealedStore(file: string, backend: SealBackend) {
  const name = path.basename(file);
  const key = path.resolve(file);

  async function write(value: string): Promise<SealedWrite> {
    const can = await backend.available();
    if (!can.ok) return can;
    let sealed: Buffer;
    try {
      sealed = await backend.encrypt(digestOf(value) + value);
    } catch (err) {
      return { ok: false, why: `the system store could not seal it: ${err instanceof Error ? err.message : String(err)}` };
    }
    try {
      writeSecretFileSync(file, MARK + sealed.toString('base64'));
    } catch (err) {
      return { ok: false, why: `${name} could not be written: ${err instanceof Error ? err.message : String(err)}` };
    }
    return { ok: true };
  }

  async function read(): Promise<SealedRead> {
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, value: null };
      return { ok: false, why: `${name} cannot be read: ${(err as Error).message}` };
    }
    if (!raw.startsWith(MARK)) return { ok: false, why: `${name} is not sealed, so it is not read: Tars never writes one in clear.` };
    const can = await backend.available();
    if (!can.ok) return { ok: false, why: `${name} cannot be opened right now: ${can.why}`, temporary: true };
    let opened: { plain: string; reseal: boolean };
    try {
      opened = await backend.decrypt(Buffer.from(raw.slice(MARK.length).trim(), 'base64'));
    } catch (err) {
      if (saysTemporary(err) || !(await backend.available()).ok) {
        return { ok: false, why: `${name} cannot be opened right now: the system's secret store is locked or not available. Unlock it, then try again.`, temporary: true };
      }
      return { ok: false, why: `${name} cannot be opened: it is damaged, or was sealed by another account or machine. Connect again.` };
    }
    const value = opened.plain.slice(DIGEST_LENGTH);
    if (opened.plain.length < DIGEST_LENGTH || opened.plain.slice(0, DIGEST_LENGTH) !== digestOf(value)) {
      return { ok: false, why: `${name} was damaged or edited since Tars sealed it, so it is not read. Connect again.` };
    }
    // Sealed again in this turn, so no later write is overwritten by it. A seal that fails leaves the old one, which opens.
    if (opened.reseal) {
      const again = await write(value);
      if (!again.ok) console.warn(`[sealed-store] ${name} was read, but not sealed again: ${again.why}`);
    }
    return { ok: true, value };
  }

  async function remove(): Promise<void> {
    fs.rmSync(file, { force: true });
  }

  const steps: SealedFileSteps = { read, write, remove };
  return {
    /** Runs `fn` alone on this file: no other step on it starts, from this store or another, until `fn` ends. */
    exclusive: <T>(fn: (file: SealedFileSteps) => Promise<T>): Promise<T> => inTurn(key, () => fn(steps)),
    read: (): Promise<SealedRead> => inTurn(key, read),
    write: (value: string): Promise<SealedWrite> => inTurn(key, () => write(value)),
    remove: (): Promise<void> => inTurn(key, remove),
  };
}

export type SealedStore = ReturnType<typeof sealedStore>;

/**
 * Electron's safeStorage through its async calls, refusing `basic_text` on Linux and a backend it cannot name. Loaded
 * at call time, so unit tests need no Electron.
 */
export function safeStorageBackend(): SealBackend {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { safeStorage } = require('electron') as typeof import('electron');
  return {
    async available() {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return { ok: false, why: 'the system\'s secret store is not available to Tars, so nothing is sealed or opened.' };
      if (process.platform === 'linux') {
        const named = safeStorage.getSelectedStorageBackend();
        if (named === 'basic_text') {
          return { ok: false, why: 'this Linux has no secret service (GNOME Keyring or KWallet), so a seal would protect nothing. Install one, then try again.' };
        }
        // No retry is promised: whether `unknown` ever turns into a name on the async path is unmeasured (the Audit's N2 on #803).
        if (named === 'unknown') return { ok: false, why: 'Tars cannot tell which secret store this Linux uses, so nothing is sealed or opened.' };
      }
      return { ok: true };
    },
    encrypt: plain => safeStorage.encryptStringAsync(plain),
    async decrypt(sealed) {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(sealed);
      return { plain: result, reseal: shouldReEncrypt };
    },
  };
}

/**
 * The E2E suite's backend: AES-256-GCM under a test key kept in the sandbox's private folder, behind the same async
 * calls as safeStorage's. Used only under DOROTHY_E2E in a build that is not packaged (sealBackend below), never in
 * an owner's Tars.
 */
export function e2eSealBackend(keyFile: string): SealBackend {
  const key = (): Buffer => {
    if (!fs.existsSync(keyFile)) writeSecretFileSync(keyFile, crypto.randomBytes(32).toString('base64'));
    return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
  };
  return {
    available: async () => ({ ok: true }),
    async encrypt(plain) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    async decrypt(sealed) {
      const d = crypto.createDecipheriv('aes-256-gcm', key(), sealed.subarray(0, 12));
      d.setAuthTag(sealed.subarray(12, 28));
      return { plain: Buffer.concat([d.update(sealed.subarray(28)), d.final()]).toString('utf8'), reseal: false };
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
