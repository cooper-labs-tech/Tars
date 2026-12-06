/**
 * Who owns a key: the page, the Dashboard panels, the terminal's clipboard or
 * the program in the terminal. Kept apart
 * from terminal.ts, which only calls terminalKeyAction from its key handler.
 */

/** The parts of a KeyboardEvent the key routing reads. */
export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** The platform the app runs on, from the preload bridge; '' outside Electron. */
export { rendererPlatform } from './display-path';

/**
 * The digit row key, read from its position (`Digit2`) rather than from the
 * character it types: on AZERTY the unshifted row types & é " ' and a
 * shortcut read from `key` never fires. Numpad digits are not the row.
 */
function digitRowKey(e: KeyLike): string | null {
  const m = /^Digit([0-9])$/.exec(e.code ?? '');
  return m ? m[1] : null;
}

/**
 * A numpad digit, typed with NumLock on: its `code` (`Numpad2`) and its
 * `key` say the same digit. With NumLock off the same key is End, an arrow,
 * Home or PageDown, and keeps that meaning: read from `code` alone, Ctrl+End
 * would open a page.
 */
function numpadDigit(e: KeyLike): string | null {
  const m = /^Numpad([0-9])$/.exec(e.code ?? '');
  return m && e.key === m[1] ? m[1] : null;
}

/**
 * Who owns a key pressed in a terminal:
 *
 * - `newline`: Shift+Enter, a literal newline instead of a submit.
 * - `copy`: the selection goes to the clipboard.
 * - `paste`: the clipboard goes to the program (win32).
 * - `page`: a page shortcut (win32); xterm must not see it, the window's own
 *   listeners act on it.
 * - `panel`: a shortcut of the Workspace, in one of its panels' terminals (see
 *   workspaceShortcut); xterm must not see it either.
 * - `program`: everything else, xterm's to encode for the program.
 *
 * darwin/linux: Cmd+C, or Ctrl+Shift+C, with a selection copies. win32, as in
 * Windows Terminal: Ctrl+C copies when there is a selection and interrupts
 * when there is none, Ctrl+V and Ctrl+Shift+V paste, Ctrl+digit is a page.
 * Ctrl+Alt is AltGr there and always stays the program's. Every platform: in a
 * Workspace panel's terminal, its shortcuts are the window's.
 *
 * `hasPanel` is given by the Workspace's terminals only (useMultiTerminal):
 * whether one of its panels answers a panel key's index. Without it, the
 * terminal has no panel behind it, and every key but the above is the
 * program's.
 */
export type TerminalKeyAction = 'newline' | 'copy' | 'paste' | 'page' | 'panel' | 'program';

export function terminalKeyAction(
  e: KeyLike,
  platform: string,
  hasSelection: boolean,
  hasPanel?: (index: number) => boolean,
): TerminalKeyAction {
  if (e.key === 'Enter' && e.shiftKey) return 'newline';
  const isC = e.key === 'c' || e.key === 'C';
  if (platform !== 'win32') {
    const copyChord = e.metaKey || (e.ctrlKey && e.shiftKey);
    if (copyChord && isC && hasSelection) return 'copy';
    return workspaceShortcut(e, platform, hasPanel) ? 'panel' : 'program';
  }
  const ctrlOnly = e.ctrlKey && !e.altKey && !e.metaKey;
  if (ctrlOnly && isC) return hasSelection ? 'copy' : 'program';
  if (ctrlOnly && (e.key === 'v' || e.key === 'V')) return 'paste';
  if (pageShortcutDigit(e, platform, null) !== null) return 'page';
  if (workspaceShortcut(e, platform, hasPanel)) return 'panel';
  return 'program';
}

/**
 * A shortcut of the Workspace pressed in one of its panels' terminals, which
 * the window's listener (TerminalsView/hooks/useTerminalKeyboard.ts) acts on:
 * Ctrl+Tab and Ctrl+Shift+Tab, its next and previous tab, and the key of a
 * panel that answers it (panelShortcutIndex). xterm must not see these: it
 * turns Ctrl+3 to Ctrl+8 into control characters (Ctrl+3 is Escape, which
 * interrupts Claude Code's turn), Ctrl+Tab into a Tab and Alt+digit into
 * Escape and the digit, sends them to the program and stops the event, so the
 * window never had them (board 7 of the design review). Escape itself stays
 * the program's, in full screen too. Outside the Workspace (no `hasPanel`),
 * nothing would act on these keys, so they stay the program's.
 */
function workspaceShortcut(e: KeyLike, platform: string, hasPanel?: (index: number) => boolean): boolean {
  if (!hasPanel) return false;
  if (e.ctrlKey && e.key === 'Tab') return true;
  const panel = panelShortcutIndex(e, platform);
  return panel !== null && hasPanel(panel);
}

/** What a keydown was aimed at, as far as the page shortcuts care. */
type ShortcutTarget = { tagName: string; isContentEditable?: boolean; className?: string } | null;

function isTextField(target: ShortcutTarget): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

function isTerminalInput(target: ShortcutTarget): boolean {
  return !!target && target.tagName === 'TEXTAREA'
    && typeof target.className === 'string' && target.className.split(/\s+/).includes('xterm-helper-textarea');
}

/**
 * The page a Sidebar shortcut opens: the digit, or null when the key is not
 * one. darwin/linux: Cmd or Ctrl plus a digit, no Alt or Shift, never while a
 * field (a terminal included) has the focus, as always. win32: Ctrl plus a
 * digit, from anywhere but a real text field: a terminal's input is not one,
 * since Alt+digit now picks its panel. The digit is the key's place on the row
 * (an AZERTY row types & é " ' without Shift), or a numpad digit.
 */
export function pageShortcutDigit(e: KeyLike, platform: string, target: ShortcutTarget): string | null {
  if (platform !== 'win32') {
    if (!e.metaKey && !e.ctrlKey) return null;
    if (e.altKey || e.shiftKey) return null;
    if (isTextField(target)) return null;
    return digitRowKey(e) ?? numpadDigit(e);
  }
  if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return null;
  if (isTextField(target) && !isTerminalInput(target)) return null;
  return digitRowKey(e) ?? numpadDigit(e);
}

/**
 * The Dashboard panel a shortcut focuses, as an index, or null. darwin/linux:
 * Ctrl plus 1..9 without Shift, as always. win32: Alt plus 1..9 alone, since
 * Ctrl plus a digit is the page there. The digit is the key's place on the row
 * (digitRowKey) on every platform: read from the character, as it was on
 * macOS and Linux, an AZERTY keyboard, whose row types & é " ' (, never
 * focused a panel (the Audit of #802, N3). A numpad digit counts too, but on
 * Windows: Alt and the numpad types a character by its code there (Alt, then
 * 0 2 3 3, is é).
 */
export function panelShortcutIndex(e: KeyLike, platform: string): number | null {
  if (platform !== 'win32') {
    if (!e.ctrlKey || e.shiftKey) return null;
  } else if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) {
    return null;
  }
  const digit = digitRowKey(e) ?? (platform !== 'win32' ? numpadDigit(e) : null);
  return digit && digit !== '0' ? parseInt(digit, 10) - 1 : null;
}
