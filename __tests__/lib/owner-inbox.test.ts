import { describe, it, expect } from 'vitest';
import { inboxParts, inboxWhen, unseenCount, type InboxPart } from '../../src/lib/owner-inbox';

/**
 * src/lib/owner-inbox.ts: what the window's inbox (S12) reads out of an item of #750's `inbox.list()`, written failures
 * first. An item's text is what Tars kept of what it sent: lines split at a line feed only (#750's `ownLines` already
 * made every other break a space), the agent's words quoted ("> ") in a question, Tars's own lines bare.
 *
 * The ways it can fail:
 *  1. a report, or an error report, whose text holds a "Choices:" line and numbered lines is shown with choices: only
 *     a question carries them, and only Tars writes them;
 *  2. a quoted "> Choices:" (the agent's own words, in its question or its context) is taken for Tars's line;
 *  3. numbered lines out of order, skipping a number or starting past 1 are taken for choices;
 *  4. a single numbered line is taken for a list of choices (Tars writes 2 to 4);
 *  5. a fifth numbered line is taken for a choice (Tars writes 4 at most): it stays a line of text;
 *  6. a line is lost, doubled or moved: every character of the text is in the parts, in order, once (a label holding
 *     ": " splits at its first, and nothing is dropped);
 *  7. a carriage return, or any other character, starts a new line: only a line feed does;
 *  8. the blank lines Tars writes are dropped, so the tail runs into the context;
 *  9. "Choices:" with no numbered line after it disappears: it stays a line;
 * 10. the time: today's item shows a date, another day's shows no date, a time that does not parse shows nothing or
 *     throws (it shows as it came);
 * 11. the count of what is new counts what was seen, or counts nothing before anything was seen, or counts an item
 *     whose time does not parse.
 */

const lines = (...texts: string[]): InboxPart[] => texts.map(text => ({ type: 'line', text }));
/** The text again, from the parts, as compose wrote it: what (6) holds to. */
function rejoin(parts: InboxPart[]): string {
  return parts.flatMap(p => p.type === 'line'
    ? [p.text]
    : ['Choices:', ...p.choices.map(c => `> ${c.n}. ${c.label}${c.line === undefined ? '' : `: ${c.line}`}`)]).join('\n');
}

const QUESTION = [
  'Question from Release Orchestrator, project tars:',
  '> Ship 2.0.7 to staging first?',
  'Choices:',
  '> 1. Staging first: two days on staging, then the release',
  '> 2. Straight to the release',
  'Context:',
  '> The release gate passed.',
  '',
  'Reply to this message with a choice\'s number or your own words: your reply is typed into Release Orchestrator\'s terminal. Open until 14:28.',
].join('\n');

