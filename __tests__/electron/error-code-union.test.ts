import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The codes a failure's answer may carry are written twice: main's ErrorCode (electron/utils/answer-error.ts), and the
 * window's copy (src/types/electron.d.ts), since the window cannot import electron/. Nothing but this test keeps the
 * two the same.
 *
 * How it fails, written before its cases:
 * 1. Main answers a code the window's type does not hold: the window, typed against its copy, never meets it.
 * 2. The window's copy holds a code main never answers: one main dropped, or one only the window added.
 * 3. A code is written twice in one union, and a count compared instead of the codes passes a swap.
 * 4. The test reads nothing and passes: a union renamed, moved or written over several lines, read as two empty lists.
 *    Each side must be found, and must hold the codes batch 0 started with.
 */

const ROOT = join(__dirname, '..', '..');
const BATCH_0 = ['denied', 'missing', 'disk-full', 'busy', 'malformed', 'offline', 'timeout', 'not-installed'];

/** The codes of `export type ErrorCode = ...;` in a file, in order, or a failure naming the file. */
function codesIn(file: string): string[] {
  const text = readFileSync(join(ROOT, file), 'utf-8');
  const union = /export type ErrorCode\s*=\s*([^;]+);/.exec(text);
  if (!union) throw new Error(`${file} holds no \`export type ErrorCode = ...;\``);
  return [...union[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
}

describe('the window\'s ErrorCode and main\'s', () => {
  const main = codesIn('electron/utils/answer-error.ts');
  const window = codesIn('src/types/electron.d.ts');

  it('4. both are found, and hold the codes batch 0 started with', () => {
    for (const codes of [main, window]) expect(codes).toEqual(expect.arrayContaining(BATCH_0));
  });

  it('3. neither writes a code twice', () => {
    expect(new Set(main).size).toBe(main.length);
    expect(new Set(window).size).toBe(window.length);
  });

  it('1, 2. they hold the same codes', () => {
    expect([...window].sort(), 'src/types/electron.d.ts against electron/utils/answer-error.ts').toEqual([...main].sort());
  });
});
