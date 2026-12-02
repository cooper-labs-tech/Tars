import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';

/**
 * A vault that cannot open stops nothing else at boot, and says why (QA's D2 on #729, reports/qa-729.md).
 *
 * main.ts's whenReady callback notes the API phase 'starting', then calls initVaultDb() with nothing around it, then,
 * further down, initApiServer(). How boot can fail here, written before the fix:
 * 1. better-sqlite3's native binding cannot load (its .node missing, built for another ABI or another arch): `new
 *    Database` throws, the throw rejects the whole callback, and nothing after it runs: the vault, Review and agent
 *    queue handlers are never registered (the window reads "No handler registered"), initApiServer never runs, the
 *    API phase stays 'starting', apiListening() never settles, and every agent start (agent:create) waits forever,
 *    with no error, while the window and plain terminals work.
 * 2. The vault file cannot be opened (its folder not writable, the disk full): the same throw, from SQLite.
 * 3. The file opens but is not a database (damaged): the first pragma throws after the handle was kept, so a half
 *    open handle would be served to every handler, each failing on its own words, and the file stays held.
 * 4. A vault folder cannot be made (a file where the folder goes, no permission): mkdirSync throws before the
 *    database is touched.
 * 5. The vault is down and says so badly: "No handler registered", or "not initialized" with no reason, through the
 *    window's handlers or the API's routes.
 * 6. The failure is silent: not in the log, so not in the error reports (services/error-reports watches
 *    console.error); or the opposite, a report for every vault call while it is down, where one says it.
 * 7. A healthy vault is changed by the fix: it must open, and its handlers answer as before.
 * 8. The seam a spec uses to make the binding unloadable (vaultTestBinding, DOROTHY_E2E_VAULT_UNLOADABLE) is read by a
 *    packaged build, or outside DOROTHY_E2E, or by a value other than 1, or loads any file at all: a path under the
 *    vault file (its first form) loaded a binding placed in a folder named vault.db (the Audit's I-1 on #732), so it
 *    hands better-sqlite3 an empty object as its addon, and no path is ever resolved.
 * 9. (Added by QA after the code, at #732's gate: a mutant saying the whole message passed 1 to 8.) The reason said
 *    is more than the error's first line: a missing binding's require stack names the install's paths, and would reach
 *    the vault's answer in the window.
 *
 * The real better-sqlite3 runs here: the binding's failure (1) is the error its own constructor throws for a binding
 * path that does not exist, taken for real and thrown by a wrapper; (3) is a real damaged file; (4) a real file in the
 * way. That the API listens and agent:create answers once initVaultDb returns is main.ts's order, which no unit can
 * import: e2e/boot-without-vault.spec.ts drives it in the real app.
 */

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
const opening = vi.hoisted(() => ({ refuse: null as Error | null, made: [] as Array<{ open: boolean }> }));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => { handlers.set(channel, fn); } },
  BrowserWindow: vi.fn(),
}));

vi.mock('../../../electron/constants', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  const f = await import('node:fs');
  const root = f.mkdtempSync(p.join(os.tmpdir(), 'tars-vault-unavailable-'));
  return {
    VAULT_DB_FILE: p.join(root, 'vault.db'),
    VAULT_DIR: p.join(root, 'vault'),
    PRIVATE_DIR: p.join(root, 'private'),
    MIME_TYPES: {},
  };
});

// The real better-sqlite3, through a wrapper that can throw an error the real one gave, and that keeps each handle.
vi.mock('better-sqlite3', async (importOriginal) => {
  const real = (await importOriginal<{ default: new (file: string, options?: object) => { open: boolean } }>()).default;
  function Database(file: string, options?: object) {
    if (opening.refuse) throw opening.refuse;
    const db = new real(file, options);
    opening.made.push(db);
    return db;
  }
  return { default: Database };
});

import BetterSqlite3 from 'better-sqlite3';
import { VAULT_DB_FILE, VAULT_DIR } from '../../../electron/constants';
import { initVaultDb, getVaultDb, closeVaultDb, vaultTestBinding } from '../../../electron/services/vault-db';
import { registerVaultHandlers } from '../../../electron/handlers/vault-handlers';
import { registerVaultRoutes } from '../../../electron/services/api-routes/vault-routes';
import { watchLoggedErrors } from '../../../electron/services/error-reports/handled';
import type { RouteApp, RouteContext, RouteRequest } from '../../../electron/services/api-routes/types';

const root = path.dirname(VAULT_DB_FILE);
const missingBinding = path.join(root, 'missing', 'better_sqlite3.node');

