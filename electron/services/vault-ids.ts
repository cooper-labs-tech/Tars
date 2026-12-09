import type Database from 'better-sqlite3';

/** The fewest characters of an id the Vault takes for the whole: the 8 its tools print (mcp-vault). */
export const SHORT_ID_LENGTH = 8;

export type VaultIdLookup = { id: string } | { status: 404 | 409; error: string };

const KINDS = {
  document: { table: 'documents', label: 'title', missing: 'Document not found', plural: 'documents' },
  folder: { table: 'folders', label: 'name', missing: 'Folder not found', plural: 'folders' },
} as const;

/** How many of the ids a prefix starts a refusal names. */
const NAMED = 10;

/**
 * The document or folder an id names: its whole id, or a prefix of SHORT_ID_LENGTH characters or more that starts
 * one id only. A prefix several ids start is refused, naming each with its title or name; below SHORT_ID_LENGTH only
 * a whole id is taken, so a slip of a character or two names nothing rather than another document. The prefix is
 * compared character for character (substr), never as a LIKE pattern.
 */
export function resolveVaultId(db: Database.Database, kind: keyof typeof KINDS, given: string): VaultIdLookup {
  const k = KINDS[kind];
  if (db.prepare(`SELECT id FROM ${k.table} WHERE id = ?`).get(given)) return { id: given };
  if (given.length < SHORT_ID_LENGTH) return { status: 404, error: k.missing };
  const rows = db.prepare(`SELECT id, ${k.label} AS label FROM ${k.table} WHERE substr(id, 1, ?) = ? ORDER BY id LIMIT ?`)
    .all(given.length, given, NAMED + 1) as Array<{ id: string; label: string }>;
  if (rows.length === 1) return { id: rows[0].id };
  if (rows.length === 0) return { status: 404, error: k.missing };
  const named = rows.slice(0, NAMED).map(r => `${r.id} (${r.label})`).join(', ');
  const count = rows.length > NAMED ? `More than ${NAMED}` : String(rows.length);
  return { status: 409, error: `${count} ${k.plural} have an id starting "${given}": ${named}. Give more of the id.` };
}
