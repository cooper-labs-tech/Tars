import type Database from 'better-sqlite3';
import * as fs from 'fs';
import { unlinkRetryingSync } from '../platform/rename-replacing';

/** What deleting a folder did: the folders it took (the folder and every folder under it), and its documents' fate. */
export interface FolderDeletion {
  folders: number;
  documentsDeleted: number;
  documentsMoved: number;
}

/**
 * Deletes a Vault folder and every folder under it, the one way the window (vault:deleteFolder) and the API
 * (DELETE /api/vault/folders/:id) both do it. Recursive, their documents go too, with their attachment files (a file
 * that cannot be deleted is left, and the document goes either way: held-vault-attachments.test.ts); otherwise their
 * documents are moved to the root. Undefined when there is no such folder, and then nothing was changed: no document
 * names a folder that is not there.
 */
export function deleteVaultFolder(db: Database.Database, folderId: string, recursive: boolean): FolderDeletion | undefined {
  const tree: string[] = [];
  const walk = (id: string): void => {
    // A loop in the parents (a database edited by hand) ends the walk.
    if (tree.includes(id)) return;
    tree.push(id);
    for (const sub of db.prepare('SELECT id FROM folders WHERE parent_id = ?').all(id) as { id: string }[]) walk(sub.id);
  };
  walk(folderId);

  let documentsDeleted = 0;
  let documentsMoved = 0;
  for (const id of tree) {
    if (recursive) {
      const docs = db.prepare('SELECT id FROM documents WHERE folder_id = ?').all(id) as { id: string }[];
      for (const doc of docs) {
        const attachments = db.prepare('SELECT filepath FROM attachments WHERE document_id = ?').all(doc.id) as { filepath: string }[];
        for (const att of attachments) {
          try { if (fs.existsSync(att.filepath)) unlinkRetryingSync(att.filepath); } catch { /* the document goes either way */ }
        }
      }
      documentsDeleted += db.prepare('DELETE FROM documents WHERE folder_id = ?').run(id).changes;
    } else {
      documentsMoved += db.prepare('UPDATE documents SET folder_id = NULL WHERE folder_id = ?').run(id).changes;
    }
  }
  // The folders under it go with it (ON DELETE CASCADE).
  if (db.prepare('DELETE FROM folders WHERE id = ?').run(folderId).changes === 0) return undefined;
  return { folders: tree.length, documentsDeleted, documentsMoved };
}