/** The error better-sqlite3's own constructor throws when its binding cannot load, taken for real. */
function bindingError(): Error {
  const saved = opening.refuse;
  opening.refuse = null;
  try {
    new (BetterSqlite3 as unknown as new (f: string, o: object) => unknown)(':memory:', { nativeBinding: missingBinding });
  } catch (err) {
    return err as Error;
  } finally {
    opening.refuse = saved;
  }
  throw new Error('better-sqlite3 loaded a binding that does not exist');
}

const UNAVAILABLE = /^(Error: )?The vault is unavailable: /;
const NAMES_THE_BINDING = /Cannot find module '.*better_sqlite3\.node'/;
/** better-sqlite3 handed an object with no addon in it: `addon.initialize` at 13, `addon.setErrorConstructor` before. */
const AN_EMPTY_ADDON = /The vault is unavailable: addon\.\w+ is not a function/;

/** Node's own module cache, where a loaded binding is kept under its file's path. */
const nodeRequire = createRequire(import.meta.url);

/** The binding better-sqlite3 really loads on this machine, found in Node's cache once it has opened a database. */
function loadedBinding(): string {
  const saved = opening.refuse;
  opening.refuse = null;
  try {
    (new (BetterSqlite3 as unknown as new (f: string) => { close(): void })(':memory:')).close();
  } finally {
    opening.refuse = saved;
  }
  const found = Object.keys(nodeRequire.cache).find(file => /better[-_]sqlite3.*\.node$/.test(file));
  if (!found) throw new Error('no better-sqlite3 binding in the module cache');
  return found;
}

const call = (channel: string, ...args: unknown[]) => {
  const fn = handlers.get(channel);
  if (!fn) throw new Error(`No handler registered for '${channel}'`);
  return fn({}, ...args) as Promise<Record<string, unknown>>;
};

/** Every vault channel the window can call, with arguments that reach the database. */
const CALLS: Array<[string, ...unknown[]]> = [
  ['vault:listDocuments'],
  ['vault:getDocument', 'doc-1'],
  ['vault:createDocument', { title: 'Notes', content: 'text' }],
  ['vault:updateDocument', { id: 'doc-1', title: 'Notes' }],
  ['vault:deleteDocument', 'doc-1'],
  ['vault:search', { query: 'notes' }],
  ['vault:listFolders'],
  ['vault:createFolder', { name: 'Folder' }],
  ['vault:deleteFolder', { id: 'folder-1' }],
  ['vault:attachFile', { document_id: 'doc-1', file_path: path.join(root, 'nothing.txt') }],
];

function routeApp(): RouteApp {
  return {
    routes: [],
    add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
    get(pattern, handler) { this.add('GET', pattern, handler); },
    post(pattern, handler) { this.add('POST', pattern, handler); },
    put(pattern, handler) { this.add('PUT', pattern, handler); },
    delete(pattern, handler) { this.add('DELETE', pattern, handler); },
  };
}

function request(pathname: string): RouteRequest {
  return { method: 'GET', pathname, url: new URL(`http://localhost${pathname}`), body: {}, raw: {} as never, res: {} as never, params: {} };
}

beforeEach(() => {
  closeVaultDb();
  opening.refuse = null;
  opening.made = [];
  handlers.clear();
  for (const file of [VAULT_DB_FILE, `${VAULT_DB_FILE}-wal`, `${VAULT_DB_FILE}-shm`]) fs.rmSync(file, { recursive: true, force: true });
  fs.rmSync(VAULT_DIR, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterAll(() => {
  closeVaultDb();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('a vault whose binding cannot load (1)', () => {
  it('stops nothing: initVaultDb returns, and getVaultDb names the reason', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    opening.refuse = bindingError();
    expect(() => initVaultDb()).not.toThrow();
    expect(() => getVaultDb()).toThrow(UNAVAILABLE);
    expect(() => getVaultDb()).toThrow(NAMES_THE_BINDING);
  });

  it('says only the first line of the error from the binding: no line break, no require stack (9)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = bindingError();
    expect(err.message, 'the real error carries more than one line').toContain('\n');
    opening.refuse = err;
    initVaultDb();
    let said = '';
    try { getVaultDb(); } catch (e) { said = (e as Error).message; }
    expect(said).toMatch(UNAVAILABLE);
    expect(said).not.toContain('\n');
    expect(said).not.toMatch(/Require stack/);
  });

  it('answers every window call with the reason (5)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    opening.refuse = bindingError();
    initVaultDb();
    registerVaultHandlers({ getMainWindow: () => null });
    for (const [channel, ...args] of CALLS) {
      const answer = await call(channel, ...args);
      expect(String(answer.error), channel).toMatch(UNAVAILABLE);
      expect(String(answer.error), channel).toMatch(NAMES_THE_BINDING);
    }
  });

  it('answers the API with the reason (5)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    opening.refuse = bindingError();
    initVaultDb();
    const app = routeApp();
    registerVaultRoutes(app, {} as RouteContext);
    for (const pathname of ['/api/vault/documents', '/api/vault/folders']) {
      const route = app.routes.find(r => r.method === 'GET' && r.pattern === pathname)!;
      const sendJson = vi.fn();
      await route.handler(request(pathname), sendJson);
      expect(sendJson, pathname).toHaveBeenCalledTimes(1);
      const [body, status] = sendJson.mock.calls[0];
      expect(status, pathname).toBe(500);
      expect(String((body as { error?: unknown }).error), pathname).toMatch(UNAVAILABLE);
      expect(String((body as { error?: unknown }).error), pathname).toMatch(NAMES_THE_BINDING);
    }
  });

  it('is logged once, as an Error the error reports take, and not again on each call (6)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reported: Error[] = [];
    const atBoot: Error[] = [];
    const unhook = watchLoggedErrors(console, error => reported.push(error), new Set());
    try {
      opening.refuse = bindingError();
      initVaultDb();
      // At boot, before anything calls the vault: a vault nobody opens that day is reported too.
      atBoot.push(...reported);
      registerVaultHandlers({ getMainWindow: () => null });
      for (const [channel, ...args] of CALLS) await call(channel, ...args);
    } finally {
      unhook();
    }
    expect(atBoot).toHaveLength(1);
    expect(atBoot[0].message).toMatch(UNAVAILABLE);
    expect(atBoot[0].message).toMatch(NAMES_THE_BINDING);
    expect(reported).toEqual(atBoot);
  });
});

