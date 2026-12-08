import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

/**
 * What vault_delete_folder says it did (the orchestrator's report of 08/12): with recursive: true it answered "All
 * contents were also deleted" whatever happened, and without it "Documents were moved to root", silent about the
 * folders under it, which went with it.
 *
 * How it fails, written before the code:
 *  T1. recursive is not passed to Tars (`?recursive=true`).
 *  T2. A recursive delete's answer is not what Tars reports: how many folders went (the folder and those under it) and
 *      how many documents were deleted, with their attachments.
 *  T3. A delete without recursive does not say that the folders under it went too, how many documents were moved to
 *      the root, or that recursive: true deletes them instead; or it says documents were deleted.
 *  T4. Tars's answer does not say what it did (a Tars older than this server): the tool claims what it does not know.
 *
 * The tool as the server registers it; Tars is a fake recording each request and answering what each case says.
 */

type Answer = { content: Array<{ text: string }>; isError?: boolean };
let reply: Record<string, unknown> = {};
const calls: Array<{ method: string; path: string }> = [];

vi.mock('../../mcp-vault/src/utils/api.js', () => ({
  apiRequest: async (method: string, path: string) => {
    calls.push({ method, path });
    return reply;
  },
}));

let remove: (args: Record<string, unknown>) => Promise<Answer>;
beforeAll(async () => {
  const server = { tool(name: string, _d: unknown, _s: unknown, run: (args: Record<string, unknown>) => Promise<Answer>) { if (name === 'vault_delete_folder') remove = run; } };
  const { registerFolderTools } = await import('../../mcp-vault/src/tools/folders.js');
  registerFolderTools(server as never);
});
beforeEach(() => { calls.length = 0; });

async function answer(args: Record<string, unknown>, tars: Record<string, unknown>): Promise<string> {
  reply = tars;
  return (await remove(args)).content[0].text;
}

describe('vault_delete_folder says what Tars did', () => {
  it('T1, T2: recursive: the folders and documents deleted', async () => {
    const text = await answer({ folder_id: 'f1', recursive: true }, { success: true, recursive: true, folders: 3, documentsDeleted: 4, documentsMoved: 0 });
    expect(calls).toEqual([{ method: 'DELETE', path: '/api/vault/folders/f1?recursive=true' }]);
    expect(text).toContain('2 folders under it');
    expect(text).toContain('4 documents');
    expect(text).not.toMatch(/moved|All contents/);
  });

  it('T3: not recursive: the folders under it went too, the documents moved to the root, and how to delete them', async () => {
    const text = await answer({ folder_id: 'f1' }, { success: true, recursive: false, folders: 2, documentsDeleted: 0, documentsMoved: 1 });
    expect(calls).toEqual([{ method: 'DELETE', path: '/api/vault/folders/f1' }]);
    expect(text).toContain('1 folder under it');
    expect(text).toContain('1 document');
    expect(text).toContain('moved to the root');
    expect(text).toContain('recursive: true');
    expect(text).not.toMatch(/documents? (were|was) deleted|All contents/);
  });

  it('T3: an empty folder alone says so', async () => {
    const text = await answer({ folder_id: 'f1' }, { success: true, recursive: false, folders: 1, documentsDeleted: 0, documentsMoved: 0 });
    expect(text).toContain('no folder under it');
    expect(text).toContain('no document');
  });

  it('T4: an answer that does not say what Tars did claims nothing about the folder\'s contents', async () => {
    for (const recursive of [true, false]) {
      const text = await answer({ folder_id: 'f1', recursive }, { success: true });
      expect(text).toContain('Folder f1 deleted');
      expect(text, String(recursive)).not.toMatch(/All contents|moved|documents? (were|was) deleted/);
    }
  });
});
