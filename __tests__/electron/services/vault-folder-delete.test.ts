import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Deleting a Vault folder (the orchestrator's report of 08/12): vault_delete_folder with recursive: true answered "All
 * contents were also deleted", and the API route ignored `?recursive=true`: the documents went to the root and nothing
 * was deleted. The window's delete (vault:deleteFolder) did honour it, by a copy of its own.
 *
 * How it fails, written before the code:
 *  D1. `?recursive=true` is ignored: the folder's documents, and those of the folders under it, survive at the root.
 *  D2. A recursive delete leaves a document of a folder under it, a document's attachment rows, or its attachment files.
 *  D3. A delete reaches beyond the folder: a sibling folder, the parent, a document at the root or in another folder.
 *  D4. A delete without recursive deletes a document; or its answer does not say what it did: how many folders went
 *      (the folder and every folder under it, which the database's cascade deletes with it) and how many documents
 *      were moved to the root; or a recursive one does not say how many documents it deleted.
 *  D5. A folder that is not there answers success.
 *  D6. The window's delete and the API's do different things to the same folder: one path deletes, the other moves.
 *
 * The real routes and the window's handler on the real database (initVaultDb, in the run's own HOME), attachments
 * as real files in the Vault's attachments folder.
 */

const handlers = new Map<string, (event: unknown, params: unknown) => Promise<unknown>>();
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (event: unknown, params: unknown) => Promise<unknown>) => { handlers.set(channel, fn); } },
  BrowserWindow: class {},
}));

import { initVaultDb, getVaultDb } from '../../../electron/services/vault-db';
import { registerVaultRoutes } from '../../../electron/services/api-routes/vault-routes';
import { registerVaultHandlers } from '../../../electron/handlers/vault-handlers';
import { VAULT_DIR } from '../../../electron/constants';
import type { RouteApp, RouteContext, RouteRequest } from '../../../electron/services/api-routes/types';

const ctx = { mainWindow: null } as unknown as RouteContext;
const app: RouteApp = {
  routes: [],
  add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
  get(pattern, handler) { this.add('GET', pattern, handler); },
  post(pattern, handler) { this.add('POST', pattern, handler); },
  put(pattern, handler) { this.add('PUT', pattern, handler); },
  delete(pattern, handler) { this.add('DELETE', pattern, handler); },
};

/** A call as api-server.ts makes it: the route whose pattern matches, its one capture as `id`. */
async function call(method: string, target: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const url = new URL(target, 'http://127.0.0.1');
  for (const route of app.routes) {
    if (route.method !== method || typeof route.pattern === 'string') continue;
    const m = url.pathname.match(route.pattern);
    if (!m) continue;
    let answer = { status: 0, json: {} as Record<string, unknown> };
    const req = { method, pathname: url.pathname, url, body: {}, params: m[1] ? { id: m[1] } : {}, raw: {}, res: {} } as unknown as RouteRequest;
    await route.handler(req, (json: unknown, status = 200) => { answer = { status, json: json as Record<string, unknown> }; }, ctx);
    return answer;
  }
  throw new Error(`no route for ${method} ${url.pathname}`);
}

const NOW = '2026-12-09T08:00:00.000Z';
const db = () => getVaultDb();
const count = (sql: string, ...args: unknown[]) => (db().prepare(sql).get(...args) as { n: number }).n;
const docFolder = (id: string) => (db().prepare('SELECT folder_id FROM documents WHERE id = ?').get(id) as { folder_id: string | null } | undefined)?.folder_id;
const folderThere = (id: string) => count('SELECT COUNT(*) AS n FROM folders WHERE id = ?', id) === 1;
const docThere = (id: string) => count('SELECT COUNT(*) AS n FROM documents WHERE id = ?', id) === 1;

/**
 * Parent > Doomed > Sub > Deeper, a sibling Kept beside Doomed, a document in each, one at the root; Doomed's document
 * and Deeper's carry an attachment file each, Kept's one too.
 */
