import { describe, it, expect, vi } from 'vitest';
import * as os from 'node:os';

/**
 * AskUserQuestion's own dialog on the screen, and the screen's text: what binds the owner's answer to the question
 * they saw (the Audit's M1 on #884; services/owner-answers.ts). dialogOnScreen says "a dialog"; this says "that one".
 *
 * How it can fail, written before the code:
 * S1. A permission's dialog (" Esc to cancel · Tab to amend") reads as AskUserQuestion's.
 * S2. The dialog that holds another session's message reads as AskUserQuestion's.
 * S3. AskUserQuestion's footer, drawn with cursor moves rather than spaces, is not recognised.
 * S4. Its footer's words said in the conversation, above the bottom rows, read as the dialog.
 * S5. The screen's text is not what is shown: rows lost, or scrollback above the screen counted as shown.
 */

type FakePty = { onData: (l: (d: string) => void) => { dispose(): void }; onExit: () => { dispose(): void }; emit(d: string): void };
function fakePty(): FakePty {
  const data: Array<(d: string) => void> = [];
  return {
    onData: (l) => { data.push(l); return { dispose() {} }; },
    onExit: () => ({ dispose() {} }),
    emit: (d) => { for (const l of data) l(d); },
  };
}
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

import { askQuestionOnScreen, attachTerminalMirror, screenText } from '../../../electron/core/terminal-mirror';

function mirrored(chunk: string, rows = 12): never {
  const p = fakePty();
  attachTerminalMirror(p as never, { cols: 100, rows, watchRepaint: false, label: 't' });
  p.emit(chunk);
  return p as never;
}
const screen = (rows: string[]) => '\x1b[2J\x1b[H' + rows.join('\r\n');
const ASK = [' ☐ Merge', 'Merge #900 tonight?', '❯ 1. Yes, after the gate', '  2. No, wait for Monday', 'Enter to select · ↑/↓ to navigate · Esc to cancel'];

describe('AskUserQuestion\'s own dialog on the screen', () => {
  it('is seen from its footer', () => {
    expect(askQuestionOnScreen(mirrored(screen(ASK)))).toBe(true);
  });

  it('S1, S2: a permission, and the held-message dialog, are not it', () => {
    expect(askQuestionOnScreen(mirrored(screen(['Bash command', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', ' Esc to cancel · Tab to amend'])))).toBe(false);
    expect(askQuestionOnScreen(mirrored(screen([' ❯ Deny, drop it', '   Deliver this message to Claude', ' ctrl+x a to always deliver ›'])))).toBe(false);
  });

  it('S3: its footer drawn with cursor moves is seen', () => {
    expect(askQuestionOnScreen(mirrored(screen(['Merge?', '❯ 1. Yes', 'Enter\x1b[1Cto\x1b[1Cselect\x1b[1C·\x1b[1C↑/↓\x1b[1Cto\x1b[1Cnavigate\x1b[1C·\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel'])))).toBe(true);
  });

  it('S4: its words in the conversation, with the input box below, are not it', () => {
    expect(askQuestionOnScreen(mirrored(screen([
      'The dialog says Enter to select · ↑/↓ to navigate · Esc to cancel', '', '', '', '> ', '  ? for shortcuts', '  esc to interrupt',
    ])))).toBe(false);
  });

  it('S5: the screen\'s text is its visible rows, and nothing scrolled above them', () => {
    const p = mirrored('SCROLLED-AWAY\r\n' + Array.from({ length: 20 }, (_, i) => `row ${i}`).join('\r\n') + '\r\n' + ASK.join('\r\n'), 8);
    const text = screenText(p) ?? '';
    expect(text).toContain('Merge #900 tonight?');
    expect(text).toContain('No, wait for Monday');
    expect(text).not.toContain('SCROLLED-AWAY');
    expect(screenText(undefined)).toBeUndefined();
  });
});
