import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Why a file of Tars's own was unusable, in Tars's words (describeSecretFileError, electron/utils/secret-file.ts), and
 * chats.json's answers to the window that say it.
 *
 * The helper was made for the log: it answered the error's code (EACCES), 'not valid JSON' or the error's name, never
 * the file's text. Its answer now reaches the window too (chats.json's problem, a chat that could not be written), so
 * it says the cause as Tars names it everywhere (errorCode, because).
 *
 * How this can fail, written before the code:
 * 1. a code Tars has words for (EACCES, EPERM, ENOSPC, ENOENT, EBUSY) comes out as the code, not its words;
 * 2. a code Tars has no words for (EXDEV, EINVAL; EISDIR and EMFILE are named since QA's F1 on #847) comes out as
 *    the code, or as the error's name;
 * 3. a parser's refusal comes out with a byte of the file (its message quotes it: a cookie's name, a key's start), or
 *    as the parser's words ('not valid JSON', 'SyntaxError') rather than Tars's;
 * 4. the error's message (a path under the home) or its name (TypeError) reaches the text;
 * 5. what was thrown is no Error (a text holding a secret, null, undefined, an object with an exit status): the text
 *    comes out, or the helper throws;
 * 6. the cause sits under another error (`cause`), and is lost;
 * 7. the words do not fit where they go, in parentheses or after a colon: a capital, a closing period, a line break;
 * 8. chats.json as the window reads it: a file the system will not let Tars read, a file that is not a chats file and
 *    cannot be set aside, a write that fails: the problem and the write's reason hold the code, the message or a path,
 *    where they must say the cause in words; and the failed write's error is in no log, since the code it showed was
 *    its only trace. A file kept aside after a repair goes through the same helper.
 * 9. The log lines through the helper lose the code: for a code Tars has no words for (EXDEV, EINVAL), a log line says
 *    'an error Tars cannot name' and nothing more, where whoever reads the log needs the code. codeTag
 *    (utils/answer-error.ts) adds it beside the words, in a log line only: " (EISDIR)" for a code shaped as the
 *    system's (E then capitals and digits, or SQLITE_...), read through the causes as errorCode reads them, and nothing
 *    for anything else: never the message, the name, an exit status, a Node code (ERR_...), nor a code that holds more
 *    than a code. Or it reaches an answer: chats.json's problem stays words only, and the guard counts codeTag
 *    anywhere but a log line.
 *
 * chats.json is a real file under the test's home; `fs` throws what a case plants when one call reaches one path.
 */

const h = vi.hoisted(() => ({ plant: null as null | { call: string; at: string; err: unknown } }));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  /** `name`, which throws what the case planted when its first argument is the planted path. */
  const failing = (name: 'readFileSync' | 'renameSync' | 'writeFileSync') => (...args: unknown[]) => {
    const p = h.plant;
    if (p && p.call === name && String(args[0]) === p.at) throw p.err;
    return (actual[name] as (...a: unknown[]) => unknown)(...args);
  };
  const mocked = { ...actual, readFileSync: failing('readFileSync'), renameSync: failing('renameSync'), writeFileSync: failing('writeFileSync') };
  return { ...mocked, default: mocked };
});

import { describeSecretFileError } from '../../../electron/utils/secret-file';
import { codeTag } from '../../../electron/utils/answer-error';
import { rawErrorUses } from '../../../scripts/raw-error-flow.mjs';
import { createChatStore, type ChatError, type OrchestratorFacts } from '../../../electron/services/chats';

/** The words for a cause Tars cannot name. */
const NONE = 'an error Tars cannot name';
const SECRET_FILE = () => path.join(os.homedir(), '.tars-private', 'settings-secrets.json');
/** An error as fs throws it on a file under the home. */
const errno = (code: string, syscall = 'open') => Object.assign(
  new Error(`${code}: it failed, ${syscall} '${SECRET_FILE()}'`), { code, errno: -1, syscall, path: SECRET_FILE() });

/** Nothing the window must not read: the home, the error's code, its name, what was planted. */
function holdsNone(text: string, ...planted: string[]): void {
  expect(text).not.toContain(os.homedir());
  expect(text).not.toMatch(/\bE[A-Z]{2,}\b/);
  expect(text).not.toMatch(/Error\b/);
  for (const p of planted) expect(text).not.toContain(p);
}