function seed() {
  db().exec('DELETE FROM attachments; DELETE FROM documents; DELETE FROM folders;');
  const folder = (id: string, parent: string | null) => db().prepare('INSERT INTO folders (id, name, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, id, parent, NOW, NOW);
  const doc = (id: string, folderId: string | null) => db().prepare('INSERT INTO documents (id, title, content, folder_id, author, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, id, 'body', folderId, 'test', '[]', NOW, NOW);
  folder('parent', null); folder('doomed', 'parent'); folder('sub', 'doomed'); folder('deeper', 'sub'); folder('kept', 'parent');
  doc('in-parent', 'parent'); doc('in-doomed', 'doomed'); doc('in-sub', 'sub'); doc('in-deeper', 'deeper'); doc('in-kept', 'kept'); doc('at-root', null);
  const files: Record<string, string> = {};
  for (const owner of ['in-doomed', 'in-deeper', 'in-kept']) {
    const file = path.join(VAULT_DIR, 'attachments', `att-${owner}.txt`);
    fs.writeFileSync(file, owner);
    db().prepare('INSERT INTO attachments (id, document_id, filename, filepath, mimetype, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`att-${owner}`, owner, 'a.txt', file, 'text/plain', owner.length, NOW);
    files[owner] = file;
  }
  return files;
}

beforeAll(() => {
  initVaultDb();
  registerVaultRoutes(app, ctx);
  registerVaultHandlers({ getMainWindow: () => null } as never);
});

let files: Record<string, string>;
beforeEach(() => { files = seed(); });

/** What is left of the tree, and of the documents and attachments outside the deleted folder (D3). */
function untouchedAround() {
  expect([folderThere('parent'), folderThere('kept')]).toEqual([true, true]);
  expect([docFolder('in-parent'), docFolder('in-kept'), docFolder('at-root')]).toEqual(['parent', 'kept', null]);
  expect(fs.existsSync(files['in-kept'])).toBe(true);
  expect(count('SELECT COUNT(*) AS n FROM attachments WHERE document_id = ?', 'in-kept')).toBe(1);
}

describe('the API, DELETE /api/vault/folders/:id', () => {
  it('D1, D2, D3, D4: recursive deletes the folder, the folders under it, their documents and attachments, and says how many', async () => {
    const r = await call('DELETE', '/api/vault/folders/doomed?recursive=true');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ success: true, recursive: true, folders: 3, documentsDeleted: 3, documentsMoved: 0 });
    for (const f of ['doomed', 'sub', 'deeper']) expect(folderThere(f), f).toBe(false);
    for (const d of ['in-doomed', 'in-sub', 'in-deeper']) expect(docThere(d), d).toBe(false);
    for (const owner of ['in-doomed', 'in-deeper']) {
      expect(fs.existsSync(files[owner]), `${owner}'s file`).toBe(false);
      expect(count('SELECT COUNT(*) AS n FROM attachments WHERE document_id = ?', owner)).toBe(0);
    }
    untouchedAround();
  });

  it('D4: without recursive, every document under it goes to the root, none is deleted, and the answer says so', async () => {
    const r = await call('DELETE', '/api/vault/folders/doomed');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ success: true, recursive: false, folders: 3, documentsDeleted: 0, documentsMoved: 3 });
    for (const f of ['doomed', 'sub', 'deeper']) expect(folderThere(f), f).toBe(false);
    for (const d of ['in-doomed', 'in-sub', 'in-deeper']) expect([d, docFolder(d)]).toEqual([d, null]);
    expect(fs.existsSync(files['in-doomed'])).toBe(true);
    untouchedAround();
  });

  it('D5: a folder that is not there is a 404, and nothing changes', async () => {
    const r = await call('DELETE', '/api/vault/folders/not-there?recursive=true');
    expect([r.status, r.json.error]).toEqual([404, 'Folder not found']);
    expect(count('SELECT COUNT(*) AS n FROM folders')).toBe(5);
    expect(count('SELECT COUNT(*) AS n FROM documents')).toBe(6);
  });
});

describe('D6: the window deletes as the API does', () => {
  it('recursive', async () => {
    expect(await handlers.get('vault:deleteFolder')!(null, { id: 'doomed', recursive: true })).toMatchObject({ success: true });
    for (const d of ['in-doomed', 'in-sub', 'in-deeper']) expect(docThere(d), d).toBe(false);
    expect(fs.existsSync(files['in-deeper'])).toBe(false);
    untouchedAround();
  });

  it('not recursive', async () => {
    expect(await handlers.get('vault:deleteFolder')!(null, { id: 'doomed' })).toMatchObject({ success: true });
    for (const d of ['in-doomed', 'in-sub', 'in-deeper']) expect([d, docFolder(d)]).toEqual([d, null]);
    untouchedAround();
  });
});
