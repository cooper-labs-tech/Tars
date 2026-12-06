import { describe, it } from 'vitest';

/**
 * What the code panel, the Brain, the Review page and Settings' folders no agent owns read when a call of
 * ipc-handlers.ts fails: fs:read-text-file, fs:write-text-file, review:diff, review:repo, review:file and
 * system:removeOrphanFolders.
 *
 * What these calls reach can throw what a page must never show: fs's errors name the file's path under the home and
 * an errno, git's carry its command line, the repository's path and its own lines, and anything else says what it
 * says. The pages show the answer's `error` as it is.
 *
 * How this can fail, written before the code:
 * 1. a channel answers with the error's own message: a path, an errno, git's command line and lines reach the page;
 * 2. the cause dropped: the page says it failed and not why, when Tars can say it (the system did not allow it, the
 *    program is not installed), or the code the window can act on is missing from the answer;
 * 3. a cause Tars has no words for (git's exit status) said in git's words rather than not at all;
 * 4. the error not in the log: nobody can find what happened;
 * 5. over-correction: a sentence Tars means, thrown by what a channel calls (a Refusal: git-review's "not a git
 *    repository", a removal already under way), swallowed into the channel's own sentence; or the answers a channel
 *    gives on purpose (a path outside the allowed roots, a write that is not an instruction file, a repository Tars
 *    did not find, a list that is not the one the window showed) changed.
 */

describe('what the file, Review and folder pages read when a call fails', () => {
  it.todo('1. each channel answers with its own sentence, never the error\'s words');
  it.todo('2. with the cause\'s clause and code when Tars can name it');
  it.todo('3. and no clause when it cannot');
  it.todo('4. and the error in the log');
  it.todo('5. a sentence Tars means passes word for word, and the answers given on purpose stay');
});