const WORDS: Array<[string, string]> = [
  ['EACCES', 'the system did not allow it'],
  ['EPERM', 'the system did not allow it'],
  ['ENOSPC', 'the disk is full'],
  ['ENOENT', 'it was not found'],
  ['EBUSY', 'it was in use, so try again in a moment'],
];
let parsed: unknown;
try { JSON.parse('{"apiKey":"sk-planted-0042"'); } catch (err) { parsed = err; }
/** Every error the cases hand the helper, and its words. */
const ALL: Array<[string, () => unknown, string, string[]]> = [
  ...WORDS.map(([code, words]): [string, () => unknown, string, string[]] => [code, () => errno(code), words, [code]]),
  ...['EXDEV', 'EINVAL', 'EBADF'].map((code): [string, () => unknown, string, string[]] => [code, () => errno(code), NONE, [code]]),
  ['a parser quoting a cookie', () => new SyntaxError('Unexpected token \'e\', "es_session"... is not valid JSON'), 'what it read was not valid', ['es_session', 'JSON', 'Unexpected']],
  ['a parser quoting a key', () => parsed, 'what it read was not valid', ['sk-planted', 'JSON']],
  ['a TypeError naming a path', () => new TypeError(`Cannot read properties of undefined (reading '${SECRET_FILE()}')`), NONE, ['Cannot read', 'TypeError']],
  ['an Error with no code', () => new Error('the token sk-ant-planted-0042 was refused'), NONE, ['sk-ant', 'refused']],
  ['a text holding a secret', () => 'sk-ant-planted-0042', NONE, ['sk-ant']],
  ['null', () => null, NONE, []],
  ['undefined', () => undefined, NONE, []],
  ['an object with an exit status', () => ({ code: 128, message: `fatal: ${SECRET_FILE()}` }), NONE, ['128', 'fatal']],
  ['an object with a code Tars names', () => ({ code: 'EACCES' }), 'the system did not allow it', ['EACCES']],
  ['a cause one level down', () => new Error('could not save', { cause: errno('ENOSPC') }), 'the disk is full', ['ENOSPC', 'could not save']],
];

describe('why a file of Tars\'s own was unusable, in words', () => {
  it.each(WORDS)('1. %s: its words', (code, words) => {
    const said = describeSecretFileError(errno(code));
    expect(said).toBe(words);
    holdsNone(said, code);
  });

  it.each(['EXDEV', 'EINVAL', 'EBADF'])('2. %s: words, never the code nor the name', (code) => {
    const said = describeSecretFileError(errno(code));
    expect(said).toBe(NONE);
    holdsNone(said, code);
  });

  it('3. a parser\'s refusal: no byte of the file, nor the parser\'s words', () => {
    for (const err of [new SyntaxError('Unexpected token \'e\', "es_session"... is not valid JSON'), parsed]) {
      const said = describeSecretFileError(err);
      expect(said).toBe('what it read was not valid');
      holdsNone(said, 'es_session', 'sk-planted', 'JSON', 'Syntax');
    }
  });

  it('4, 5. no message, no name, no text thrown, and nothing thrown', () => {
    const thrown = ALL.filter(([, , words], i) => words === NONE && i >= WORDS.length + 3);
    expect(thrown.map(([what]) => what)).toEqual([
      'a TypeError naming a path', 'an Error with no code', 'a text holding a secret', 'null', 'undefined', 'an object with an exit status',
    ]);
    for (const [, made, , planted] of thrown) {
      let said = '';
      expect(() => { said = describeSecretFileError(made()); }).not.toThrow();
      expect(said).toBe(NONE);
      holdsNone(said, ...planted);
    }
  });

  it('6. a cause one level down', () => {
    expect(describeSecretFileError(new Error('could not save', { cause: errno('ENOSPC') }))).toBe('the disk is full');
    expect(describeSecretFileError({ code: 'EACCES' })).toBe('the system did not allow it');
  });

  it.each(ALL)('7. %s: a clause, with no capital, no period, one line', (_what, made, words, planted) => {
    const said = describeSecretFileError(made());
    expect(said).toBe(words);
    expect(said).toMatch(/^[a-z][^\n]*[^.\n]$/);
    holdsNone(said, ...planted);
  });
});

