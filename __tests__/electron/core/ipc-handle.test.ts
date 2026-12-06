import { describe, it, expect, vi, afterEach } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * How the window's calls are registered (electron/core/ipc-handle.ts): what a handler returns goes back as it was, and
 * what it throws rejects with Tars's sentence. Electron writes a rejection as "Error invoking remote method '<channel>':
 * " and the error's toString(), which the window shows (ipcReason strips Electron's words and "Error: ").
 *
 * How it fails, written before the wrapper:
 * 1. A machine's error reaches the rejection: a path (so the account's name), an errno, a command line, or something
 *    thrown that is not an Error at all.
 * 2. A Refusal's words are lost: replaced by the sentence, or prefixed ("Refusal: ").
 * 3. NoTerminalLeft's sentence (how many terminals are in use, what frees one) is lost, or crosses as
 *    "NoTerminalLeft: ...", which the window does not strip.
 * 4. The rejection is not an Error named Error, so Electron does not write "Error: <sentence>".
 * 5. A value changes on its way back: a sync handler's value comes back as a promise, a promise's value is changed,
 *    undefined comes back as something.
 * 6. A sync handler's throw turns into a rejected promise, or an async one's into a throw.
 * 7. The event and the arguments do not arrive as they came: their number, their order, the same objects.
 * 8. A channel's own sentence is ignored, or the default does not apply where none is given.
 * 9. The error is not logged whole, or not under its channel's name; or a Refusal is logged as a fault.
 * 10. The registration is not ipcMain.handle's: under another channel, or more than once.
 * 11. The cause Tars can name is not said: a file the system refuses, a program not installed.
 */

type Listener = (event: unknown, ...args: unknown[]) => unknown;
const { registered, counted } = vi.hoisted(() => ({ registered: new Map<string, Listener>(), counted: new Map<string, number>() }));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: Listener) => {
      registered.set(channel, listener);
      counted.set(channel, (counted.get(channel) ?? 0) + 1);
    },
  },
}));

import { handle, FAILED } from '../../../electron/core/ipc-handle';
import { Refusal } from '../../../electron/utils/answer-error';
import { NoTerminalLeft } from '../../../electron/core/pty-pool';

const HOME = path.join(os.homedir(), 'someone');
const refusedByTheSystem = () => Object.assign(new Error(`EACCES: permission denied, open '${HOME}/.tars-private/hermes.json'`), { code: 'EACCES', errno: -13, syscall: 'open', path: `${HOME}/.tars-private/hermes.json` });
const commandFailed = () => Object.assign(new Error('Command failed: git worktree add --token=SECRET123 /x'), { code: 128 });
const notInstalled = () => Object.assign(new Error(`spawn ${HOME}/bin/claude ENOENT`), { code: 'ENOENT', syscall: `spawn ${HOME}/bin/claude` });
const LEAKS = [HOME, 'EACCES', 'ENOENT', 'Command failed', 'SECRET123', '--token', 'Refusal', 'NoTerminalLeft'];

const call = (channel: string, ...args: unknown[]) => {
  const listener = registered.get(channel);
  if (!listener) throw new Error(`${channel} is not registered`);
  return listener({ sender: 'the window' }, ...args);
};
const rejectionOf = async (value: unknown): Promise<Error> => {
  try { await value; } catch (err) { return err as Error; }
  throw new Error('it did not reject');
};
const thrownBy = (fn: () => unknown): Error => {
  try { fn(); } catch (err) { return err as Error; }
  throw new Error('it did not throw');
};
/** As Electron writes it, and as the window then reads it. */
function asTheWindowReadsIt(err: Error, sentence: string) {
  expect(err).toBeInstanceOf(Error);
  expect(err.name).toBe('Error');
  expect(err.message).toBe(sentence);
  expect(String(err)).toBe(`Error: ${sentence}`);
  for (const leak of LEAKS) expect(String(err), leak).not.toContain(leak);
}

const quiet = () => ({ error: vi.spyOn(console, 'error').mockImplementation(() => {}), warn: vi.spyOn(console, 'warn').mockImplementation(() => {}) });
afterEach(() => { vi.restoreAllMocks(); });

describe('the registration (10)', () => {
  it('is ipcMain.handle\'s, once, under its own channel', () => {
    handle('x:once', () => 1);
    expect(registered.has('x:once')).toBe(true);
    expect(counted.get('x:once')).toBe(1);
  });
});