describe('inboxParts', () => {
  it('reads a question\'s choices from the line Tars writes, in order, with their label and line', () => {
    const parts = inboxParts('question', QUESTION);
    expect(parts).toEqual([
      ...lines('Question from Release Orchestrator, project tars:', '> Ship 2.0.7 to staging first?'),
      { type: 'choices', choices: [{ n: 1, label: 'Staging first', line: 'two days on staging, then the release' }, { n: 2, label: 'Straight to the release' }] },
      ...lines('Context:', '> The release gate passed.', '', 'Reply to this message with a choice\'s number or your own words: your reply is typed into Release Orchestrator\'s terminal. Open until 14:28.'),
    ]);
    expect(rejoin(parts)).toBe(QUESTION);
  });

  it('(1) never reads choices in a report or an error report', () => {
    const text = 'Release Orchestrator:\nChoices:\n> 1. Yes\n> 2. No';
    expect(inboxParts('report', text)).toEqual(lines('Release Orchestrator:', 'Choices:', '> 1. Yes', '> 2. No'));
    expect(inboxParts('sentry', text)).toEqual(lines('Release Orchestrator:', 'Choices:', '> 1. Yes', '> 2. No'));
  });

  it('(2) never takes a quoted "> Choices:" for Tars\'s line', () => {
    const text = 'Question from A, project p:\n> Pick one\n> Choices:\n> 1. Yes\n> 2. No\n\nReply to this message to answer: x.';
    expect(inboxParts('question', text).every(p => p.type === 'line')).toBe(true);
    expect(rejoin(inboxParts('question', text))).toBe(text);
  });

  it('(3) never takes numbered lines out of order, skipping, or starting past 1', () => {
    for (const numbered of [['> 2. B', '> 1. A'], ['> 1. A', '> 3. C'], ['> 2. B', '> 3. C']]) {
      const text = ['Question from A, project p:', '> Pick', 'Choices:', ...numbered].join('\n');
      const parts = inboxParts('question', text);
      expect(parts.every(p => p.type === 'line'), numbered.join(' / ')).toBe(true);
      expect(rejoin(parts)).toBe(text);
    }
  });

  it('(4) never makes a list of one choice', () => {
    const text = 'Question from A, project p:\n> Pick\nChoices:\n> 1. Only\nContext:\n> c';
    expect(inboxParts('question', text).every(p => p.type === 'line')).toBe(true);
  });

  it('(5) keeps a fifth numbered line as a line of text', () => {
    const text = ['Q:', 'Choices:', '> 1. A', '> 2. B', '> 3. C', '> 4. D', '> 5. E'].join('\n');
    const parts = inboxParts('question', text);
    expect(parts).toEqual([
      ...lines('Q:'),
      { type: 'choices', choices: [{ n: 1, label: 'A' }, { n: 2, label: 'B' }, { n: 3, label: 'C' }, { n: 4, label: 'D' }] },
      ...lines('> 5. E'),
    ]);
    expect(rejoin(parts)).toBe(text);
  });

  it('(6) loses no character: a label holding ": " splits at its first, the rest is its line', () => {
    const text = 'Q:\nChoices:\n> 1. Ship: now: today\n> 2. Wait';
    const parts = inboxParts('question', text);
    expect(parts[1]).toEqual({ type: 'choices', choices: [{ n: 1, label: 'Ship', line: 'now: today' }, { n: 2, label: 'Wait' }] });
    expect(rejoin(parts)).toBe(text);
    for (const t of ['', 'one', 'a\n\nb\n', QUESTION + '\n']) expect(rejoin(inboxParts('question', t))).toBe(t);
  });

  it('(7) starts a new line at a line feed only', () => {
    expect(inboxParts('report', 'one\rtwo\u2028three\nfour')).toEqual(lines('one\rtwo\u2028three', 'four'));
  });

  it('(8) keeps the blank lines', () => {
    expect(inboxParts('report', 'a\n\n\nb')).toEqual(lines('a', '', '', 'b'));
  });

  it('(9) keeps "Choices:" as a line when no choice follows it', () => {
    expect(inboxParts('question', 'Q:\nChoices:\nContext:')).toEqual(lines('Q:', 'Choices:', 'Context:'));
  });
});

describe('inboxWhen (10)', () => {
  const now = new Date(2026, 11, 4, 15, 0);
  it('shows the time of day for today, and the day before it otherwise', () => {
    expect(inboxWhen(new Date(2026, 11, 4, 14, 5).toISOString(), now)).toBe('14:05');
    expect(inboxWhen(new Date(2026, 11, 4, 0, 0).toISOString(), now)).toBe('00:00');
    expect(inboxWhen(new Date(2026, 11, 3, 22, 40).toISOString(), now)).toBe('3 Dec 22:40');
    expect(inboxWhen(new Date(2025, 11, 4, 9, 1).toISOString(), now)).toBe('4 Dec 2025 09:01');
  });
  it('shows a time that does not parse as it came, and never throws', () => {
    expect(inboxWhen('not a time', now)).toBe('not a time');
    expect(inboxWhen('', now)).toBe('');
  });
});

describe('unseenCount (11)', () => {
  const at = (h: number) => new Date(2026, 11, 4, h).toISOString();
  const items = [{ at: at(14) }, { at: at(13) }, { at: at(12) }];
  it('counts every item before anything was seen', () => {
    expect(unseenCount(items, null)).toBe(3);
  });
  it('counts only what came after the newest seen', () => {
    expect(unseenCount(items, at(13))).toBe(1);
    expect(unseenCount(items, at(14))).toBe(0);
    expect(unseenCount(items, at(15))).toBe(0);
  });
  it('never counts an item whose time does not parse; a seen time that does not parse counts all that parse', () => {
    expect(unseenCount([...items, { at: 'later' }], at(13))).toBe(1);
    expect(unseenCount([...items, { at: 'later' }], 'garbage')).toBe(3);
  });
});
