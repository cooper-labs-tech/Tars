import { describe, it } from 'vitest';

/**
 * The Memory page's answers when a file of Claude Code's memory cannot be saved, created or deleted
 * (services/memory-service.ts), or the projects cannot be listed (handlers/memory-handlers.ts): Tars's sentence with
 * the cause in words (answerError, utils/answer-error.ts), never the error's own text, and the error in the log.
 *
 * How it fails, written before the code (batch 8 of the raw errors, 2026-12-07):
 * 1. A save the system refuses (a file made read-only) answers Node's message: its code and the file's absolute
 *    path, the home folder and so the account's name included, which the Memory page shows.
 * 2. A creation that fails (its memory folder cannot be made under a file) answers the same.
 * 3. A deletion that fails (the file gone meanwhile; on Windows, a file still held open after the wait, whose words
 *    name its full path) answers the same.
 * 4. The listing that fails answers its error's text. Planted in memory-handlers.test.ts, which stands in for the
 *    service.
 * 5. Over-correction: the cause Tars can name is lost (the system refused it, it was not found), the error is not
 *    logged, or Tars's own refusals lose their words (a path outside the projects folder, a name with a separator, a
 *    file that exists, MEMORY.md).
 *
 * Planted: the real service, in the suite's own home (setup/home-isolation.ts), on files made to fail.
 */

describe('a memory file that cannot be saved, created or deleted', () => {
  it.todo('1. a save the system refuses: the sentence and the cause in words, no path, the error logged');
  it.todo('2. a creation whose folder cannot be made: the sentence and the cause in words, no path, the error logged');
  it.todo('3. a deletion of a file gone meanwhile: the sentence and the cause in words, no path, the error logged');
  it.todo("5. Tars's own refusals keep their words");
});