describe('chats.json, as the window reads it', () => {
  let file: string;
  let warned: ReturnType<typeof vi.spyOn>;
  let errored: ReturnType<typeof vi.spyOn>;
  const open = () => createChatStore({ file, now: () => Date.parse('2026-12-06T08:00:00.000Z'), newId: () => 'chat-1' });
  const orch = (): OrchestratorFacts => ({
    id: 'o1', projectPath: path.join(os.homedir(), 'projects', 'harbor'), createdAt: '2026-12-01T08:00:00.000Z',
    lastActivity: '2026-12-05T08:00:00.000Z', resumableSessionId: undefined,
  });
  const logged = () => [...warned.mock.calls, ...errored.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
  /** What the window reads of the store's problem: its detail, and the reason a change is refused with. */
  const told = (store: ReturnType<typeof open>) => {
    const refused = store.create({ projectPath: orch().projectPath, title: 'Two' }, [orch()]) as ChatError;
    return { problem: store.problem(), reason: refused.reason };
  };

  beforeEach(() => {
    h.plant = null;
    const dir = path.join(os.homedir(), '.tars');
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'chats.json');
    fs.rmSync(file, { force: true });
    fs.mkdirSync(orch().projectPath, { recursive: true });
    warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    h.plant = null;
    warned.mockRestore();
    errored.mockRestore();
  });

  it.each([
    ['EACCES', 'the system did not allow it'],
    ['EXDEV', NONE],
  ])('8. a file the system will not let Tars read (%s)', (code, words) => {
    fs.writeFileSync(file, JSON.stringify({ version: 1, numbers: {}, chats: [] }));
    h.plant = { call: 'readFileSync', at: file, err: errno(code, 'open') };
    const { problem, reason } = told(open());
    const detail = `chats.json could not be read (${words}): it is left as it is, and no chat can change until it can be read`;
    expect(problem).toMatchObject({ kind: 'unreadable', detail });
    expect(reason).toBe(`C${detail.slice(1)}.`);
    holdsNone(`${problem!.detail} ${reason}`, code);
  });

  it('8. a file that is not a chats file and cannot be set aside', () => {
    fs.writeFileSync(file, 'not a chats file');
    h.plant = { call: 'renameSync', at: file, err: errno('EPERM', 'rename') };
    const { problem, reason } = told(open());
    const detail = 'chats.json was not a chats file, and could not be set aside (the system did not allow it): it is left as it is, and no chat can change';
    expect(problem).toMatchObject({ kind: 'corrupt', detail });
    holdsNone(`${problem!.detail} ${reason}`, 'EPERM');
  });

  it.each([
    ['ENOSPC', 'the disk is full'],
    ['EINVAL', NONE],
  ])('8. a write that fails (%s), logged', (code, words) => {
    const store = open();
    store.ensureMains([orch()]);
    expect(store.problem()).toBeNull();
    const err = errno(code, 'open');
    h.plant = { call: 'writeFileSync', at: `${file}.tmp`, err };
    const answer = store.create({ projectPath: orch().projectPath, title: 'Two' }, [orch()]);
    expect(answer).toEqual({ error: 'write_failed', reason: `The chats file could not be written (${words}): nothing was changed.` });
    holdsNone((answer as ChatError).reason, code);
    expect(logged()).toContain(err.message);
  });

  it('9. chats.json put right but not written again: the log line keeps the code, the problem holds none', () => {
    // One record that does not hold: it is dropped, the file kept aside, then written again, which fails.
    fs.writeFileSync(file, JSON.stringify({ version: 1, numbers: {}, chats: [{ id: 42 }] }));
    h.plant = { call: 'writeFileSync', at: `${file}.tmp`, err: errno('EXDEV', 'open') };
    const problem = open().problem();
    expect(problem).toMatchObject({ kind: 'repaired', dropped: 1 });
    holdsNone(problem!.detail, 'EXDEV');
    expect(logged()).toContain(`[chats] chats.json could not be written again (${NONE} (EXDEV))`);
  });
});

describe('the code beside the words, in a log line only', () => {
  it.each([
    ['EISDIR', () => errno('EISDIR'), ' (EISDIR)'],
    ['EACCES', () => errno('EACCES'), ' (EACCES)'],
    ['SQLITE_BUSY', () => Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }), ' (SQLITE_BUSY)'],
    ['a cause one level down', () => new Error('could not save it', { cause: errno('EMFILE') }), ' (EMFILE)'],
  ])("9. codeTag: %s, a code shaped as the system's", (_what, made, tag) => {
    expect(codeTag(made())).toBe(tag);
  });

  it.each([
    ['a Node code', () => Object.assign(new TypeError('bad argument'), { code: 'ERR_INVALID_ARG_TYPE' })],
    ['an exit status', () => Object.assign(new Error('Command failed'), { code: 1 })],
    ['a code holding a path', () => Object.assign(new Error('x'), { code: `E${SECRET_FILE()}` })],
    ['a code holding words', () => Object.assign(new Error('x'), { code: 'EACCES for the key sk-live-PLANTED' })],
    ['a code in lower case', () => Object.assign(new Error('x'), { code: 'eacces' })],
    ["a parser's refusal", () => new SyntaxError('Unexpected token s in JSON at position 0: "sk-live-PLANTED"')],
    ['no code', () => new Error(`it failed at ${SECRET_FILE()}`)],
    ['a text', () => 'EACCES'],
    ['null', () => null],
    ['undefined', () => undefined],
  ])('9. codeTag: nothing for %s', (_what, made) => {
    expect(codeTag(made())).toBe('');
  });

  it('9. the guard counts codeTag anywhere but a log line', () => {
    const answered = 'try { f(); } catch (err) { return { error: `not saved (${describeSecretFileError(err)}${codeTag(err)})` }; }';
    const logged = 'try { f(); } catch (err) { console.error(`[x] not saved (${describeSecretFileError(err)}${codeTag(err)})`); return null; }';
    expect(rawErrorUses(answered, 'planted.ts')).toHaveLength(1);
    expect(rawErrorUses(logged, 'planted.ts')).toEqual([]);
  });
});
