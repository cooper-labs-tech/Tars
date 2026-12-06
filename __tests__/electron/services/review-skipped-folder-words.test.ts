import { describe, it } from 'vitest';

/**
 * What the Review page reads when the scan of a project cannot open one of its folders
 * (electron/services/review-repositories.ts, scanProject's skipped list). RepositoryColumn shows each one as
 * "Could not open <folder>: <why>. It was skipped; ...".
 *
 * How this can fail, written before the code:
 * 1. the why is an errno code (EMFILE, ELOOP) or the error's whole message, a path under the home included;
 * 2. a cause Tars has words for (the system refusing, a folder gone during the scan) is said in other words than
 *    the rest of Tars says it;
 * 3. a cause Tars has no words for leaves the why empty, or not a clause the page's sentence can end on;
 * 4. the error is not in the log;
 * 5. the folder is not named, or the rest of the scan stops at it.
 */

describe('what the Review page reads for a folder the scan could not open', () => {
  it.todo('1, 2, 4, 5. a cause Tars has words for: the folder, its words, the rest listed, the error in the log');
  it.todo('1, 3, 4. a cause Tars has no words for: the folder, a clause of Tars\'s, the error in the log');
});
