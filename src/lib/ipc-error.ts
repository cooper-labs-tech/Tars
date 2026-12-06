import { flat } from '@/lib/stop-line';
import { failureSentence, holdsMachineWords } from '@/lib/error-sentence';

/**
 * The reason a call to the main process failed, as a dialog shows it: what was
 * thrown, on one line, without the words Electron puts before every error that
 * crosses from main ("Error invoking remote method '<channel>': Error: "), or
 * the fallback when it says nothing or says it in a machine's words (an errno
 * code, "[object Object]", an error class, a stack: then logged). Its failures
 * are listed, and pinned, in __tests__/lib/ipc-error.test.ts.
 */

const ELECTRONS_WORDS = /^Error invoking remote method '[^']+':\s*(Error:\s*)?/;

export function ipcReason(thrown: unknown, fallback: string): string {
  const message = typeof thrown === 'string'
    ? thrown
    : thrown && typeof thrown === 'object' && typeof (thrown as { message?: unknown }).message === 'string'
      ? (thrown as { message: string }).message
      : '';
  const reason = flat(message.replace(ELECTRONS_WORDS, ''));
  // Main threw what it was handed, not a sentence of its own: the fallback on
  // screen, the thrown failure to the console (the Audit's M1 on #795).
  if (reason && holdsMachineWords(reason)) return failureSentence(thrown, fallback);
  return reason || fallback;
}
