import { describe, it } from 'vitest';

/**
 * What an agent reads when the memory routes or the heavy-run slot's ask fail (electron/services/api-routes/
 * memory-routes.ts, heavy-slot-routes.ts). mcp-memory answers with the route's `error`; tars-slot and heavy_slot_take
 * print the slot's; an orchestrator can pass either on to Telegram.
 *
 * How this can fail, written before the code:
 * 1. the memory search, the sources' status or an observation written answers the error's own text: a path under the
 *    home and an errno, a source's host and port;
 * 2. the cause dropped (the system did not allow it, the server could not be reached), or its code missing;
 * 3. the error not in the log;
 * 4. the answer's shape or status changed: a failed search still answers 200 with no hits and the project's error in
 *    its list, the status 500 with no sources, an observation 500 with success false;
 * 5. a failure of the slot's ask (the process table unreadable: a command line and its exit status) reaches the agent,
 *    or answers another status than 403;
 * 6. the slot's refusals lose their words: no terminal to hold the lease under, a process of Tars's own, a process not
 *    under the agent's terminal, the slot not running;
 * 7. the slot throws those refusals as a machine's errors, so nothing downstream can tell them from one.
 *
 * memory-hub, the slot and the ledger's write are stood in for: each throws what a test plants, at the call a route
 * makes. The slot's refusals are read from the real HeavySlot and the real runtime.
 */

describe('what an agent reads when a memory route fails', () => {
  it.todo('the search, the status and an observation, on each planted error: the sentence, the clause and code, the shape and status, the log (1 to 4)');
});

describe('what an agent reads when its ask for the heavy-run slot fails', () => {
  it.todo('5. a failure of the slot: its sentence, 403, the error in the log');
  it.todo('6. a refusal of the slot: its words as they are, 403');
  it.todo('7. the slot and its runtime refuse with a Refusal, in the same words');
});
