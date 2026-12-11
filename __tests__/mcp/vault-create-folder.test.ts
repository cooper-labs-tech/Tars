import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

/**
 * Where vault_create_document files a document (the orchestrator's report of 08/12): Beta's orchestrator named
 * the folder "Audits", which a folder under Alpha's top folder carries, and the document landed in Alpha's.
 * The tool took the first folder of that name anywhere in the Vault, whatever its place.
 *
 * How it fails, written before the code:
 *  F1. A bare name only a folder below the top carries files the document there.
 *  F2. A bare name several folders carry, at the top or below, files into one of them: it must be refused, naming
 *      each by its path from the top and its whole id, with no folder made and no document written.
 *  F3. A path ("Beta/Audits") is taken as one name: a top folder called "Beta/Audits" is made, or the first
 *      "Audits" anywhere is used. Each of its folders must be found from the top, case and surrounding spaces aside.
 *  F4. A path's last folder, when missing, is not made under the one above it (or is made at the top); a path whose
 *      upper folder does not exist makes it, or files elsewhere: it must be refused, naming the folder not there.
 *  F5. Two sibling folders of one name on a path: one of them is used.
 *  F6. A folder's id, whole or the 8 characters vault_list_folders prints, is taken as a name and a new folder of
 *      that name is made.
 *  F7. A top folder's name, alone of its name, no longer finds it; a name no folder has no longer makes a top folder,
 *      as it always did.
 *  F8. A folder whose parents loop (a database edited by hand) hangs the tool while it names a path.
 *  F9. The answer names the folder as it was given, not where the document went.
 *
 * The tool itself, registered as the server registers it; Tars is a fake answering the folder list, a new folder
 * and a new document, and recording each request.
 */

interface Folder { id: string; name: string; parent_id: string | null }
type Answer = { content: Array<{ text: string }>; isError?: boolean };

let folders: Folder[] = [];
const calls: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
const NEW_FOLDER = '0e0e0e0e-0000-4000-8000-0000000000aa';

vi.mock('../../mcp-vault/src/utils/api.js', () => ({
  apiRequest: async (method: string, path: string, body?: Record<string, unknown>) => {
    calls.push({ method, path, ...(body ? { body } : {}) });
    if (method === 'GET' && path === '/api/vault/folders') return { folders };
    if (method === 'POST' && path === '/api/vault/folders') return { success: true, folder: { id: NEW_FOLDER, name: body?.name, parent_id: body?.parent_id ?? null } };
    if (method === 'POST' && path === '/api/vault/documents') return { success: true, document: { id: 'd0c0d0c0-0000-4000-8000-0000000000dd', title: body?.title } };
    throw new Error(`the fake has no answer for ${method} ${path}`);
  },
}));

let create: (args: Record<string, unknown>) => Promise<Answer>;
beforeAll(async () => {
  const server = { tool(name: string, _d: unknown, _s: unknown, run: (args: Record<string, unknown>) => Promise<Answer>) { if (name === 'vault_create_document') create = run; } };
  const { registerDocumentTools } = await import('../../mcp-vault/src/tools/documents.js');
  registerDocumentTools(server as never);
});

const ALPHA: Folder = { id: 'aaaa1111-0000-4000-8000-000000000001', name: 'Alpha', parent_id: null };
const ALPHA_AUDITS: Folder = { id: 'bbbb2222-0000-4000-8000-000000000002', name: 'Audits', parent_id: ALPHA.id };
const BETA: Folder = { id: 'cccc3333-0000-4000-8000-000000000003', name: 'Beta', parent_id: null };
const BETA_AUDITS: Folder = { id: 'dddd4444-0000-4000-8000-000000000004', name: 'Audits', parent_id: BETA.id };
const TOP_AUDITS: Folder = { id: 'eeee5555-0000-4000-8000-000000000005', name: 'Audits', parent_id: null };
const RESEARCH: Folder = { id: 'ffff6666-0000-4000-8000-000000000006', name: 'Research', parent_id: null };

