import { describe, it } from 'vitest';

/**
 * A file of the Obsidian vault Tars could not read (obsidian:read-file, readVaultFile).
 *
 * How it fails, written before the code (batch 9, 2026-12-07):
 * 1. The answer is the error's own text: Node's message, with the file's path (so the home folder) and an errno. It
 *    must be Tars's sentence, with the cause in words when one fits and its code, and the error must reach the log.
 * 2. Tars's own refusals change: no vault configured, and a path outside the vault, keep their words.
 */
describe('reading a file of the Obsidian vault', () => {
  it.todo('1. a file that is gone: the sentence and the cause, nothing of the error, the error in the log');
  it.todo('2. no vault, and a path outside it: their words, as before');
});
