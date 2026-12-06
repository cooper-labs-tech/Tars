import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'os';
import * as path from 'path';

/**
 * What the Vault page reads when one of its calls fails (electron/handlers/vault-handlers.ts): vault:listDocuments,
 * getDocument, createDocument, updateDocument, deleteDocument, search, listFolders, createFolder, deleteFolder and
 * attachFile.
 *
 * The Vault is a SQLite database under ~/.tars: what fails says SQLite's words (a table, a column, the database
 * locked), names a file under the home with an errno, or is the store's own note to a developer (the database not
 * opened yet). The page shows the answer's `error` as it is.
 *
 * How this can fail, written before the code:
 * 1. a channel answers with the error's own message: SQLite's words, a path, an errno reach the page;
 * 2. the cause dropped (the database in use, the system did not allow it), or its code missing;
 * 3. the store's note to a developer ("Call initVaultDb() first") on the page;
 * 4. the error not in the log;
 * 5. a list that fails answers no sentence beside its empty list, so the page says the Vault is empty when it could
 *    not read it;
 * 6. over-correction: the answers given on purpose (a document or a file not found) changed.
 *
 * The database is stood in for: it throws what a test plants, at the call the channel makes, and finds nothing
 * otherwise.
 */

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<Record<string, unknown>>>(),
  fail: { at: '', err: null as unknown },
}));
/** Throws what the test planted, when the channel reaches this call. */
const failAt = (name: string) => {
  if (h.fail.at === name) throw h.fail.err;
};

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<Record<string, unknown>>) => { h.handlers.set(channel, fn); } },
  BrowserWindow: vi.fn(),
}));
vi.mock('../../../electron/services/vault-db', () => {
  // One document exists, 'd-here', with nothing attached.
  const statement = { all: () => [], get: (id?: unknown) => (id === 'd-here' ? { id } : undefined), run: () => ({ changes: 0 }) };
  const db = { prepare: () => { failAt('prepare'); return statement; } };
  return {
    getVaultDb: () => db,
    ftsSearch: () => { failAt('ftsSearch'); return []; },
  };
});

import { registerVaultHandlers } from '../../../electron/handlers/vault-handlers';

const call = (channel: string, ...args: unknown[]) => {
  const fn = h.handlers.get(channel);
  if (!fn) throw new Error(`${channel} is not registered`);
  return fn({}, ...args);
};

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.handlers.clear();
  h.fail = { at: '', err: null };
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  registerVaultHandlers({ getMainWindow: () => null });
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

const DB = path.join(os.homedir(), '.tars', 'vault', 'vault.db');
/** What the database can throw: [what, the error, the clause Tars adds, its code, words the page must not show]. */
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

/** Each channel: [channel, its arguments, the call it fails at, Tars's sentence, the rest of its answer]. */
const CHANNELS: Array<[string, unknown[], string, string, Record<string, unknown>]> = [
  ['vault:listDocuments', [], 'prepare', 'Tars could not read the Vault\'s documents.', { documents: [] }],
  ['vault:getDocument', ['d1'], 'prepare', 'Tars could not read this document.', {}],
  ['vault:createDocument', [{ title: 'Notes', content: 'text', author: 'user' }], 'prepare', 'Tars could not save the document.', { success: false }],
  ['vault:updateDocument', [{ id: 'd1', title: 'Notes' }], 'prepare', 'Tars could not save the changes.', { success: false }],
  ['vault:deleteDocument', ['d1'], 'prepare', 'Tars could not delete the document.', { success: false }],
  ['vault:search', [{ query: 'notes' }], 'ftsSearch', 'Tars could not search the Vault.', { results: [] }],
  ['vault:listFolders', [], 'prepare', 'Tars could not read the Vault\'s folders.', { folders: [] }],
  ['vault:createFolder', [{ name: 'Plans' }], 'prepare', 'Tars could not create the folder.', { success: false }],
  ['vault:deleteFolder', [{ id: 'f1' }], 'prepare', 'Tars could not delete the folder.', { success: false }],
  ['vault:attachFile', [{ document_id: 'd1', file_path: path.join(os.homedir(), 'a.png') }], 'prepare', 'Tars could not attach the file.', { success: false }],
];

const CASES = CHANNELS.flatMap(([channel, args, at, sentence, rest]) =>
  CARRIERS.map(([what, planted, clause, code, words]) => [channel, what, args, at, sentence, rest, planted, clause, code, words] as const));

describe('what the Vault page reads when a call fails', () => {
  it.each(CASES)('%s, on %s: its own sentence, the clause and code when they fit, the error in the log',
    async (channel, _what, args, at, sentence, rest, planted, clause, code, words) => {
      const err = planted();
      h.fail = { at, err };
      const answer = await call(channel, ...args);
      expect(answer).toEqual({ ...rest, error: `${sentence.replace(/\.$/, '')}${clause}.`, ...(code ? { code } : {}) });
      holdsNone(answer.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it('6. keeps the answers given on purpose', async () => {
    expect(await call('vault:getDocument', 'nowhere')).toEqual({ error: 'Document not found' });
    expect(await call('vault:updateDocument', { id: 'nowhere', title: 'x' })).toEqual({ success: false, error: 'Document not found' });
    expect(await call('vault:attachFile', { document_id: 'nowhere', file_path: '/x' })).toEqual({ success: false, error: 'Document not found' });
    expect(await call('vault:attachFile', { document_id: 'd-here', file_path: path.join(os.homedir(), 'nowhere.png') }))
      .toEqual({ success: false, error: 'File not found' });
  });
});
