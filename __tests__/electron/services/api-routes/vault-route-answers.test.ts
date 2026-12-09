import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What an agent reads when one of the Vault's API routes fails (electron/services/api-routes/vault-routes.ts): the
 * documents listed, created, read, changed and deleted, the search, the folders listed, created and deleted, a file
 * attached, and /api/local-file, which serves an attachment. mcp-vault's tools answer with the route's `error`, and an
 * orchestrator can pass it on to Telegram.
 *
 * The Vault is a SQLite database under ~/.tars: what fails says SQLite's words (a table, a column, the database
 * locked), names a file under the home with an errno, or is the store's own note to a developer (the database not
 * opened yet).
 *
 * How this can fail, written before the code:
 * 1. a route answers with the error's own text: SQLite's words, a path, an errno reach the agent;
 * 2. the cause dropped (the database in use, the system did not allow it), or its code missing;
 * 3. the store's note to a developer ("Call initVaultDb() first") in the answer;
 * 4. the error not in the log;
 * 5. the HTTP status changed: every one of these failures answers 500, as before;
 * 6. over-correction: the answers given on purpose (a title, a query or a name required, a document or a file not
 *    found, a path refused) changed.
 *
 * The database is stood in for: it throws what a test plants when a route opens it, and finds nothing otherwise.
 */

const h = vi.hoisted(() => ({ fail: { at: '', err: null as unknown } }));
/** Throws what the test planted, when the route reaches this call. */
const failAt = (name: string) => {
  if (h.fail.at === name) throw h.fail.err;
};

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const createReadStream = ((...args: Parameters<typeof actual.createReadStream>) => {
    failAt('createReadStream');
    return actual.createReadStream(...args);
  }) as typeof actual.createReadStream;
  return { ...actual, createReadStream, default: { ...actual, createReadStream } };
});
vi.mock('../../../../electron/services/vault-db', () => {
  // One document exists, 'd-here', with nothing attached.
  const statement = { all: () => [], get: (id?: unknown) => (id === 'd-here' ? { id } : undefined), run: () => ({ changes: 0 }) };
  const db = { prepare: () => statement };
  return {
    getVaultDb: () => { failAt('getVaultDb'); return db; },
    ftsSearch: () => [],
  };
});

import { registerVaultRoutes } from '../../../../electron/services/api-routes/vault-routes';
import { VAULT_DIR } from '../../../../electron/constants';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';

const app: RouteApp = {
  routes: [],
  add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
  get(pattern, handler) { this.add('GET', pattern, handler); },
  post(pattern, handler) { this.add('POST', pattern, handler); },
  put(pattern, handler) { this.add('PUT', pattern, handler); },
  delete(pattern, handler) { this.add('DELETE', pattern, handler); },
};
registerVaultRoutes(app, { mainWindow: null } as unknown as RouteContext);

/** A route's answer, as the API server would send it: its body and its status. */
async function call(method: string, pathname: string, query = '', body: Record<string, unknown> = {}, params: Record<string, string> = {}) {
  const route = app.routes.find(r => r.method === method && (typeof r.pattern === 'string' ? r.pattern === pathname : r.pattern.test(pathname)));
  if (!route) throw new Error(`no route for ${method} ${pathname}`);
  let answer: { body: Record<string, unknown>; status: number } | undefined;
  await route.handler({
    method, pathname, url: new URL(`http://localhost${pathname}${query}`), body, raw: {} as never, res: {} as never, params,
  } as unknown as RouteRequest, (json, status) => { answer = { body: json as Record<string, unknown>, status: status ?? 200 }; }, {} as RouteContext);
  if (!answer) throw new Error(`${method} ${pathname} answered nothing`);
  return answer;
}

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.fail = { at: '', err: null };
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  errored.mockRestore();
  warned.mockRestore();
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(os.homedir());
  for (const p of planted) expect(text).not.toContain(p);
}

/** An attachment /api/local-file may serve: a file of its own under the Vault's attachments. */
const ATTACHMENT = path.join(VAULT_DIR, 'attachments', 'a1-plan.png');
beforeAll(() => {
  fs.mkdirSync(path.dirname(ATTACHMENT), { recursive: true });
  fs.writeFileSync(ATTACHMENT, 'png');
});

