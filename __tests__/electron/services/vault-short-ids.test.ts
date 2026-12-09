import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { initVaultDb, getVaultDb } from '../../../electron/services/vault-db';
import { registerVaultRoutes } from '../../../electron/services/api-routes/vault-routes';
import type { RouteApp, RouteContext, RouteRequest } from '../../../electron/services/api-routes/types';

/**
 * An id as the Vault's tools print it (the orchestrator's report of 08/12): vault_list_documents, vault_search and
 * vault_list_folders print an id's first 8 characters, and every call that takes an id answered "Document not found"
 * to them, or listed nothing: reading, updating, deleting a document, attaching to it, listing a folder, moving a
 * document into one, nesting a folder under one, deleting one. The API takes the whole id, or a prefix of 8
 * characters or more that starts one id only.
 *
 * How it fails, written before the code:
 *  V1. An 8-character id, as printed, is refused where its whole id is taken: reading, updating, deleting, attaching
 *      to a document; creating one in a folder, listing a folder, moving a document into one, nesting a folder under
 *      one, deleting one.
 *  V2. A prefix two documents or two folders share acts on one of them: it must be refused, naming each (its whole id
 *      and its title or name), and change nothing.
 *  V3. A prefix shorter than 8 characters is taken, even when one id starts with it: a slip of a character or two
 *      would read, change or delete another document. Below 8, only a whole id.
 *  V4. A prefix's `%` or `_` acts as a wildcard, so "________" names every document.
 *  V5. A whole id that also starts another id is refused as ambiguous: a whole id always names its own.
 *  V6. What is not there reads as done: a delete that deleted nothing says it did, a folder that does not exist lists
 *      as empty, and a move into one, a folder nested under one or a document created in one fails as a database
 *      error instead of saying the folder is not there.
 *
 * The real routes on the real database (initVaultDb, in the run's own HOME), called as the API server calls them.
 */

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
async function call(method: string, target: string, body: Record<string, unknown> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const url = new URL(target, 'http://127.0.0.1');
  for (const route of app.routes) {
    if (route.method !== method) continue;
    const m = typeof route.pattern === 'string' ? (route.pattern === url.pathname ? [url.pathname] : null) : url.pathname.match(route.pattern);
    if (!m) continue;
    let answer = { status: 0, json: {} as Record<string, unknown> };
    const req = { method, pathname: url.pathname, url, body, params: m[1] ? { id: m[1] } : {}, raw: {}, res: {} } as unknown as RouteRequest;
    await route.handler(req, (json: unknown, status = 200) => { answer = { status, json: json as Record<string, unknown> }; }, ctx);
    return answer;
  }
  throw new Error(`no route for ${method} ${url.pathname}`);
}

const DOC = 'a1b2c3d4-0000-4000-8000-000000000001';
const TWIN = 'a1b2c3d4-1111-4000-8000-000000000002';
const LONE = 'e5f6a7b8-0000-4000-8000-000000000003';
const FOLDER = 'f00dcafe-0000-4000-8000-000000000010';
const FOLDER_TWIN = 'f00dcafe-1111-4000-8000-000000000011';
const OTHER_FOLDER = 'beefbeef-0000-4000-8000-000000000012';
const NOW = '2026-12-08T12:00:00.000Z';

