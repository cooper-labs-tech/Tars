import { describe, it, expect } from 'vitest';
import { chatHead, durationWord, openFor, stepOf, stepTime, whoLine } from '../../src/lib/chat-thread';
import type { ChatItem } from '../../src/types/electron';

/**
 * src/lib/chat-thread.ts: the words of a chat's page in direction B (`B · Chats, a thread at work` and its states in
 * design/modern-a.pen), written failures first.
 *
 * A step is one tool call of the runner's, as services/chat-transcript.ts writes it (`Bash: <command>`, `Read <path>`,
 * `delegate_task -> <name>`, `<tool>: <first string>`), said as a line of the thread: an icon, what it did, and how long
 * until its next line. The ways it can fail:
 *  1. a command, a file or an agent is lost or cut: the step says less than the call it stands for;
 *  2. a file is named by its whole path, which pushes the line past the column; or a Windows path keeps its folders;
 *  3. a tool the parser does not know is dropped or mangled, rather than shown as Tars wrote it;
 *  4. a step's time is made up: across two sessions, without a next line, with a date that does not parse, or negative;
 *  5. a duration reads wrongly at a boundary: 59 s, 60 s, 59 min 59 s, an hour, or with an unpadded second;
 *  6. how long the ask has been open is wrong: an unpadded second, the hour never said, a negative span from a clock a
 *     little ahead, or an unparsable date;
 *  7. the head names the wrong one: the chat's title as the title when the chat has a runner, the runner's name twice,
 *     a line of meta with an empty part (`atlas-api ·  · main`), or a chat with no runner that claims somebody works;
 *  8. the line under the runner's name says a mode it is not in, or an empty part.
 */

const item = (n: number, at: string | null, o: Partial<ChatItem> = {}): ChatItem =>
  ({ id: `i${n}`, n, sessionId: 's1', at, kind: 'tool', text: 'Bash: ls', ...o });

describe('stepOf', () => {
  it('1. a command is run, whole', () => {
    expect(stepOf('Bash: npm run e2e -- --grep inbox')).toEqual({ icon: 'run', text: 'Ran npm run e2e -- --grep inbox' });
  });

  it('1, 2. a file read, edited or written is named by its own name', () => {
    expect(stepOf('Read /Users/x/atlas-api/src/Inbox.tsx')).toEqual({ icon: 'read', text: 'Read Inbox.tsx' });
    expect(stepOf('Edit /Users/x/atlas-api/src/Inbox.tsx')).toEqual({ icon: 'edit', text: 'Edited Inbox.tsx' });
    expect(stepOf('MultiEdit /a/b.ts')).toEqual({ icon: 'edit', text: 'Edited b.ts' });
    expect(stepOf('Write /a/notes.md')).toEqual({ icon: 'edit', text: 'Wrote notes.md' });
  });

  it('2. a Windows path keeps only its file name', () => {
    expect(stepOf('Read C:\\Users\\x\\atlas-api\\README.md')).toEqual({ icon: 'read', text: 'Read README.md' });
  });

  it('1. a search says what it looked for', () => {
    expect(stepOf('Grep: useOwnerInbox')).toEqual({ icon: 'search', text: 'Searched for useOwnerInbox' });
    expect(stepOf('Glob: src/**/*.tsx')).toEqual({ icon: 'search', text: 'Searched for src/**/*.tsx' });
  });

  it('1. a call to another agent names it', () => {
    expect(stepOf('delegate_task -> QA')).toEqual({ icon: 'delegate', text: 'Delegated to QA' });
    expect(stepOf('send_message -> Backend Two')).toEqual({ icon: 'delegate', text: 'Wrote to Backend Two' });
    expect(stepOf('start_agent -> QA')).toEqual({ icon: 'delegate', text: 'Started QA' });
    expect(stepOf('wait_for_agent -> QA')).toEqual({ icon: 'delegate', text: 'Waited for QA' });
  });

  it('3. a tool it does not know is shown as Tars wrote it', () => {
    expect(stepOf('WebFetch: https://example.com/a')).toEqual({ icon: 'other', text: 'WebFetch: https://example.com/a' });
    expect(stepOf('TodoWrite')).toEqual({ icon: 'other', text: 'TodoWrite' });
    expect(stepOf('Read')).toEqual({ icon: 'other', text: 'Read' });
  });
});

