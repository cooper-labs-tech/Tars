import { describe, it } from 'vitest';

/**
 * What the Memory page reads when Tars cannot add or remove an Obsidian vault, or save a note in one
 * (electron/handlers/obsidian-handlers.ts): obsidian:addVault, writeFile and removeVault.
 *
 * How this can fail, written before the code:
 * 1. a channel answers with the error's own message: the note's path under the home and an errno, or the text around
 *    a broken setting quoted by JSON.parse, reach the page;
 * 2. the cause dropped, or its code missing;
 * 3. a cause Tars has no words for said in the error's words rather than not at all;
 * 4. the error not in the log;
 * 5. over-correction: the answers given on purpose (a vault not registered, a file outside the vault) changed.
 */

describe('what the Memory page reads when an Obsidian call fails', () => {
  it.todo('1. each channel answers with its own sentence, never the error\'s words');
  it.todo('2. with the cause\'s clause and code when Tars can name it');
  it.todo('3. and no clause when it cannot');
  it.todo('4. and the error in the log');
  it.todo('5. the answers given on purpose stay');
});
