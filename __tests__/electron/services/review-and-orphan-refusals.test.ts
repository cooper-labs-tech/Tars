import { describe, it } from 'vitest';

/**
 * The sentences git-review.ts and orphan-folders.ts mean, thrown so that the channels answering them pass them word
 * for word (a Refusal, utils/answer-error.ts), where a machine's error gets the channel's own sentence.
 *
 * How this can fail, written before the code:
 * 1. a sentence of theirs thrown as a plain error: the channel then answers its own sentence instead, and the Review
 *    page loses "not a git repository", "invalid path" or "invalid base branch", Settings loses "a removal is already
 *    under way";
 * 2. its words changed on the way: the Review page and the tests of git-review read them as they are.
 */

describe('what git-review and the folder removal mean, thrown as Refusals', () => {
  it.todo('1. each deliberate sentence is a Refusal');
  it.todo('2. with its words unchanged');
});