describe('what a handler returns (5, 7)', () => {
  it('a sync value comes back at once, not as a promise', () => {
    handle('x:sync', () => 42);
    expect(call('x:sync')).toBe(42);
  });

  it('a promise comes back a promise, with its value as it was', async () => {
    const value = { success: true, items: [1, 2] };
    handle('x:async', async () => value);
    const back = call('x:async');
    expect(back).toBeInstanceOf(Promise);
    expect(await back).toBe(value);
  });

  it('undefined stays undefined', async () => {
    handle('x:none', () => undefined);
    handle('x:none-async', async () => undefined);
    expect(call('x:none')).toBeUndefined();
    expect(await call('x:none-async')).toBeUndefined();
  });

  it('the event and the arguments arrive as they came', () => {
    handle('x:args', (event, ...args) => [event, ...args]);
    const event = { sender: 'the window' };
    const param = { id: 'a1' };
    const listener = registered.get('x:args')!;
    const back = listener(event, param, 'two', undefined) as unknown[];
    expect(back).toHaveLength(4);
    expect(back[0]).toBe(event);
    expect(back[1]).toBe(param);
    expect(back[2]).toBe('two');
  });
});

describe('a machine\'s error (1, 4, 6, 11)', () => {
  it('an async one rejects with the sentence and the cause in words, none of its text', async () => {
    quiet();
    handle('x:read', async () => { throw refusedByTheSystem(); });
    asTheWindowReadsIt(await rejectionOf(call('x:read')), 'Tars could not finish that: the system did not allow it.');
  });

  it('a sync one throws at once, as it did', () => {
    quiet();
    handle('x:sync-throw', () => { throw commandFailed(); });
    asTheWindowReadsIt(thrownBy(() => call('x:sync-throw')), FAILED);
  });

  it('something thrown that is not an Error: a string holding a path, an object, nothing', async () => {
    quiet();
    for (const [i, thrown] of [`${HOME}/.claude.json is broken`, { path: HOME }, undefined].entries()) {
      handle(`x:odd-${i}`, async () => { throw thrown; });
      asTheWindowReadsIt(await rejectionOf(call(`x:odd-${i}`)), FAILED);
    }
  });

  it('the default sentence is Tars\'s, with one period', () => {
    expect(FAILED).toBe('Tars could not finish that.');
  });
});

describe('a channel\'s own sentence (8)', () => {
  it('is used for its failures, with the cause', async () => {
    quiet();
    handle('x:start', async () => { throw notInstalled(); }, 'Tars could not start the agent.');
    asTheWindowReadsIt(await rejectionOf(call('x:start')), 'Tars could not start the agent: the program is not installed.');
  });
});

describe('a sentence written for the person (2, 3)', () => {
  it('a Refusal passes word for word, sync or async, its own sentence before the channel\'s', async () => {
    quiet();
    handle('x:name', () => { throw new Refusal('That name is already taken.'); }, 'Tars could not create the agent.');
    handle('x:name-async', async () => { throw new Refusal('That name is already taken.', 'busy'); });
    asTheWindowReadsIt(thrownBy(() => call('x:name')), 'That name is already taken.');
    asTheWindowReadsIt(await rejectionOf(call('x:name-async')), 'That name is already taken.');
  });

  it('NoTerminalLeft passes word for word, as an Error', async () => {
    quiet();
    const full = new NoTerminalLeft({ inUse: 255, max: 256, tars: 250, open: 250 }, 'darwin');
    handle('x:pty', async () => { throw full; });
    asTheWindowReadsIt(await rejectionOf(call('x:pty')), full.message);
  });
});

describe('the log (9)', () => {
  it('a machine\'s error is logged whole, under its channel', async () => {
    const { error } = quiet();
    const err = refusedByTheSystem();
    handle('x:logged', async () => { throw err; });
    await rejectionOf(call('x:logged'));
    expect(error).toHaveBeenCalledWith(`[x:logged] ${FAILED}`, err);
  });

  it('a Refusal is no fault: logged at warn, never at error', async () => {
    const { error, warn } = quiet();
    handle('x:refused', async () => { throw new Refusal('That name is already taken.'); });
    await rejectionOf(call('x:refused'));
    expect(warn).toHaveBeenCalledWith('[x:refused] That name is already taken.');
    expect(error).not.toHaveBeenCalled();
  });
});
