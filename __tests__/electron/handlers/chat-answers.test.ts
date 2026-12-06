import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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
 *    super chat) changed;
 * 6. a staging folder that is not a plain folder (a link) named by its absolute path, under the home, rather than
 *    in Tars's words, or its path lost from the log.
 *
 * The stores are stood in for: each throws what a test plants, at the call the channel makes, and answers
 * plainly otherwise. The staging of files (4) runs the real bus-files.ts on the test's home.
 */

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<Record<string, unknown>>>(),
  fail: { at: '', err: null as unknown },
}));
/** Throws what the test planted, when the channel reaches this call. */
const failAt = (name: string) => {
  if (h.fail.at === name) throw h.fail.err;
};

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<Record<string, unknown>>) => { h.handlers.set(channel, fn); } },
}));
vi.mock('../../../electron/core/agent-manager', () => ({ agents: new Map([['a1', { id: 'a1', name: 'Dune' }]]) }));
vi.mock('../../../electron/services/overseer', () => ({ getOverseerHistory: () => [] }));
vi.mock('../../../electron/services/agent-watch', () => ({
  setBusDeliveredHook: () => {}, setBusDroppedHook: () => {}, setBusHeldHook: () => {},
}));
vi.mock('../../../electron/services/bus-store', () => {
  const room = { id: 'r1', kind: 'project', memberIds: ['a1'] };
  const globalRoom = { id: 'global', kind: 'global', memberIds: [] };
  const thread = { id: 't1', roomId: 'r1' };
  return {
    GLOBAL_ROOM_ID: 'global',
    loadBus: () => {},
    setGlobalHistoryReader: () => {},
    listRooms: () => { failAt('listRooms'); return [globalRoom, room]; },
    getRoomSnapshot: () => { failAt('getRoomSnapshot'); return { room, members: [], threads: [], messages: [], deliveries: [] }; },
    appendMessage: () => { failAt('appendMessage'); return { message: { id: 'm1' }, thread }; },
    closeThread: () => { failAt('closeThread'); return thread; },
    latestThreadOf: () => undefined,
    setMembers: () => { failAt('setMembers'); return { room, superseded: undefined }; },
  };
});
vi.mock('../../../electron/services/bus-delivery', () => ({
  announceDelivered: () => {}, announceDropped: () => {}, announceHeld: () => {}, announceSystem: () => {},
  broadcastPublication: () => {}, closeAndAnnounce: () => 0, fanOutDeliveries: () => [],
  releaseNotSent: async () => { failAt('releaseNotSent'); return { released: [] }; },
  sendNow: async () => { failAt('sendNow'); return { success: true, interrupted: false }; },
}));
vi.mock('../../../electron/services/bus-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/services/bus-files')>();
  return {
    ...actual,
    stageFiles: (...args: Parameters<typeof actual.stageFiles>) => { failAt('stageFiles'); return actual.stageFiles(...args); },
    stagedFor: () => ({ attachments: [] }),
    forgetStaged: () => {},
  };
});

import { registerBusHandlers } from '../../../electron/handlers/bus-handlers';
import { busFilesDir, stageFiles } from '../../../electron/services/bus-files';
import { Refusal } from '../../../electron/utils/answer-error';

const call = (channel: string, ...args: unknown[]) => {
  const fn = h.handlers.get(channel);
  if (!fn) throw new Error(`${channel} is not registered`);
  return fn({}, ...args);
};

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.handlers.clear();
  h.fail.at = '';
  h.fail.err = null;
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  registerBusHandlers();
});
afterEach(() => {
  errored.mockRestore();
  warned.mockRestore();
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(os.homedir());
  for (const p of planted) expect(text).not.toContain(p);
}

const HOME = os.homedir();
const STORE = path.join(HOME, '.tars', 'bus', 'rooms.json');
/** What a store can throw: [what, the error, the clause Tars adds, its code, words of it the page must not show]. */
const CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${STORE}'`), { code: 'EACCES', errno: -13, syscall: 'open', path: STORE }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'rooms.json']],
  ['a JSON snippet with a key and its value',
    () => new SyntaxError('Unexpected token \'p\', ..."apiKey":"sk-planted-0042"... is not valid JSON'),
    ': what it read was not valid', 'malformed', ['apiKey', 'sk-planted-0042', 'Unexpected token']],
  ['a path under the home, and no cause Tars can name',
    () => new Error(`could not rename ${STORE}.tmp over ${STORE}`),
    '', undefined, ['rename', 'rooms.json']],
];

