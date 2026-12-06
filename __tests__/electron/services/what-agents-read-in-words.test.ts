import { describe, it } from 'vitest';

/**
 * What agents read when a memory backend, the loopback or a project's folder fails: the cause in Tars's words
 * (answerError, electron/utils/answer-error.ts), never the error's text, and the error in the log.
 *
 * How it fails, written before the code:
 * 1. A memory backend over MCP (services/mcp-http-client.ts) that refuses a call with a JSON-RPC error: its message,
 *    the server's own text (a path of the server's, a token it echoes), reaches the probe's error, an agent's
 *    memory_search and memory_write, and the Brain page, where Tars's sentence must stand and the server's text go to
 *    the log. Or, over-corrected, Tars's own sentences are lost: a refused token keeps "not authorised (check the
 *    token)", a body that does not parse keeps "unreadable response", a tool that fails names the tool.
 * 2. A backend that answers a failure status: the status's number is all it says, where answerStatus has words for
 *    it, and the body (which can echo a key) is read nowhere. The body must reach the log only.
 * 3. A backend that cannot be reached (nothing listens, or no answer in time): fetch's error text (`fetch failed`,
 *    `connect ECONNREFUSED 127.0.0.1:port`, `The operation was aborted due to timeout`) reaches the probe, the search
 *    and the write, where each must say what Tars could not do and the cause in words.
 * 4. A note written into an Obsidian vault, or into a project's own memory, that fails on the file system: the fs
 *    error's message (the vault's path, the home's) reaches the agent, where the cause in words must.
 * 5. The super chat handing a message to an agent over the loopback (services/overseer-gate.ts) when nothing answers
 *    there: the socket error's text (`connect ECONNREFUSED 127.0.0.1:31415`) reaches the Chat's action card and the
 *    Hermes prompt, where the cause in words must. Or, over-corrected, the local API's own refusal (its `error`,
 *    already Tars's words) is lost.
 * 6. A project's folder Tars cannot make (utils/project-files.ts, ensureProjectFiles): the why that an agent's
 *    identity and tars_guide write into its prompt holds the folder's full path and the fs error's message, where it
 *    must be a clause in words, with no path, that fits the parentheses it is written into.
 *
 * Planted: an MCP server on the loopback, which answers each case as it is told to; fs failing at one path with an
 * error naming a file under ~/.tars-private; the local API's port with nothing listening on it.
 */

describe('a memory backend over MCP', () => {
  it.todo('1. a JSON-RPC error: Tars\'s sentence, the server\'s text in the log only');
  it.todo('1. Tars\'s own sentences kept: a refused token, a body that does not parse, a tool that fails');
  it.todo('2. a failure status: its words, the body in the log only');
  it.todo('3. nothing listening: what Tars could not do, and the cause in words');
});

describe('a note written on the file system', () => {
  it.todo('4. an Obsidian vault, and a project\'s memory: the cause in words, no path');
});

describe('a message handed to an agent over the loopback', () => {
  it.todo('5. nothing listening: the cause in words');
  it.todo('5. the local API\'s own refusal, as it says it');
});

describe('a project\'s folder that cannot be made', () => {
  it.todo('6. the why is a clause in words, with no path');
});
