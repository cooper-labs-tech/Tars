import { describe, it } from 'vitest';

/**
 * Three places where Tars catches an error nobody needs the text of: each says its cause in Tars's words
 * (answerError, electron/utils/answer-error.ts), or keeps nothing of it, and logs the error whole.
 *
 * How it fails, written before the code:
 * 1. A launch that throws while Tars resumes the agents a stop cut short (services/crash-resume.ts): the outcome's
 *    reason and the resume's log line carry the error's text, a path or a code, rather than its cause in words. Or,
 *    over-corrected, a full machine's sentence (NoTerminalLeft) is lost, or a launch that answers its own failure
 *    loses its words (crash-resume.test.ts 11 keeps that one).
 * 2. An update that throws (services/cli-updater.ts): the pass's result and cli-updates.log, which sits under ~/.tars
 *    where every agent can read it, carry the error's text. Or the throw ends the pass before the next CLI.
 * 3. Notes that could not be moved out of a project's folder (utils/project-files.ts, moveNotesOut): its answer
 *    carries the fs error's text, which nobody reads and the log has already. Or, over-corrected, the answer no
 *    longer names the folder it left where it was.
 */

describe('a thrown error nobody needs the text of', () => {
  it.todo('1. a launch that throws while resuming: the reason and the log line say its cause in words');
  it.todo("1. a full machine's sentence stays the reason, word for word");
  it.todo('2. an update that throws: the result and cli-updates.log say its cause in words, and the pass goes on');
  it.todo('3. notes that could not be moved: the answer names the folder left, and nothing of the error');
});
