import { describe, it, expect, vi } from 'vitest';
import * as os from 'node:os';

/**
 * The Antigravity CLI's (agy's) screens where nothing may be typed, drawn as agy 1.5.27 draws them (measured on
 * 2026-12-10 in a PTY of 120x40, the project's reports/antigravity/measure/tui-*.txt): its sign-in picker, and with a
 * key its two first-run screens, each ending on agy's own picker footer, `↑/↓ Navigate · enter <what Enter does>`.
 *
 * How it fails, written before the code:
 * S1. Tars types into the sign-in picker: the message's Enter picks "Google OAuth", a sign-in nobody asked for.
 * S2. Tars types into a first-run screen: its Enter moves to the next, and on the Terms of Service screen an Enter
 *     ticks or unticks the box that lets Google use the user's data, which is the user's to choose.
 * S3. A false alarm holds messages for nothing: the same words in the conversation above the field.
 */

type FakePty = { onData: (l: (d: string) => void) => { dispose(): void }; onExit: () => { dispose(): void }; emit(d: string): void };
function fakePty(): FakePty {
  const data: Array<(d: string) => void> = [];
  return {
    onData: listener => { data.push(listener); return { dispose() {} }; },
    onExit: () => ({ dispose() {} }),
    emit: chunk => { for (const listener of data) listener(chunk); },
  };
}
vi.mock('node-pty', () => ({ spawn: vi.fn(() => fakePty()) }));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() }, BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }), Notification: vi.fn(),
  ipcMain: { handle: vi.fn() },
}));

import { attachTerminalMirror, dialogOnScreen } from '../../../electron/core/terminal-mirror';
import type { IPty } from 'node-pty';

function mirrored(rows: string[]): IPty {
  const p = fakePty();
  attachTerminalMirror(p as never, { cols: 120, rows: 40, watchRepaint: false, label: 'agy' });
  p.emit('\x1b[2J\x1b[H' + rows.join('\r\n'));
  return p as never;
}

const LOGO = ['▄▀▀▄', '▀▀▀▀▀▀', '▀▀▀▀▀▀▀▀', '  ▄▀▀    ▀▀▄', ' ▄▀▀      ▀▀▄'];

describe("agy's screens hold what Tars would type", () => {
  it('S1. its sign-in picker', () => {
    expect(dialogOnScreen(mirrored([
      ...LOGO, ' Welcome to the Antigravity CLI. You are currently not signed in.', '',
      ' Select login method:', ' > 1. Google OAuth', '   2. Use a Google Cloud project', '', ' ↑/↓ Navigate · enter Select',
    ]))).toBe(true);
  });

  it('S2. its first-run screens: the colour scheme, then the Terms of Service with the data-use box', () => {
    expect(dialogOnScreen(mirrored([
      'Welcome to Antigravity CLI!', 'Choose your color scheme:', '  > terminal', '    light', '    dark', '', '[Next]',
      '  ↑/↓ Navigate · enter Confirm                                                      Gemini 3.1 Pro · low',
    ]))).toBe(true);
    expect(dialogOnScreen(mirrored([
      'Terms of Service & Data Use',
      '> [x] Yes, I agree to help improve Antigravity CLI by allowing', 'Google to collect and use my Interactions data,',
      '[Previous]      [Done]', '', '↑/↓ Navigate · enter Toggle Gemini 3.1', 'Pro · low',
    ]))).toBe(true);
  });

  it('S3. the same words in the conversation, above the field, hold nothing', () => {
    expect(dialogOnScreen(mirrored([
      ' > what does "↑/↓ Navigate · enter Select" mean in agy?', '',
      '   It is the footer of its pickers.', '', '   Reading the docs.', '', '   Done.', '',
      ' > ', '', '  Gemini 3.1 Pro · low',
    ]))).toBe(false);
    // Typed in its field, the last rows: still the user's words, not a picker.
    expect(dialogOnScreen(mirrored([
      '   Done.', '', ' > ↑/↓ Navigate · enter Select is what it showed me', '', '  Gemini 3.1 Pro · low',
    ]))).toBe(false);
  });
});
