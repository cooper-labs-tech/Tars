import { ipcMain } from 'electron';
import { answerError, Refusal } from '../utils/answer-error';
import { NoTerminalLeft } from './pty-pool';

/** What a call of the window answers when it fails and its channel has no sentence of its own. */
export const FAILED = 'Tars could not finish that.';

type Listener = Parameters<typeof ipcMain.handle>[1];

/**
 * Registers what answers one of the window's calls, as ipcMain.handle does: what the listener returns goes back as it
 * was, a value at once and a promise as a promise. What it throws, Electron would send in the error's own words (an
 * errno, a path, a command line), and the window shows them. So a throw is answered with `sentence`, and its cause in
 * words when Tars can name one (utils/answer-error.ts), and the error goes to the log, whole. A Refusal is written for
 * the person and passes as it is; so does NoTerminalLeft, which says how many terminals are in use and what frees one.
 */
export function handle(channel: string, listener: Listener, sentence: string = FAILED): void {
  const answer = (err: unknown): never => {
    const said = err instanceof NoTerminalLeft ? new Refusal(err.message) : err;
    throw new Error(answerError(channel, said, sentence).error);
  };
  ipcMain.handle(channel, (event, ...args) => {
    let value: unknown;
    try {
      value = listener(event, ...args);
    } catch (err) {
      return answer(err);
    }
    return value instanceof Promise ? value.then(undefined, answer) : value;
  });
}