/** Files a document into `folder`: the answer, the folder the document went to, and the folders made. */
async function file(folder: string) {
  calls.length = 0;
  const answer = await create({ title: 'Audit of the week', content: 'Body', folder });
  const written = calls.filter(c => c.method === 'POST' && c.path === '/api/vault/documents');
  return {
    text: answer.content[0].text,
    refused: answer.isError === true,
    into: written.length ? written[0].body?.folder_id : undefined,
    written: written.length,
    made: calls.filter(c => c.method === 'POST' && c.path === '/api/vault/folders').map(c => c.body),
  };
}

beforeEach(() => { folders = [ALPHA, ALPHA_AUDITS, BETA, RESEARCH]; });

describe('a bare name', () => {
  it('F1: one only a folder below the top carries is refused, naming it by its path and id', async () => {
    const r = await file('Audits');
    expect(r.refused).toBe(true);
    expect(r.text).toContain('Alpha/Audits');
    expect(r.text).toContain(ALPHA_AUDITS.id);
    expect([r.written, r.made]).toEqual([0, []]);
  });

  it('F2: one several folders carry is refused, naming each', async () => {
    folders.push(BETA_AUDITS, TOP_AUDITS);
    const r = await file('audits');
    expect(r.refused).toBe(true);
    for (const named of ['Alpha/Audits', ALPHA_AUDITS.id, 'Beta/Audits', BETA_AUDITS.id, TOP_AUDITS.id]) expect(r.text).toContain(named);
    expect([r.written, r.made]).toEqual([0, []]);
  });

  it('F7: a top folder alone of its name is found, case and spaces aside; a name no folder has makes a top folder', async () => {
    expect((await file(' research ')).into).toBe(RESEARCH.id);
    const fresh = await file('Brand new');
    expect(fresh.made).toEqual([{ name: 'Brand new' }]);
    expect(fresh.into).toBe(NEW_FOLDER);
  });
});

describe('a path from the top', () => {
  it('F3: finds each folder from the top, case and spaces aside', async () => {
    folders.push(BETA_AUDITS, TOP_AUDITS);
    for (const given of ['Beta/Audits', ' beta / AUDITS ', 'Beta/Audits/']) {
      const r = await file(given);
      expect([given, r.into, r.made]).toEqual([given, BETA_AUDITS.id, []]);
    }
  });

  it('F4: makes its last folder under the one above; refuses an upper folder that is not there', async () => {
    const r = await file('Beta/Audits');
    expect(r.made).toEqual([{ name: 'Audits', parent_id: BETA.id }]);
    expect(r.into).toBe(NEW_FOLDER);

    const typo = await file('Btea/Audits');
    expect(typo.refused).toBe(true);
    expect(typo.text).toContain('Btea');
    expect([typo.written, typo.made]).toEqual([0, []]);
  });

  it('F5: two sibling folders of one name on it are refused, naming each', async () => {
    const twin: Folder = { id: 'cccc9999-0000-4000-8000-000000000009', name: 'beta', parent_id: null };
    folders.push(twin);
    const r = await file('Beta/Audits');
    expect(r.refused).toBe(true);
    for (const id of [BETA.id, twin.id]) expect(r.text).toContain(id);
    expect([r.written, r.made]).toEqual([0, []]);
  });
});

describe('an id', () => {
  it('F6, F9: whole or its 8 printed characters, it files there and the answer says where', async () => {
    for (const given of [ALPHA_AUDITS.id, ALPHA_AUDITS.id.slice(0, 8)]) {
      const r = await file(given);
      expect([given, r.into, r.made]).toEqual([given, ALPHA_AUDITS.id, []]);
      expect(r.text).toContain('Folder: Alpha/Audits');
    }
  });
});

it('F8: a loop in the parents still ends, and the name is refused', async () => {
  const a: Folder = { id: '11111111-0000-4000-8000-0000000000a1', name: 'Audits', parent_id: '22222222-0000-4000-8000-0000000000a2' };
  const b: Folder = { id: '22222222-0000-4000-8000-0000000000a2', name: 'Loop', parent_id: a.id };
  folders.push(a, b);
  const r = await file('Audits');
  expect(r.refused).toBe(true);
  expect(r.text).toContain(a.id);
});
