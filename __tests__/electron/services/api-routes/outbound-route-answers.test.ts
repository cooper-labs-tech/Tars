import { describe, it } from 'vitest';

/**
 * What an agent reads when a call Tars makes outward for it fails (electron/services/api-routes/integration-routes.ts,
 * mcp-routes.ts, slack-routes.ts): mcp-x's post, reply and delete, mcp-socialdata's reads, a shared MCP server reached
 * through Tars, and send_slack. Each tool answers with the route's `error`, and an orchestrator can pass it on.
 *
 * How this can fail, written before the code:
 * 1. a route answers with the error's own text: a host, an address and its port, a socket's or a library's words;
 * 2. the cause dropped (the server could not be reached, it took too long to answer), or its code missing;
 * 3. the error not in the log;
 * 4. the status changed: 502 for X, SocialData and a shared MCP server, 500 for Slack;
 * 5. the deadline's words lost: a host that does not answer in time still reads "<service> API request failed: no
 *    answer within <n> s", the words every MCP server here has for it (mcp-deadlines.test.ts);
 * 6. Slack's own words reach the agent (a platform error's "An API error occurred: ..."), or its network cause, which
 *    Slack's client keeps in `original`, is not named;
 * 7. over-correction: the refusals given on purpose (posting off, a call Tars does not make, keys missing, a message
 *    required, a server Tars does not share) changed.
 *
 * The network is stood in for: http and https hand back a request that fails as a test plants, and Slack's client
 * rejects what it plants. Nothing leaves the process.
 */

describe('what an agent reads when a call Tars makes outward fails', () => {
  it.todo('X, SocialData and a shared MCP server, on each planted error: the sentence, the clause and code, the status, the log (1 to 4)');
  it.todo('5. a host that does not answer in time keeps its words');
  it.todo('Slack, on each planted error: the sentence, the clause and code, 500, the log (1 to 4, 6)');
  it.todo('7. keeps the refusals given on purpose');
});
