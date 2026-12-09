import { describe, it, expect, afterEach } from 'vitest';
import type { Terminal } from 'xterm';

import { terminalKeyAction, type KeyLike } from '@/lib/terminal-keys';
import { attachShiftEnterHandler } from '@/lib/terminal';

/**
 * The Workspace's shortcuts, pressed in one of its panels' terminals (board 7 of the design review,
 * `7-le-workspace.html`, piece 1, Bloque). Its listener is on window (TerminalsView/useTerminalKeyboard.ts), after
 * xterm, and the focus is nearly always in a terminal. There xterm 5.3 turned Ctrl+3 to Ctrl+8 into control
 * characters (Ctrl+3 is Escape, which interrupts Claude Code's turn), Ctrl+Tab into a Tab, and on Windows Alt+digit
 * into Escape and the digit, sent them to the program and stopped the event: the shortcut did nothing, and the program
 * got a key nobody typed for it. The terminal's key handler now hands Tars's own shortcuts to the window instead.
 *
 * How it can fail, written before the change:
 * 1. darwin and linux, in a Workspace panel's terminal: Ctrl+1 to Ctrl+9, for a panel that answers it, reach the
 *    program (Ctrl+3 to Ctrl+8 as control characters) instead of focusing that panel;
 * 2. on every platform, Ctrl+Tab and Ctrl+Shift+Tab in a Workspace panel's terminal reach the program as a Tab instead
 *    of moving to the next or the previous tab;
 * 3. win32: Alt+digit for a panel that answers it stops passing (terminal-keys.test.ts case 7 holds it already);
 * 4. a panel key no panel answers (past the last one) is taken from the program, where nothing would act on it;
 * 5. a terminal outside the Workspace (the agent's window, the quick terminal, the tray's: no panel behind it) loses
 *    Ctrl+Tab or a panel key, which nothing there acts on;
 * 6. Escape is taken from the program in a Workspace panel: it stays the program's (the owner's decision 2, board 5);
 * 7. another key moves: Tab, Shift+Tab, Ctrl+Shift+digit, Ctrl+0, Ctrl+C, or Shift+Enter's newline;
 * 8. the handler tells xterm to send a Workspace shortcut anyway (true), or keeps a program's key from it (false).
 */

function key(k: string, mods: Partial<KeyLike> = {}, code?: string): KeyLike {
  return {
    key: k,
    code: code ?? (/^[0-9]$/.test(k) ? `Digit${k}` : k.length === 1 ? `Key${k.toUpperCase()}` : k),
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    ...mods,
  };
}

const PLATFORMS = ['darwin', 'linux', 'win32'];
/** A tab of three panels. */
const THREE_PANELS = (index: number) => index < 3;
/** The key that focuses panel `digit` on a platform: Ctrl on macOS and Linux, Alt on Windows (Ctrl+digit is a page). */
const panelKey = (platform: string, digit: string) => key(digit, platform === 'win32' ? { altKey: true } : { ctrlKey: true });
const CTRL_TAB = key('Tab', { ctrlKey: true });
const CTRL_SHIFT_TAB = key('Tab', { ctrlKey: true, shiftKey: true });

describe("a Workspace panel's terminal hands Tars's shortcuts to the window", () => {
  for (const p of PLATFORMS) {
    it(`${p}: the key of a panel that answers it, Ctrl+3 included (1, 3)`, () => {
      for (const d of ['1', '2', '3']) expect(terminalKeyAction(panelKey(p, d), p, false, THREE_PANELS), `panel ${d}`).toBe('panel');
    });

    it(`${p}: Ctrl+Tab and Ctrl+Shift+Tab (2)`, () => {
      expect(terminalKeyAction(CTRL_TAB, p, false, THREE_PANELS)).toBe('panel');
      expect(terminalKeyAction(CTRL_SHIFT_TAB, p, false, THREE_PANELS)).toBe('panel');
      // A tab with no panel answering any key is still a Workspace tab: Ctrl+Tab still moves.
      expect(terminalKeyAction(CTRL_TAB, p, false, () => false)).toBe('panel');
    });

    it(`${p}: a panel key no panel answers stays the program's (4)`, () => {
      for (const d of ['4', '8', '9']) expect(terminalKeyAction(panelKey(p, d), p, false, THREE_PANELS), `panel ${d}`).toBe('program');
    });

    it(`${p}: outside the Workspace, the same keys stay the program's (5)`, () => {
      for (const k of [CTRL_TAB, CTRL_SHIFT_TAB, panelKey(p, '1'), panelKey(p, '3')]) {
        expect(terminalKeyAction(k, p, false), JSON.stringify(k)).toBe('program');
      }
    });

    it(`${p}: Escape and the program's other keys stay its own (6, 7)`, () => {
      const own = [key('Escape'), key('Tab'), key('Tab', { shiftKey: true }), key('3', { ctrlKey: true, shiftKey: true }), key('c', { ctrlKey: true })];
      if (p !== 'win32') own.push(key('0', { ctrlKey: true }));
      for (const k of own) expect(terminalKeyAction(k, p, false, THREE_PANELS), JSON.stringify(k)).toBe('program');
      expect(terminalKeyAction(key('Enter', { shiftKey: true }), p, false, THREE_PANELS)).toBe('newline');
    });
  }
});

describe("the terminal's key handler (attachShiftEnterHandler)", () => {
  const g = globalThis as unknown as { window?: unknown };
  afterEach(() => { delete g.window; });

  /** xterm's answer for a keydown: true lets xterm send it to the program. */
  function handlerOn(platform: string, hasPanel?: (index: number) => boolean) {
    g.window = { electronAPI: { platform } };
    let handler: ((e: KeyboardEvent) => boolean) | undefined;
    const term = {
      attachCustomKeyEventHandler: (fn: (e: KeyboardEvent) => boolean) => { handler = fn; },
      hasSelection: () => false,
      getSelection: () => '',
      clearSelection: () => {},
    };
    attachShiftEnterHandler(term as unknown as Terminal, () => {}, hasPanel);
    return (k: KeyLike) => handler!({ ...k, type: 'keydown' } as unknown as KeyboardEvent);
  }

  for (const p of PLATFORMS) {
    it(`${p}: keeps Ctrl+Tab and a panel's key from the program in a Workspace panel, and nothing else (8)`, () => {
      const workspace = handlerOn(p, THREE_PANELS);
      expect(workspace(panelKey(p, '3'))).toBe(false);
      expect(workspace(CTRL_TAB)).toBe(false);
      expect(workspace(CTRL_SHIFT_TAB)).toBe(false);
      expect(workspace(key('Escape'))).toBe(true);
      expect(workspace(panelKey(p, '9'))).toBe(true);
      const elsewhere = handlerOn(p);
      expect(elsewhere(panelKey(p, '3'))).toBe(true);
      expect(elsewhere(CTRL_TAB)).toBe(true);
    });
  }
});