describe('the seam a spec sets, loaded for real (8, and 1 through the seam)', () => {
  const set = { DOROTHY_E2E: '1', DOROTHY_E2E_VAULT_UNLOADABLE: '1' };

  it('makes the real constructor fail, and the vault says so', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => initVaultDb(vaultTestBinding(set, false))).not.toThrow();
    expect(() => getVaultDb()).toThrow(UNAVAILABLE);
    expect(() => getVaultDb()).toThrow(AN_EMPTY_ADDON);
  });

  it('loads nothing, even a real binding placed where its first form pointed (the Audit\'s I-1 on #732)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const planted = path.join(VAULT_DB_FILE, 'better_sqlite3.node');
    fs.mkdirSync(VAULT_DB_FILE, { recursive: true });
    fs.copyFileSync(loadedBinding(), planted);
    initVaultDb(vaultTestBinding(set, false));
    expect(Object.keys(nodeRequire.cache).filter(file => file.startsWith(VAULT_DB_FILE))).toEqual([]);
    expect(() => getVaultDb()).toThrow(UNAVAILABLE);
  });

  it('is read under DOROTHY_E2E only, never by a packaged build, and only as 1', () => {
    expect(vaultTestBinding(set, true)).toBeUndefined();
    expect(vaultTestBinding({ DOROTHY_E2E_VAULT_UNLOADABLE: '1' }, false)).toBeUndefined();
    expect(vaultTestBinding({ DOROTHY_E2E: '0', DOROTHY_E2E_VAULT_UNLOADABLE: '1' }, false)).toBeUndefined();
    for (const value of ['', '0', 'true', 'yes', ' 1']) {
      expect(vaultTestBinding({ DOROTHY_E2E: '1', DOROTHY_E2E_VAULT_UNLOADABLE: value }, false), value).toBeUndefined();
    }
    expect(vaultTestBinding({ DOROTHY_E2E: '1' }, false)).toBeUndefined();
  });
});

describe('a vault that cannot open for another reason', () => {
  it('a damaged file (3): the half open handle is closed and never served', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fs.writeFileSync(VAULT_DB_FILE, 'not a database, only text long enough to fill a header. '.repeat(20));
    expect(() => initVaultDb()).not.toThrow();
    expect(() => getVaultDb()).toThrow(UNAVAILABLE);
    expect(() => getVaultDb()).toThrow(/file is not a database/);
    expect(opening.made).toHaveLength(1);
    expect(opening.made[0].open).toBe(false);
  });

  it('a file where the vault folder goes (4)', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fs.writeFileSync(VAULT_DIR, 'a file, not a folder');
    expect(() => initVaultDb()).not.toThrow();
    expect(() => getVaultDb()).toThrow(UNAVAILABLE);
  });
});

describe('a healthy vault (7)', () => {
  it('opens as before, and its handlers answer without an error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    initVaultDb();
    expect(getVaultDb().open).toBe(true);
    registerVaultHandlers({ getMainWindow: () => null });
    const answer = await call('vault:listDocuments');
    expect(answer).toEqual({ documents: [] });
    expect(errors).not.toHaveBeenCalled();
  });
});
