import { describe, it, expect } from 'vitest';
import {
  readAccountPicker, pickerFooterShown, copyKey, lastOwnerIn, lastAnswerIn, newConversationNote, KEY,
} from '../../../electron/core/account-picker';

/**
 * Claude Code's account picker, read off an agent's screen, and the answer Tars gives it.
 *
 * Measured with Claude Code 2.1.339 on 08/12, on copies of an agent's transcript (never the original): `--resume` of a
 * session whose transcript's last `session-owner` is another account than the one signed in runs the SessionStart
 * hooks, then draws
 *   This session belongs to another account
 *   Started as    <old>
 *   Logged in as  <new>
 *   > Exit Claude Code              (selected)
 *     Change login
 *     Copy to <new> and continue
 *     Continue, and don't ask again for <old> ->
 *     <new>
 *   Enter to confirm . Esc to exit
 * and waits: typed text, Esc and SIGTERM do nothing, Enter on the line selected (Exit) ends the CLI. Down twice
 * selects the copy; its Enter draws "Copy this session to <new>?" with Go Back selected and Continue under it; Continue
 * copies the conversation (the last compaction summary and every message since) to a new session the signed-in
 * account owns, and the prompt on the command line then runs in it.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. A screen that is not the picker is read as one: a conversation that quotes its title, or a picker answered
 *    long ago still in the history above the prompt. Keys pressed there would go into a working session.
 * 2. The line selected is misread (the mark on another row, or on none), and Enter lands on Exit, which ends the
 *    CLI, or on "don't ask again", which saves a choice for every session of those two accounts.
 * 3. The copy line is missing (Claude Code says a session cannot be copied) and Tars presses arrows forever.
 * 4. The copy line wraps in a narrow terminal and is no longer recognised.
 * 5. "Continue, and don't ask again" is taken for the consent's Continue.
 * 6. A permission dialog or an AskUserQuestion is read as the picker: they end on "Esc to cancel" too.
 * 7. The footer is there and the title is not (wrapped, scrolled): nothing is answered, but messages must still be
 *    held, or one is typed into the picker and its Enter ends the CLI.
 * 8. The session's owner is read from the first `session-owner` entry, not the last; a malformed line throws.
 * 9. The note that opens a new conversation carries an em dash, an address, or a last answer of any length.
 */

const PICKER = (selected: number, copy = 'Copy to new@example.test and continue') => [
  'on 4dd7284cf9. I\'ll start it when you dispatch it.',
  '✻ Crunched for 20m 6s · done Monday 10:07',
  '▔'.repeat(80),
  '  This session belongs to another account',
  '  Started as    old@example.test',
  '  Logged in as  new@example.test',
  ...['Exit Claude Code', 'Change login', copy, 'Continue, and don\'t ask again for old@example.test →']
    .map((o, i) => (i === selected ? `  ❯ ${o}` : `    ${o}`)),
  '    new@example.test',
  '  Enter to confirm · Esc to exit',
];
const CONSENT = (selected: number) => [
  '▔'.repeat(80),
  '  Copy this session to new@example.test?',
  '  Continuing this conversation in a new account shares its history, including',
  '  the files that Claude read, with that account.',
  ...['Go Back', 'Continue'].map((o, i) => (i === selected ? `  ❯ ${o}` : `    ${o}`)),
  '  Enter to confirm · Esc to cancel',
];

describe('readAccountPicker', () => {
  it('reads the picker, its four answers and the one selected', () => {
    expect(readAccountPicker(PICKER(0))).toEqual({ kind: 'picker', options: ['exit', 'login', 'copy', 'remember'], selected: 0 });
    expect(readAccountPicker(PICKER(2))?.selected).toBe(2);
  });

  it('reads the consent screen of the copy', () => {
    expect(readAccountPicker(CONSENT(0))).toEqual({ kind: 'consent', options: ['back', 'continue'], selected: 0 });
  });

  it('is nothing when the title is only quoted in the conversation above the prompt (1)', () => {
    const rows = ['  The agent said: This session belongs to another account', '  Enter to confirm · Esc to exit, it said', '─'.repeat(80), '❯ ', '─'.repeat(80), '  ⏵⏵ bypass permissions on'];
    expect(readAccountPicker(rows)).toBeNull();
  });

  it('is nothing once the picker was answered and the prompt is below it (1)', () => {
    const rows = [...PICKER(2), '∷ Copied to new@example.test. The original stays with old@example.test', '─'.repeat(80), '❯ ', '─'.repeat(80), '  ⏵⏵ bypass permissions on'];
    expect(readAccountPicker(rows)).toBeNull();
    expect(pickerFooterShown(rows)).toBe(false);
  });

  it('has no selection when no answer carries the mark, or two do (2)', () => {
    const none = PICKER(0).map((r) => r.replace('❯', ' '));
    expect(readAccountPicker(none)?.selected).toBe(-1);
    const two = PICKER(0).map((r) => (r.includes('Change login') ? r.replace('    Change', '  ❯ Change') : r));
    expect(readAccountPicker(two)?.selected).toBe(-1);
  });

  it('reads a copy line that wrapped (4)', () => {
    const rows = PICKER(0, 'Copy to a.very.long.address@example.test and').flatMap((r) => (r.endsWith(' and') ? [r, '    continue'] : [r]));
    expect(readAccountPicker(rows)?.options).toEqual(['exit', 'login', 'copy', 'remember']);
  });

  it('says when there is no copy to choose (3)', () => {
    const rows = PICKER(0).filter((r) => !r.includes('Copy to'));
    expect(readAccountPicker(rows)?.options).toEqual(['exit', 'login', 'remember']);
  });

  it('is nothing for a permission dialog or a question (6)', () => {
    expect(readAccountPicker(['  Bash command', '    rm -rf build', '  Do you want to proceed?', '  ❯ 1. Yes', '    2. No', '  Esc to cancel · Tab to amend'])).toBeNull();
    expect(readAccountPicker(['  Which one?', '  ❯ 1. Continue', '    2. Go Back', '  Enter to select · ↑/↓ to navigate · Esc to cancel'])).toBeNull();
  });
});

