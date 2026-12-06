import { describe, it } from 'vitest';

/**
 * What the Chat page reads when one of the bus's calls fails (electron/handlers/bus-handlers.ts):
 * bus:listRooms, getRoom, postMessage, stageFiles, sendNow, stopThread, releaseNotSent and setMembers.
 *
 * What the stores behind them can throw names what the page must never show: fs's errors name a path under the
 * home and an errno, JSON.parse's quote the text around the place it broke (a key and its value with it), and
 * anything else says what it says. The page shows the answer's `error` as it is.
 *
 * How this can fail, written before the code:
 * 1. a channel answers with the error's own message: a path, an errno, a quoted key and value reach the page;
 * 2. the cause dropped: the page says it failed and not why, when Tars can say it (the system did not allow it,
 *    what it read was not valid), or the code the window can act on is missing from the answer;
 * 3. the error not in the log: nobody can find what happened;
 * 4. a file staged for a room that the system will not write is named with the error's words after it
 *    (bus-files.ts), the path of the staging folder with them;
 * 5. over-correction: a sentence Tars means, thrown by what a channel calls (a Refusal), swallowed into the
 *    channel's own sentence; or the answers a channel returns on purpose (Room not found, the global room is the
 *    super chat) changed.
 */

describe('what the Chat page reads when a bus call fails', () => {
  it.todo('1. each channel answers with its own sentence, never the error\'s words');
  it.todo('2. with the cause\'s clause and code when Tars can name it');
  it.todo('3. and the error in the log');
  it.todo('4. a file the system will not stage is named with Tars\'s sentence');
  it.todo('5. a Refusal passes word for word, and the answers given on purpose are unchanged');
});