const db = () => getVaultDb();
const doc = (id: string) => db().prepare('SELECT * FROM documents WHERE id = ?').get(id) as { title: string; folder_id: string | null } | undefined;
const folder = (id: string) => db().prepare('SELECT * FROM folders WHERE id = ?').get(id) as { name: string; parent_id: string | null } | undefined;
function addFolder(id: string, name: string, parent: string | null = null) {
  db().prepare('INSERT INTO folders (id, name, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, name, parent, NOW, NOW);
}
function addDoc(id: string, title: string, folderId: string | null = null) {
  db().prepare('INSERT INTO documents (id, title, content, folder_id, author, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, title, 'body', folderId, 'test', '[]', NOW, NOW);
}

beforeAll(() => {
  initVaultDb();
  registerVaultRoutes(app, ctx);
});

beforeEach(() => {
  db().exec('DELETE FROM attachments; DELETE FROM documents; DELETE FROM folders;');
  addFolder(OTHER_FOLDER, 'Other');
  addFolder(FOLDER, 'Audits');
  addDoc(LONE, 'Lone report', FOLDER);
});

describe('V1: an id as the tools print it', () => {
  const short = LONE.slice(0, 8);
  const shortFolder = FOLDER.slice(0, 8);

  it('reads, updates and deletes a document', async () => {
    const read = await call('GET', `/api/vault/documents/${short}`);
    expect(read.status).toBe(200);
    expect((read.json.document as { id: string }).id).toBe(LONE);

    expect((await call('PUT', `/api/vault/documents/${short}`, { title: 'Renamed' })).status).toBe(200);
    expect(doc(LONE)?.title).toBe('Renamed');

    expect((await call('DELETE', `/api/vault/documents/${short}`)).status).toBe(200);
    expect(doc(LONE)).toBeUndefined();
  });

  it('attaches a file to a document', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-short-')), 'note.txt');
    fs.writeFileSync(file, 'x\n');
    const r = await call('POST', `/api/vault/documents/${short}/attach`, { file_path: file });
    expect(r.status).toBe(200);
    expect((r.json.attachment as { document_id: string }).document_id).toBe(LONE);
  });

  it('creates a document in a folder, lists a folder, moves a document into one', async () => {
    const created = await call('POST', '/api/vault/documents', { title: 'New', content: 'c', folder_id: shortFolder });
    expect(created.status).toBe(200);
    expect((created.json.document as { folder_id: string }).folder_id).toBe(FOLDER);

    const listed = await call('GET', `/api/vault/documents?folder_id=${shortFolder}`);
    expect(listed.status).toBe(200);
    expect((listed.json.documents as Array<{ id: string }>).map(d => d.id).sort()).toEqual([(created.json.document as { id: string }).id, LONE].sort());

    expect((await call('PUT', `/api/vault/documents/${LONE}`, { folder_id: OTHER_FOLDER.slice(0, 8) })).status).toBe(200);
    expect(doc(LONE)?.folder_id).toBe(OTHER_FOLDER);
    // Back to the root, as before.
    expect((await call('PUT', `/api/vault/documents/${LONE}`, { folder_id: null })).status).toBe(200);
    expect(doc(LONE)?.folder_id).toBeNull();
  });

  it('nests a folder under one, and deletes one', async () => {
    const nested = await call('POST', '/api/vault/folders', { name: 'Sub', parent_id: shortFolder });
    expect(nested.status).toBe(200);
    expect((nested.json.folder as { parent_id: string }).parent_id).toBe(FOLDER);

    expect((await call('DELETE', `/api/vault/folders/${OTHER_FOLDER.slice(0, 8)}`)).status).toBe(200);
    expect(folder(OTHER_FOLDER)).toBeUndefined();
  });
});

describe('V2: a prefix two share is refused, naming each, and changes nothing', () => {
  beforeEach(() => {
    addDoc(DOC, 'Report');
    addDoc(TWIN, 'Notes');
    addFolder(FOLDER_TWIN, 'Audits copy');
  });

  it('a document', async () => {
    const shared = DOC.slice(0, 8);
    for (const [method, body] of [['GET', {}], ['PUT', { title: 'Changed' }], ['DELETE', {}]] as const) {
      const r = await call(method, `/api/vault/documents/${shared}`, body);
      expect(r.status, method).toBe(409);
      for (const named of [DOC, 'Report', TWIN, 'Notes']) expect(String(r.json.error), `${method} names ${named}`).toContain(named);
    }
    expect([doc(DOC)?.title, doc(TWIN)?.title]).toEqual(['Report', 'Notes']);
    const attached = await call('POST', `/api/vault/documents/${shared}/attach`, { file_path: '/etc/hosts' });
    expect(attached.status).toBe(409);
  });

  it('a folder', async () => {
    const shared = FOLDER.slice(0, 8);
    const listed = await call('GET', `/api/vault/documents?folder_id=${shared}`);
    expect(listed.status).toBe(409);
    for (const named of [FOLDER, 'Audits', FOLDER_TWIN, 'Audits copy']) expect(String(listed.json.error)).toContain(named);
    expect((await call('PUT', `/api/vault/documents/${LONE}`, { folder_id: shared })).status).toBe(409);
    expect(doc(LONE)?.folder_id).toBe(FOLDER);
    expect((await call('POST', '/api/vault/folders', { name: 'Sub', parent_id: shared })).status).toBe(409);
    expect((await call('DELETE', `/api/vault/folders/${shared}`)).status).toBe(409);
    expect([folder(FOLDER)?.name, folder(FOLDER_TWIN)?.name]).toEqual(['Audits', 'Audits copy']);
  });
});

describe('V3, V4, V5: what a prefix is not', () => {
  it('V3: fewer than 8 characters name nothing, even one id\'s start', async () => {
    expect((await call('GET', `/api/vault/documents/${LONE.slice(0, 7)}`)).status).toBe(404);
    expect((await call('DELETE', `/api/vault/documents/${LONE.slice(0, 6)}`)).status).toBe(404);
    expect(doc(LONE)).toBeDefined();
  });

  it('V4: `%` and `_` are characters, not wildcards', async () => {
    for (const given of ['________', '%%%%%%%%', 'e5f6a7b_', 'e5f6%']) {
      expect((await call('GET', `/api/vault/documents/${given}`)).status, given).toBe(404);
    }
  });

  it('V5: a whole id names its own, even when it starts another', async () => {
    const whole = 'abcdefgh';
    addDoc(whole, 'Short id');
    addDoc(`${whole}-longer`, 'Longer id');
    const r = await call('GET', `/api/vault/documents/${whole}`);
    expect(r.status).toBe(200);
    expect((r.json.document as { title: string }).title).toBe('Short id');
  });
});

describe('V6: what is not there says so', () => {
  const missing = '99999999-0000-4000-8000-000000000099';

  it('a document', async () => {
    for (const method of ['GET', 'PUT', 'DELETE'] as const) {
      const r = await call(method, `/api/vault/documents/${missing}`, { title: 'x' });
      expect([method, r.status, r.json.error]).toEqual([method, 404, 'Document not found']);
    }
  });

  it('a folder: listed, moved into, nested under, created in, deleted', async () => {
    const answers = [
      await call('GET', `/api/vault/documents?folder_id=${missing}`),
      await call('PUT', `/api/vault/documents/${LONE}`, { folder_id: missing }),
      await call('POST', '/api/vault/folders', { name: 'Sub', parent_id: missing }),
      await call('POST', '/api/vault/documents', { title: 'New', folder_id: missing }),
      await call('DELETE', `/api/vault/folders/${missing}`),
    ];
    expect(answers.map(a => [a.status, a.json.error])).toEqual(Array(5).fill([404, 'Folder not found']));
    expect(doc(LONE)?.folder_id).toBe(FOLDER);
    expect((db().prepare('SELECT COUNT(*) AS n FROM folders').get() as { n: number }).n).toBe(2);
    expect((db().prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number }).n).toBe(1);
  });
});