const DB = path.join(os.homedir(), '.tars', 'vault', 'vault.db');
/** What the database can throw: [what, the error, the clause Tars adds, its code, words the agent must not read]. */
const CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['the database in use',
    () => Object.assign(new Error('database is locked'), { name: 'SqliteError', code: 'SQLITE_BUSY' }),
    ': it was in use, so try again in a moment', 'busy', ['database is locked', 'SQLITE_BUSY']],
  ['SQLite\'s words, naming a column',
    () => Object.assign(new Error('no such column: secret_notes'), { name: 'SqliteError', code: 'SQLITE_ERROR' }),
    '', undefined, ['no such column', 'secret_notes', 'SQLITE_ERROR']],
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${DB}'`), { code: 'EACCES', errno: -13, syscall: 'open', path: DB }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'vault.db']],
  ['the store\'s note to a developer',
    () => new Error('Vault database not initialized. Call initVaultDb() first.'),
    '', undefined, ['initVaultDb', 'not initialized']],
];
/** What reading an attachment can throw. */
const FILE_CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['an errno and the attachment\'s path',
    () => Object.assign(new Error(`EACCES: permission denied, open '${ATTACHMENT}'`), { code: 'EACCES', errno: -13, syscall: 'open', path: ATTACHMENT }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'a1-plan.png']],
  ['an error Tars has no words for (EMFILE is named since QA\'s F1 on #847)',
    () => Object.assign(new Error(`EINVAL: invalid argument, open '${ATTACHMENT}'`), { code: 'EINVAL', errno: -22, syscall: 'open' }),
    '', undefined, ['EINVAL', 'invalid argument', 'a1-plan.png']],
];

/** Each route: [route, method, path, query, body, params, the call it fails at, Tars's sentence]. */
const ROUTES: Array<[string, string, string, string, Record<string, unknown>, Record<string, string>, string, string]> = [
  ['GET documents', 'GET', '/api/vault/documents', '', {}, {}, 'getVaultDb', 'Tars could not read the Vault\'s documents.'],
  ['POST documents', 'POST', '/api/vault/documents', '', { title: 'Notes', content: 'text' }, {}, 'getVaultDb', 'Tars could not save the document.'],
  ['GET a document', 'GET', '/api/vault/documents/d1', '', {}, { id: 'd1' }, 'getVaultDb', 'Tars could not read this document.'],
  ['PUT a document', 'PUT', '/api/vault/documents/d1', '', { title: 'Notes' }, { id: 'd1' }, 'getVaultDb', 'Tars could not save the changes.'],
  ['DELETE a document', 'DELETE', '/api/vault/documents/d1', '', {}, { id: 'd1' }, 'getVaultDb', 'Tars could not delete the document.'],
  ['GET search', 'GET', '/api/vault/search', '?q=notes', {}, {}, 'getVaultDb', 'Tars could not search the Vault.'],
  ['GET folders', 'GET', '/api/vault/folders', '', {}, {}, 'getVaultDb', 'Tars could not read the Vault\'s folders.'],
  ['POST folders', 'POST', '/api/vault/folders', '', { name: 'Plans' }, {}, 'getVaultDb', 'Tars could not create the folder.'],
  ['DELETE a folder', 'DELETE', '/api/vault/folders/f1', '', {}, { id: 'f1' }, 'getVaultDb', 'Tars could not delete the folder.'],
  ['POST attach', 'POST', '/api/vault/documents/d1/attach', '', { file_path: path.join(os.homedir(), 'a.png') }, { id: 'd1' }, 'getVaultDb', 'Tars could not attach the file.'],
];

const CASES = [
  ...ROUTES.flatMap(route => CARRIERS.map(carrier => [route[0], carrier[0], route, carrier] as const)),
  ...FILE_CARRIERS.map(carrier => ['GET local-file', carrier[0],
    ['GET local-file', 'GET', '/api/local-file', `?path=${encodeURIComponent(ATTACHMENT)}`, {}, {}, 'createReadStream', 'Could not read the file.'] as typeof ROUTES[number],
    carrier] as const),
];

describe('what an agent reads when a Vault route fails', () => {
  it.each(CASES)('%s, on %s: its own sentence, the clause and code when they fit, 500, the error in the log (1 to 5)',
    async (_route, _what, [, method, pathname, query, body, params, at, sentence], [, planted, clause, code, words]) => {
      const err = planted();
      h.fail = { at, err };
      const answer = await call(method, pathname, query, body, params);
      expect(answer).toEqual({ body: { error: `${sentence.replace(/\.$/, '')}${clause}.`, ...(code ? { code } : {}) }, status: 500 });
      holdsNone(answer.body.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it('6. keeps the answers given on purpose', async () => {
    expect(await call('POST', '/api/vault/documents', '', {})).toEqual({ body: { error: 'title is required' }, status: 400 });
    expect(await call('GET', '/api/vault/documents/nowhere', '', {}, { id: 'nowhere' })).toEqual({ body: { error: 'Document not found' }, status: 404 });
    expect(await call('GET', '/api/vault/search')).toEqual({ body: { error: 'q parameter is required' }, status: 400 });
    expect(await call('POST', '/api/vault/folders', '', {})).toEqual({ body: { error: 'name is required' }, status: 400 });
    expect(await call('POST', '/api/vault/documents/d-here/attach', '', { file_path: path.join(os.homedir(), 'nowhere.png') }, { id: 'd-here' }))
      .toEqual({ body: { error: 'File not found' }, status: 400 });
    expect(await call('GET', '/api/local-file')).toEqual({ body: { error: 'File not found' }, status: 404 });
    expect(await call('GET', '/api/local-file', `?path=${encodeURIComponent(path.join(os.homedir(), 'notes.txt'))}`))
      .toEqual({ body: { error: 'Access denied: path outside allowed directory' }, status: 403 });
  });
});
