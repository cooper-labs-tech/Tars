import { describe, it } from 'vitest';

/**
 * What the local API's state says went wrong when it cannot listen (electron/services/api-server.ts,
 * getApiServerState().lastError): the port held by another process while it retries and once it gives up, and any
 * other failure to bind.
 *
 * How this can fail, written before the code:
 * 1. lastError holds the bind error's own text: an errno, the address and the port as Node words them;
 * 2. a failure other than a port in use (the system refusing the bind) holds its text, drops its cause, or is not
 *    logged;
 * 3. the phases change: retrying while the port is held, failed once Tars gives up or the bind is refused.
 *
 * The server is the real one, on a port of its own; a bind the system refuses is planted on the server it creates.
 */

describe('what the local API says when it cannot listen', () => {
  it.todo('1, 3. a port held by another process: the sentence while it retries and once it gives up');
  it.todo('2, 3. a bind refused for another cause: the sentence with its clause, failed, the error in the log');
});
