/**
 * Claude Code's account picker, read off an agent's screen, and the answer Tars gives it
 * (services/account-picker.ts drives it; __tests__/electron/core/account-picker.test.ts lists how it can fail).
 *
 * Measured with Claude Code 2.1.339 on 2026-12-08: `--resume` of a session whose transcript's last `session-owner`
 * is another account than the one signed in runs the SessionStart hooks, then stops on
 *   This session belongs to another account
 *   Started as    <old>
 *   Logged in as  <new>
 *   > Exit Claude Code               (selected)
 *     Change login
 *     Copy to <new> and continue
 *     Continue, and don't ask again for <old> -> <new>
 *   Enter to confirm . Esc to exit
 * Typed text, Esc and SIGTERM do nothing there; Enter on the line selected, Exit, ends the CLI. The copy's Enter
 * draws "Copy this session to <new>?", Go Back selected and Continue under it; Continue copies the conversation (its
 * last compaction summary and every message since) to a new session the signed-in account owns, then runs the
 * prompt given on the command line in it. The original stays with the account that started it.
 *
 * Read from the rows of the terminal's mirror (terminal-mirror.ts terminalText), whose cells keep the spaces the
 * CLI drew with cursor moves. Only the bottom of the screen counts: a picker answered long ago is still in the
 * history above the prompt.
 */

export const KEY = { up: '\x1b[A', down: '\x1b[B', enter: '\r' } as const;

export type PickerOption = 'exit' | 'login' | 'copy' | 'remember' | 'back' | 'continue';

export interface PickerScreen {
  kind: 'picker' | 'consent';
  /** Its answers, top to bottom. */
  options: PickerOption[];
  /** The index of the one marked selected, or -1 when none or more than one is. */
  selected: number;
}

/** How many of the last non-blank rows the footer may be among: it is the dialog's last line. */
const FOOTER_ROWS = 3;
/** How far above the footer the title may be: four answers, one wrapped, and the lines between. */
const DIALOG_ROWS = 16;

const FOOTER = /\bEnter to confirm\b/;
const PICKER_TITLE = /^This session belongs to another account$/;
const CONSENT_TITLE = /^Copy this session to \S+\?$/;
const SELECTED = '\u276f';

const PICKER_OPTIONS: Array<[PickerOption, RegExp]> = [
  ['exit', /^Exit Claude Code$/],
  ['login', /^Change login$/],
  // A long address wraps "and continue" onto the next row: the start is enough, no other answer starts so.
  ['copy', /^Copy to \S/],
  ['remember', /^Continue, and don't ask again\b/],
];
const CONSENT_OPTIONS: Array<[PickerOption, RegExp]> = [
  ['back', /^Go Back$/],
  ['continue', /^Continue$/],
];

function nonBlank(rows: readonly string[]): string[] {
  return rows.map((row) => row.trim()).filter((row) => row.length > 0);
}

/** The index of the footer among `rows` (non-blank, trimmed), when it is among the last ones; else -1. */
function footerAt(rows: string[]): number {
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - FOOTER_ROWS); i--) {
    if (FOOTER.test(rows[i])) return i;
  }
  return -1;
}

/**
 * Whether the screen ends on a dialog that waits for Enter ("Enter to confirm"), the account picker's and its
 * consent's among them, title read or not: what is typed there goes nowhere, and its Enter answers the dialog.
 * Only ever a reason to hold a message.
 */
export function pickerFooterShown(rows: readonly string[]): boolean {
  return footerAt(nonBlank(rows)) !== -1;
}