describe('pickerFooterShown', () => {
  it('holds messages on the footer alone, title or not (7)', () => {
    expect(pickerFooterShown(PICKER(0))).toBe(true);
    expect(pickerFooterShown(PICKER(0).filter((r) => !r.includes('belongs to'))) ).toBe(true);
    expect(pickerFooterShown(CONSENT(1))).toBe(true);
  });

  it('is false at a prompt and in a turn', () => {
    expect(pickerFooterShown(['❯ ', '─'.repeat(80), '  ⏵⏵ bypass permissions on'])).toBe(false);
    expect(pickerFooterShown(['✻ Working… (esc to interrupt)'])).toBe(false);
  });
});

describe('copyKey', () => {
  it('moves down to the copy, then confirms it, never Enter elsewhere (2)', () => {
    expect(copyKey(readAccountPicker(PICKER(0))!)).toBe(KEY.down);
    expect(copyKey(readAccountPicker(PICKER(1))!)).toBe(KEY.down);
    expect(copyKey(readAccountPicker(PICKER(2))!)).toBe(KEY.enter);
    expect(copyKey(readAccountPicker(PICKER(3))!)).toBe(KEY.up);
  });

  it('moves to Continue on the consent screen, then confirms it (5)', () => {
    expect(copyKey(readAccountPicker(CONSENT(0))!)).toBe(KEY.down);
    expect(copyKey(readAccountPicker(CONSENT(1))!)).toBe(KEY.enter);
  });

  it('presses nothing without a copy, or without a line it can see selected (2, 3)', () => {
    expect(copyKey(readAccountPicker(PICKER(0).filter((r) => !r.includes('Copy to')))!)).toBeNull();
    expect(copyKey(readAccountPicker(PICKER(0).map((r) => r.replace('❯', ' ')))!)).toBeNull();
  });
});

describe('lastOwnerIn', () => {
  const owner = (accountUuid: string) => JSON.stringify({ type: 'session-owner', accountUuid, organizationUuid: 'org-x' });
  it('is the last owner, not the first, past malformed lines (8)', () => {
    const tail = [owner('first'), '{"type":"user"', JSON.stringify({ type: 'user', message: { content: 'session-owner' } }), owner('last'), 'not json'].join('\n');
    expect(lastOwnerIn(tail)).toBe('last');
  });
  it('is undefined with no owner on record', () => {
    expect(lastOwnerIn('')).toBeUndefined();
    expect(lastOwnerIn(JSON.stringify({ type: 'user' }))).toBeUndefined();
  });
});

describe('lastAnswerIn', () => {
  const assistant = (content: unknown) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content } });
  it('is the text of the last answer that has any, past tool calls and malformed lines', () => {
    const tail = [assistant([{ type: 'text', text: 'the old one' }]), assistant([{ type: 'text', text: 'the parser is half done' }, { type: 'text', text: 'tests next' }]), assistant([{ type: 'tool_use', name: 'Bash' }]), '{oops'].join('\n');
    expect(lastAnswerIn(tail)).toBe('the parser is half done\ntests next');
  });
  it('reads an answer given as a plain string, and is undefined with none', () => {
    expect(lastAnswerIn(assistant('plain'))).toBe('plain');
    expect(lastAnswerIn(JSON.stringify({ type: 'user', message: { content: 'hi' } }))).toBeUndefined();
  });
});

describe('newConversationNote', () => {
  const facts = { name: 'Parser Worker', role: 'worker', project: '/p/demo', cwd: '/p/demo', branch: 'fix/parser', session: '5e551011-0000-4000-8000-0000000000c3', lastAnswer: 'the parser is half done', account: null };

  it('says who the agent is, where, why the conversation is new, and its last answer (9)', () => {
    const note = newConversationNote(facts);
    expect(note).toContain('Parser Worker');
    expect(note).toContain('/p/demo');
    expect(note).toContain('fix/parser');
    expect(note).toContain('5e551011');
    expect(note).toContain('the parser is half done');
    expect(note).toMatch(/another Claude account/);
  });

  it('never carries an em or en dash, nor an address (9)', () => {
    const note = newConversationNote({ ...facts, lastAnswer: 'done \u2014 mostly' });
    expect(note.replace('done \u2014 mostly', '')).not.toMatch(/[\u2013\u2014]/);
    expect(note).not.toMatch(/@/);
  });

  it('cuts a long last answer, and says when there is none or no branch (9)', () => {
    const long = newConversationNote({ ...facts, lastAnswer: 'x'.repeat(5000) });
    expect(long.length).toBeLessThan(2600);
    expect(long).toContain('[cut]');
    const none = newConversationNote({ ...facts, lastAnswer: undefined, branch: undefined });
    expect(none).toMatch(/no answer of it on record/);
    expect(none).not.toContain('branch');
  });

  it('names the account it came from when Tars has it', () => {
    expect(newConversationNote({ ...facts, account: 'Account 2' })).toContain('Account 2');
  });
});