describe('durationWord', () => {
  it('5. seconds, then minutes with padded seconds, then hours with padded minutes', () => {
    expect(durationWord(2_000)).toBe('2s');
    expect(durationWord(59_999)).toBe('59s');
    expect(durationWord(60_000)).toBe('1m 00s');
    expect(durationWord(134_000)).toBe('2m 14s');
    expect(durationWord(3_599_000)).toBe('59m 59s');
    expect(durationWord(3_600_000)).toBe('1h 00m');
    expect(durationWord(3_900_000)).toBe('1h 05m');
  });

  it('4. nothing for a negative or unknown span', () => {
    expect(durationWord(-1)).toBe('');
    expect(durationWord(Number.NaN)).toBe('');
  });
});

describe('stepTime', () => {
  it('4. the time until the next line of the same session', () => {
    expect(stepTime(item(1, '2026-12-06T10:01:00.000Z'), item(2, '2026-12-06T10:01:38.000Z'))).toBe('38s');
  });

  it('4. no time without a next line, across sessions, or from a date that does not parse', () => {
    expect(stepTime(item(1, '2026-12-06T10:01:00.000Z'), undefined)).toBe('');
    expect(stepTime(item(1, '2026-12-06T10:01:00.000Z'), item(2, '2026-12-06T10:02:00.000Z', { sessionId: 's2' }))).toBe('');
    expect(stepTime(item(1, null), item(2, '2026-12-06T10:02:00.000Z'))).toBe('');
    expect(stepTime(item(1, '2026-12-06T10:01:00.000Z'), item(2, 'not a date'))).toBe('');
    expect(stepTime(item(1, '2026-12-06T10:02:00.000Z'), item(2, '2026-12-06T10:01:00.000Z'))).toBe('');
  });
});

describe('openFor', () => {
  const now = new Date('2026-12-06T10:05:00.000Z');
  it('6. minutes and padded seconds, then the hour', () => {
    expect(openFor('2026-12-06T10:04:18.000Z', now)).toBe('0:42');
    expect(openFor('2026-12-06T09:52:55.000Z', now)).toBe('12:05');
    expect(openFor('2026-12-06T08:59:00.000Z', now)).toBe('1h 06m');
  });

  it('6. a date a little ahead (a clock apart) reads 0:00, and one that does not parse, nothing', () => {
    expect(openFor('2026-12-06T10:06:00.000Z', now)).toBe('0:00');
    expect(openFor('nope', now)).toBe('');
    expect(openFor(undefined, now)).toBe('');
  });
});

describe('chatHead', () => {
  const chat = { title: 'Wires the inbox panel', projectPath: '/Users/x/atlas-api', number: 2 };
  it('7. with a runner: its name as the title, the chat\'s under it, and its project, CLI, model and branch', () => {
    expect(chatHead(chat, { name: 'Frontend', provider: 'claude', model: 'sonnet', branchName: 'feat/inbox' })).toEqual({
      meta: 'atlas-api · claude · sonnet · feat/inbox',
      title: 'Frontend',
      subtitle: 'Wires the inbox panel',
    });
  });

  it('7. no empty part in the meta, and no name said twice', () => {
    expect(chatHead({ ...chat, title: 'Main' }, { name: 'Main', provider: 'claude' })).toEqual({
      meta: 'atlas-api · claude',
      title: 'Main',
      subtitle: '',
    });
  });

  it('7. without a runner: the chat\'s title, its number, and nobody working', () => {
    expect(chatHead({ ...chat, title: 'Release notes', number: 5 }, null)).toEqual({
      meta: 'atlas-api · chat #5',
      title: 'Release notes',
      subtitle: 'A new chat. Nobody works in it yet.',
    });
  });
});

describe('whoLine', () => {
  it('8. its model, and its mode in words', () => {
    expect(whoLine({ model: 'sonnet', permissionMode: 'auto' })).toBe('sonnet · edits allowed');
    expect(whoLine({ model: 'opus', permissionMode: 'bypass' })).toBe('opus · every tool allowed');
    expect(whoLine({ permissionMode: 'normal' })).toBe('asks before each tool');
    expect(whoLine({ model: 'opus', permissionMode: 'plan' })).toBe('opus · plans, edits nothing');
    expect(whoLine({ model: 'opus' })).toBe('opus');
    expect(whoLine({})).toBe('');
  });
});
