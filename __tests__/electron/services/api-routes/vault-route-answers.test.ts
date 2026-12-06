import { describe, it } from 'vitest';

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

describe('what an agent reads when a Vault route fails', () => {
  it.todo('each route, on each planted error: its own sentence, the clause and code when they fit, 500, the error in the log (1 to 5)');
  it.todo('6. keeps the answers given on purpose');
});
