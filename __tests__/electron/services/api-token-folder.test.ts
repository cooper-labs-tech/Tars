import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { hasPosixModes } from '../../setup/platform-limits';

/**
 * When the API's token cannot be kept, the failure says what is wrong with its folder (services/api-server.ts
 * initApiToken), and it stays a boot failure: the API cannot start without its token (#734's S4 named only an errno
 * and a path).
 *
 * How it can fail, written before the fix:
 * 1. ~/.tars-private is a file: the boot says "EEXIST" or "ENOTDIR" and a path, not that a file is where the folder goes;
 * 2. Tars may not write in it: the boot says "EACCES" and a path;
 * 3. the disk is full: the boot says "ENOSPC";
 * 4. the line does not name the folder, or names it but not the problem;
 * 5. the failure is swallowed: the API goes on without a token it kept, so it stops being a boot failure;
 * 6. a usable folder is changed: the token is written and reused as before (the port-retry tests start the server on
 *    a fresh token, and its later reads find it).
 */

vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0', on: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
}));
// A full disk cannot be made for a test: the token's writer fails as one would, when told to.
const fault = vi.hoisted(() => ({ code: '' }));
vi.mock('../../../electron/utils/secret-file', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/utils/secret-file')>();
  return {
    ...actual,
    writeSecretFileEvenIfHeldSync: (file: string, contents: string) => {
      if (fault.code) throw Object.assign(new Error(`${fault.code}: no space left on device, write`), { code: fault.code });
      return actual.writeSecretFileEvenIfHeldSync(file, contents);
    },
  };
});

import { PRIVATE_DIR } from '../../../electron/constants';
import * as api from '../../../electron/services/api-server';

function start(): void {
  api.startApiServer(null, {} as never, () => null, null, null, () => {}, () => {}, async () => 'pty', () => ({}) as never);
}

function failure(): Error {
  try {
    start();
  } catch (err) {
    return err as Error;
  }
  throw new Error('the API server started without keeping its token');
}

beforeEach(() => {
  fault.code = '';
  fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
});

afterEach(() => {
  try { fs.chmodSync(PRIVATE_DIR, 0o700); } catch { /* a file, or gone */ }
  fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
});

describe('the API token\'s folder, when the token cannot be kept there', () => {
  it('1, 4, 5: a file where the folder goes', () => {
    fs.writeFileSync(PRIVATE_DIR, 'a file where the private folder goes');
    const err = failure();
    expect(err.message).toBe(`Tars cannot keep its API token in ${PRIVATE_DIR}: it is a file, not a folder`);
    expect(api.getApiServerState().phase).toBe('stopped');
  });

  it.skipIf(!hasPosixModes() || os.userInfo().uid === 0)('2, 4, 5: a folder Tars may not write in', () => {
    fs.mkdirSync(PRIVATE_DIR, { mode: 0o500 });
    fs.chmodSync(PRIVATE_DIR, 0o500);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = failure();
    expect(err.message).toBe(`Tars cannot keep its API token in ${PRIVATE_DIR}: Tars may not write in it`);
  });

  it('3, 4, 5: a full disk', () => {
    fs.mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
    fault.code = 'ENOSPC';
    const err = failure();
    expect(err.message).toBe(`Tars cannot keep its API token in ${PRIVATE_DIR}: the disk is full`);
  });
});