/** The account picker or its consent screen at the bottom of `rows`, or null. */
export function readAccountPicker(rows: readonly string[]): PickerScreen | null {
  const all = nonBlank(rows);
  const footer = footerAt(all);
  if (footer === -1) return null;
  const from = Math.max(0, footer - DIALOG_ROWS);
  let title = -1;
  let kind: PickerScreen['kind'] | undefined;
  for (let i = footer - 1; i >= from; i--) {
    if (PICKER_TITLE.test(all[i])) { title = i; kind = 'picker'; break; }
    if (CONSENT_TITLE.test(all[i])) { title = i; kind = 'consent'; break; }
  }
  if (!kind) return null;
  const patterns = kind === 'picker' ? PICKER_OPTIONS : CONSENT_OPTIONS;
  const options: PickerOption[] = [];
  const marked: number[] = [];
  for (const row of all.slice(title + 1, footer)) {
    const isMarked = row.startsWith(SELECTED);
    const text = isMarked ? row.slice(SELECTED.length).trim() : row;
    const match = patterns.find(([, pattern]) => pattern.test(text));
    if (!match || options.includes(match[0])) continue;
    if (isMarked) marked.push(options.length);
    options.push(match[0]);
  }
  if (options.length === 0) return null;
  return { kind, options, selected: marked.length === 1 ? marked[0] : -1 };
}

/**
 * The next key toward Claude Code's own copy: on the picker its "Copy to ... and continue", on the consent screen
 * Continue. Enter only when that line is the one selected; an arrow toward it otherwise; null when it is not offered
 * or no line can be seen selected, where any key could land on Exit.
 */
export function copyKey(screen: PickerScreen): string | null {
  const target = screen.options.indexOf(screen.kind === 'picker' ? 'copy' : 'continue');
  if (target === -1 || screen.selected === -1) return null;
  if (screen.selected === target) return KEY.enter;
  return screen.selected < target ? KEY.down : KEY.up;
}

function entries(tail: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of tail.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object') out.push(entry);
    } catch {
      // A line cut by the tail's start, or one being written: not an entry.
    }
  }
  return out;
}

/** The account the last `session-owner` entry of a transcript's tail names, or undefined. */
export function lastOwnerIn(tail: string): string | undefined {
  const owners = entries(tail).filter((e) => e.type === 'session-owner' && typeof e.accountUuid === 'string');
  return owners.length ? owners[owners.length - 1].accountUuid as string : undefined;
}

/** The text of the last answer in a transcript's tail that has any, or undefined. */
export function lastAnswerIn(tail: string): string | undefined {
  const all = entries(tail);
  for (let i = all.length - 1; i >= 0; i--) {
    const entry = all[i];
    if (entry.type !== 'assistant') continue;
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.filter((b): b is { type: 'text'; text: string } => !!b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
        : '';
    if (text.trim()) return text.trim();
  }
  return undefined;
}

/** How much of the last answer the note carries. */
const ANSWER_CHARS = 1_500;

export interface NoteFacts {
  name: string;
  role?: string;
  project?: string;
  cwd?: string;
  branch?: string;
  /** The conversation that could not be continued. */
  session: string;
  lastAnswer?: string;
  /** Tars's name for the account that started it, or null for one Tars does not have. */
  account: string | null;
}

/**
 * What a new conversation opens with when the old one cannot be carried to the account the agent runs on: who it
 * is, where it works, why the conversation is new, and the last answer it gave there. The task follows it.
 * Never an address: accounts are named as Tars names them.
 */
export function newConversationNote(f: NoteFacts): string {
  const from = f.account ? `another Claude account (${f.account} in Tars)` : 'another Claude account, one that is not signed in in Tars';
  const where = [
    f.project ? `of project ${f.project}` : '',
    f.cwd && f.cwd !== f.project ? `working in ${f.cwd}` : '',
    f.branch ? `on branch ${f.branch}` : '',
  ].filter(Boolean).join(', ');
  const answer = f.lastAnswer
    ? (f.lastAnswer.length > ANSWER_CHARS ? `${f.lastAnswer.slice(0, ANSWER_CHARS)} [cut]` : f.lastAnswer)
    : undefined;
  return [
    `[Tars] Your last conversation (session ${f.session.slice(0, 8)}) was started on ${from}, and Claude Code cannot`
      + ' continue it on the account you run on now, so this is a new conversation. What Tars knows of where you were:',
    `you are "${f.name}"${f.role ? `, ${f.role}` : ''}${where ? ` ${where}` : ''}.`,
    answer
      ? `Your last answer in that conversation was:\n${answer}`
      : 'There is no answer of it on record.',
    'What you were asked follows.',
  ].join('\n');
}
