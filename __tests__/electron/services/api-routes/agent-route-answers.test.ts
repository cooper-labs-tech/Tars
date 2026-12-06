import { describe, it } from 'vitest';

/**
 * What the caller reads when the API cannot start an agent's session, or create one, for a cause that is not a
 * refusal of the request (electron/services/api-routes/agent-routes.ts): the local provider (Tasmania) that cannot be
 * asked, a command its provider cannot build, a role that cannot be read. The caller is an agent through mcp-orchestrator
 * (start_agent, send_message, create_agent), or an orchestrator that passes it on.
 *
 * How this can fail, written before the code:
 * 1. Tasmania cannot be asked, and the answer quotes the error: the local server's address and port, an errno;
 * 2. the provider cannot build the command, and the answer quotes the error: a path of Tars's own, an errno;
 * 3. a model name the provider refuses on purpose (a Refusal, the name the agent was given) loses its words;
 * 4. a role refused on purpose ("Invalid role: <what was asked>") loses its words, and a failure to read the role
 *    answers its own text;
 * 5. the status changed: 409 for Tasmania, 400 for the command and the role;
 * 6. the cause dropped or its code missing, or the error not in the log.
 *
 * The spawn is real down to node-pty, which records; Tasmania's client, the provider's command and the role's
 * reading throw what a test plants.
 */

describe('what the caller reads when the API cannot start or create an agent', () => {
  it.todo('Tasmania that cannot be asked, on each planted error: the sentence, the clause and code, 409, the log (1, 5, 6)');
  it.todo('a command that cannot be built, on each planted error: the sentence, the clause and code, 400, the log (2, 5, 6)');
  it.todo('3. a model name refused on purpose keeps its words, 400');
  it.todo('4. a role refused on purpose keeps its words, and one that cannot be read answers the sentence, 400');
});
