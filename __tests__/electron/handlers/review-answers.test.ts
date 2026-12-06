import { describe, it } from 'vitest';

/**
 * What the Review page reads when a scan of a project's repositories, or a search across them, fails
 * (electron/handlers/review-handlers.ts): the `done` event of review:repositories and of review:search.
 *
 * A scan reads folders and runs git in each repository it finds: what fails names a folder under the home, an errno,
 * git's command line and its lines. The page shows the event's `error` as it is.
 *
 * How this can fail, written before the code:
 * 1. the event carries the error's own message: a path, an errno, git's command line reach the page;
 * 2. the cause dropped, or its code missing from the event;
 * 3. a cause Tars has no words for said in the error's words rather than not at all;
 * 4. the error not in the log;
 * 5. the event that ends the scan or the search not sent, or sent under another id: the page waits for an end that
 *    never comes;
 * 6. over-correction: the answers given on purpose (a project Tars does not know, nothing to search for) changed.
 */

describe('what the Review page reads when a scan or a search fails', () => {
  it.todo('1. the done event carries the channel\'s own sentence, never the error\'s words');
  it.todo('2. with the cause\'s clause and code when Tars can name it');
  it.todo('3. and no clause when it cannot');
  it.todo('4. and the error in the log');
  it.todo('5. the done event is sent under the answered id');
  it.todo('6. the answers given on purpose stay');
});
