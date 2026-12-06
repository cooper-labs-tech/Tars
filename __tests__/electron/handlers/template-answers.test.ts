import { describe, it } from 'vitest';

/**
 * What the template pages read when a template or team template call fails (electron/handlers/template-handlers.ts,
 * team-template-handlers.ts): template:list, create, update, delete, export, import, duplicate, and
 * teamTemplate:list, create, delete.
 *
 * Each reads and writes its store under ~/.tars. What fs throws there names the store's path, under the home, and
 * an errno; the page shows the answer's `error` as it is.
 *
 * How this can fail, written before the code:
 * 1. a channel answers with fs's message: the home's path and the errno reach the page;
 * 2. the cause dropped: the page says it failed and not why, when Tars can say it (the system did not allow it,
 *    the disk is full), or the code the window can act on is missing from the answer;
 * 3. a cause Tars has no words for said in fs's words rather than not at all;
 * 4. the error not in the log: nobody can find what happened;
 * 5. a list that fails takes the built-ins with it: the page has nothing to show;
 * 6. over-correction: the role a team member asks for, refused by agent-role.ts in a sentence of Tars's (a
 *    Refusal), swallowed into the channel's own sentence.
 */

describe('what the template pages read when a call fails', () => {
  it.todo('1. each channel answers with its own sentence, never fs\'s words');
  it.todo('2. with the cause\'s clause and code when Tars can name it');
  it.todo('3. and no clause when it cannot');
  it.todo('4. and the error in the log');
  it.todo('5. a list that fails still lists the built-ins');
  it.todo('6. the role\'s refusal passes word for word');
});
