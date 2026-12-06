import { describe, it } from 'vitest';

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
 */

describe('what the Vault page reads when a call fails', () => {
  it.todo('1. each channel answers with its own sentence, never the error\'s words');
  it.todo('2. with the cause\'s clause and code when Tars can name it');
  it.todo('3. the store\'s note to a developer is not shown');
  it.todo('4. and the error in the log');
  it.todo('5. a list that fails answers its empty list with the sentence');
  it.todo('6. the answers given on purpose stay');
});
