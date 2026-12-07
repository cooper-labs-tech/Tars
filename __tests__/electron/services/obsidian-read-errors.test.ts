import { describe, it, expect, vi, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readVaultFile } from '../../../electron/services/obsidian-service';

/**
 * A file of the Obsidian vault Tars could not read (obsidian:read-file, readVaultFile).
 *
 * How it fails, written before the code (batch 9, 2026-12-07):
 * 1. The answer is the error's own text: Node's message, with the file's path (so the home folder) and an errno. It
 *    must be Tars's sentence, with the cause in words when one fits and its code, and the error must reach the log.
 * 2. Tars's own refusals change: no vault configured, and a path outside the vault, keep their words.
 */

const vault = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-obsidian-read-')));
afterAll(() => fs.rmSync(vault, { recursive: true, force: true }));

describe('reading a file of the Obsidian vault', () => {
  it('1. a file that is gone: the sentence and the cause, nothing of the error, the error in the log', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const answer = readVaultFile(path.join(vault, 'notes', 'gone.md'), vault);
      expect(answer).toEqual({ error: 'Tars could not read this file of the vault: it was not found.', code: 'missing' });
      expect(logged).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'ENOENT' }));
    } finally {
      logged.mockRestore();
    }
  });

  it('2. no vault, and a path outside it: their words, as before', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(readVaultFile(path.join(vault, 'a.md'), '')).toEqual({ error: 'No Obsidian vault configured' });
      expect(readVaultFile(path.join(os.tmpdir(), 'elsewhere.md'), vault)).toEqual({ error: 'Access denied: path outside vault directory' });
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });
});
