import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }));

import { writeMemoryFileContent, createMemoryFile, deleteMemoryFile } from '../../../electron/services/memory-service';

/**
 * The Memory page's answers when a file of Claude Code's memory cannot be saved, created or deleted
 * (services/memory-service.ts), or the projects cannot be listed (handlers/memory-handlers.ts): Tars's sentence with
 * the cause in words (answerError, utils/answer-error.ts), never the error's own text, and the error in the log.
 *
 * How it fails, written before the code (batch 8 of the raw errors, 2026-12-07):
 * 1. A save the system refuses (a file made read-only) answers Node's message: its code and the file's absolute
 *    path, the home folder and so the account's name included, which the Memory page shows.
 * 2. A creation that fails (its memory folder cannot be made under a file) answers the same.
 * 3. A deletion that fails (the file gone meanwhile; on Windows, a file still held open after the wait, whose words
 *    name its full path) answers the same.
 * 4. The listing that fails answers its error's text. Planted in memory-handlers.test.ts, which stands in for the
 *    service.
 * 5. Over-correction: the cause Tars can name is lost (the system refused it, it was not found), the error is not
 *    logged, or Tars's own refusals lose their words (a path outside the projects folder, a name with a separator, a
 *    file that exists, MEMORY.md).
 *
 * Planted: the real service, in the suite's own home (setup/home-isolation.ts), on files made to fail.
 */

const projects = () => path.join(os.homedir(), '.claude', 'projects');
let memory: string;
let errored: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  memory = path.join(projects(), `-p-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, 'memory');
  fs.mkdirSync(memory, { recursive: true });
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Nothing of the error's own text: no path, no system code. */
function clean(answer: { error?: string }) {
  expect(answer.error ?? '').not.toContain(os.homedir());
  expect(answer.error ?? '').not.toMatch(/\bE[A-Z]{3,}\b/);
}

const loggedWhole = (code: string) => errored.mock.calls.flat().some((v: unknown) => (v as { code?: unknown })?.code === code);

describe('a memory file that cannot be saved, created or deleted', () => {
  it('1. a save the system refuses: the sentence and the cause in words, no path, the error logged', () => {
    const file = path.join(memory, 'notes.md');
    fs.writeFileSync(file, '# notes\n');
    fs.chmodSync(file, 0o444);
    try {
      const answer = writeMemoryFileContent(file, '# changed\n');
      expect(answer).toEqual({ success: false, error: 'Tars could not save this memory file: the system did not allow it.', code: 'denied' });
      clean(answer);
      expect(loggedWhole(process.platform === 'win32' ? 'EPERM' : 'EACCES')).toBe(true);
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });

  it('2. a creation whose folder cannot be made: the sentence and the cause in words, no path, the error logged', () => {
    const blocker = path.join(projects(), `-file-${process.pid}`);
    fs.writeFileSync(blocker, 'not a folder\n');
    const answer = createMemoryFile(path.join(blocker, 'memory'), 'notes.md', '# notes\n');
    expect(answer).toEqual({ success: false, error: 'Tars could not create this memory file: it was not found.', code: 'missing' });
    clean(answer);
    expect(errored).toHaveBeenCalled();
  });

  it('3. a deletion of a file gone meanwhile: the sentence and the cause in words, no path, the error logged', () => {
    const answer = deleteMemoryFile(path.join(memory, 'gone.md'));
    expect(answer).toEqual({ success: false, error: 'Tars could not delete this memory file: it was not found.', code: 'missing' });
    clean(answer);
    expect(loggedWhole('ENOENT')).toBe(true);
  });

  it("5. Tars's own refusals keep their words", () => {
    fs.writeFileSync(path.join(memory, 'kept.md'), '# kept\n');
    fs.writeFileSync(path.join(memory, 'MEMORY.md'), '# index\n');
    const outside = path.join(os.homedir(), 'elsewhere.md');
    expect(writeMemoryFileContent(outside, 'x')).toEqual({ success: false, error: 'Access denied: path outside Claude projects directory' });
    expect(createMemoryFile(memory, 'sub/notes.md')).toEqual({ success: false, error: 'Invalid file name' });
    expect(createMemoryFile(memory, 'kept.md')).toEqual({ success: false, error: 'File already exists' });
    expect(deleteMemoryFile(path.join(memory, 'MEMORY.md'))).toEqual({ success: false, error: 'Cannot delete the main MEMORY.md entrypoint' });
    expect(deleteMemoryFile(outside)).toEqual({ success: false, error: 'Access denied' });
    expect(errored).not.toHaveBeenCalled();
  });
});
