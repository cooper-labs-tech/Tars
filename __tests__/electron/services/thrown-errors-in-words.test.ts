import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resumeInterrupted, type ResumeDeps } from '../../../electron/services/crash-resume';
import type { PreviousRun } from '../../../electron/services/run-state';
import { runCliUpdatePass, type CliUpdateContext } from '../../../electron/services/cli-updater';
import { moveNotesOut } from '../../../electron/utils/project-files';
import { NoTerminalLeft } from '../../../electron/core/pty-pool';

/**
 * Three places where Tars catches an error nobody needs the text of: each says its cause in Tars's words
 * (answerError, electron/utils/answer-error.ts), or keeps nothing of it, and logs the error whole.
 *
 * How it fails, written before the code:
 * 1. A launch that throws while Tars resumes the agents a stop cut short (services/crash-resume.ts): the outcome's
 *    reason and the resume's log line carry the error's text, a path or a code, rather than its cause in words. Or,
 *    over-corrected, a full machine's sentence (NoTerminalLeft) is lost, or a launch that answers its own failure
 *    loses its words (crash-resume.test.ts 11 keeps that one).
 * 2. An update that throws (services/cli-updater.ts): the pass's result and cli-updates.log, which sits under ~/.tars
 *    where every agent can read it, carry the error's text. Or the throw ends the pass before the next CLI.
 * 3. Notes that could not be moved out of a project's folder (utils/project-files.ts, moveNotesOut): its answer
 *    carries the fs error's text, which nobody reads and the log has already. Or, over-corrected, the answer no
 *    longer names the folder it left where it was.
 * 4. Notes that are not a folder (a file, a link): moveNotesOut answers a sentence in `left`, where a move that
 *    fails answers the folder, two shapes for one field that a later caller would read wrongly; and nothing logs why
 *    they stayed. Written in a later PR than 1 to 3.
 *
 * Planted: an error as fs throws it, its code, its message naming a file under ~/.tars-private. A thrown update is
 * planted in the context's environment, the first thing an update reads.
 */

const SECRET_FILE = '/Users/someone/.tars-private/api-token';
const planted = () => Object.assign(new Error(`EACCES: permission denied, open '${SECRET_FILE}'`), { code: 'EACCES', errno: -13, syscall: 'open', path: SECRET_FILE });
const DENIED = 'the system did not allow it';

function holdsNone(text: string | undefined): void {
  expect(text ?? '').not.toContain(SECRET_FILE);
  expect(text ?? '').not.toMatch(/EACCES|permission denied|tars-private/);
}

let root: string;
let errors: unknown[][];

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-thrown-words-test-')));
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args); });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('a thrown error nobody needs the text of', () => {
  const previous: PreviousRun = {
    startedAt: Date.now() - 3_600_000, lastWriteAt: Date.now(), resumedAndCrashedAgain: false,
    working: [{ agentId: 'w1', status: 'running', sessionId: 'sess-w1' }],
  } as PreviousRun;

  function resume(launch: ResumeDeps['launch'], logs: string[]) {
    return resumeInterrupted(previous, {
      agent: (id) => (id === 'w1' ? { id: 'w1', status: 'running', projectPath: root } : undefined),
      cliRunning: () => false,
      launch,
      typeNote: async () => true,
      sessionUp: async () => true,
      transcriptOf: () => undefined,
      tmpDirOf: () => undefined,
      log: (line) => logs.push(line),
    });
  }

  it('1. a launch that throws while resuming: the reason and the log line say its cause in words', async () => {
    const logs: string[] = [];
    const err = planted();
    const [outcome] = await resume(async () => { throw err; }, logs);

    expect(outcome).toMatchObject({ agentId: 'w1', how: 'failed' });
    holdsNone(outcome.why);
    expect(outcome.why).toContain(DENIED);
    holdsNone(logs.join('\n'));
    expect(logs.join('\n')).toMatch(new RegExp(`w1.*${DENIED}`));
    expect(errors.flat(), 'the error itself is logged whole').toContain(err);
  });

  it("1. a full machine's sentence stays the reason, word for word", async () => {
    const full = new NoTerminalLeft({ inUse: 511, max: 511, tars: 505 }, 'darwin');
    const [outcome] = await resume(async () => { throw full; }, []);

    expect(outcome).toEqual({ agentId: 'w1', how: 'failed', why: full.message });
  });

  it('2. an update that throws: the result and cli-updates.log say its cause in words, and the pass goes on', async () => {
    const log = path.join(root, 'cli-updates.log');
    const tmpDir = path.join(root, 'tmp');
    fs.mkdirSync(tmpDir);
    const err = planted();
    const env = new Proxy({}, { get: () => { throw err; }, has: () => { throw err; }, ownKeys: () => { throw err; } });
    const ctx = { home: path.join(root, 'home'), logFile: log, tmpDir, env } as unknown as CliUpdateContext;

    const results = await runCliUpdatePass([{ cli: 'amp', command: 'amp', inUse: true }, { cli: 'codex', command: 'codex', inUse: false }], ctx);

    expect(results.map(r => [r.cli, r.outcome])).toEqual([['amp', 'failed'], ['codex', 'skipped']]);
    holdsNone(results[0].detail);
    expect(results[0].detail).toContain(DENIED);
    const written = fs.readFileSync(log, 'utf8');
    holdsNone(written);
    expect(written).toMatch(new RegExp(`amp failed: .*${DENIED}`));
    expect(errors.flat(), 'the error itself is logged whole').toContain(err);
  });

  it('3. notes that could not be moved: the answer names the folder left, and nothing of the error', () => {
    const dir = path.join(root, 'tars-0123456789');
    const notes = path.join(dir, 'notes');
    fs.mkdirSync(notes, { recursive: true });
    fs.writeFileSync(path.join(notes, 'a.md'), 'kept');
    // reports/ is a file: the folder the notes go into cannot be made.
    fs.writeFileSync(path.join(dir, 'reports'), 'not a folder');

    const answer = moveNotesOut(dir);

    expect(answer).toEqual({ left: notes });
    expect(fs.readFileSync(path.join(notes, 'a.md'), 'utf8')).toBe('kept');
  });

  it('4. notes that are not a folder: the answer names them as a failed move does, and the log says why', () => {
    const warned: unknown[][] = [];
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warned.push(args); });
    const dir = path.join(root, 'tars-0123456789');
    const notes = path.join(dir, 'notes');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(notes, 'a file where the folder goes');

    expect(moveNotesOut(dir)).toEqual({ left: notes });
    expect(fs.readFileSync(notes, 'utf8')).toBe('a file where the folder goes');
    expect(warned.flat().join(' ')).toContain(`${notes} is not a folder`);
  });
});