/** Each channel: [channel, its arguments, the call it fails at, Tars's sentence, the rest of its answer]. */
const CHANNELS: Array<[string, unknown[], string, string, Record<string, unknown>]> = [
  ['bus:listRooms', [], 'listRooms', 'Tars could not read the rooms.', { rooms: [] }],
  ['bus:getRoom', ['r1'], 'getRoomSnapshot', 'Tars could not read this room.', { success: false }],
  ['bus:postMessage', [{ roomId: 'r1', text: 'hello' }], 'appendMessage', 'Tars could not post the message.', { success: false }],
  ['bus:stageFiles', [{ roomId: 'r1', files: [] }], 'stageFiles', 'Tars could not stage the files.', { success: false, attachments: [] }],
  ['bus:sendNow', [{ roomId: 'r1', agentId: 'a1', text: 'now' }], 'sendNow', 'Tars could not send the message.', { success: false, interrupted: false }],
  ['bus:stopThread', ['t1'], 'closeThread', 'Tars could not stop the conversation.', { success: false }],
  ['bus:releaseNotSent', ['a1'], 'releaseNotSent', 'Tars could not send the held messages.', { success: false }],
  ['bus:setMembers', ['r1', ['a1']], 'setMembers', 'Tars could not change the members.', { success: false }],
];

const CASES = CHANNELS.flatMap(([channel, args, at, sentence, rest]) =>
  CARRIERS.map(([what, planted, clause, code, words]) => [channel, what, args, at, sentence, rest, planted, clause, code, words] as const));

describe('what the Chat page reads when a bus call fails', () => {
  it.each(CASES)('%s, on %s: its own sentence, the clause and code when they fit, the error in the log',
    async (channel, _what, args, at, sentence, rest, planted, clause, code, words) => {
      const err = planted();
      h.fail = { at, err };
      const answer = await call(channel, ...args);
      expect(answer).toEqual({ ...rest, error: `${sentence.replace(/\.$/, '')}${clause}.`, ...(code ? { code } : {}) });
      holdsNone(answer.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it('5. passes a sentence Tars means word for word, and keeps the answers given on purpose', async () => {
    h.fail = { at: 'sendNow', err: new Refusal('Tars is quitting: no new message is sent.') };
    expect(await call('bus:sendNow', { roomId: 'r1', agentId: 'a1', text: 'now' }))
      .toEqual({ success: false, interrupted: false, error: 'Tars is quitting: no new message is sent.' });
    h.fail = { at: '', err: null };
    expect(await call('bus:postMessage', { roomId: 'global', text: 'hello' }))
      .toEqual({ success: false, error: 'The global room is the super chat: send through overseer:send.' });
    expect(await call('bus:postMessage', { roomId: 'nowhere', text: 'hello' })).toEqual({ success: false, error: 'Room not found' });
    expect(await call('bus:releaseNotSent', 'nobody')).toEqual({ success: false, error: 'Agent not found' });
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('4. a file the system will not stage', () => {
  it('is named with Tars\'s sentence and the clause, the error in the log', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const first = stageFiles('r1', [{ name: 'a.png', mimeType: 'image/png', data: bytes }]);
    expect(first.errors).toEqual([]);
    const root = path.dirname(path.dirname(first.attachments[0].path));
    fs.chmodSync(root, 0o500);
    try {
      const second = stageFiles('r1', [{ name: 'b.png', mimeType: 'image/png', data: bytes }]);
      expect(second.attachments).toEqual([]);
      expect(second.errors).toEqual(['b.png was not staged: the system did not allow it.']);
      holdsNone(second.errors.join(' '), 'EACCES', 'mkdir', 'bus-files');
      expect(logged()).toMatch(/EACCES/);
    } finally {
      fs.chmodSync(root, 0o700);
    }
  });
});

describe.skipIf(process.platform === 'win32')('6. a staging folder that is a link', () => {
  it('is named in Tars\'s words, its path in the log, and nothing is staged', () => {
    const root = busFilesDir();
    fs.rmSync(root, { recursive: true, force: true });
    const elsewhere = fs.mkdtempSync(path.join(os.homedir(), 'elsewhere-'));
    fs.symlinkSync(elsewhere, root);
    try {
      const staged = stageFiles('r1', [{ name: 'a.png', mimeType: 'image/png', data: new Uint8Array([1]) }]);
      expect(staged).toEqual({ attachments: [], errors: ['The Chat\'s files folder is not a plain folder (a link?): nothing was staged.'] });
      holdsNone(staged.errors.join(' '), 'bus-files');
      expect(logged()).toContain(root);
      expect(fs.readdirSync(elsewhere)).toEqual([]);
    } finally {
      fs.unlinkSync(root);
    }
  });
});
