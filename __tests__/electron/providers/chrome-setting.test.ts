import { describe, it, expect } from 'vitest';
import { posixWords } from '../../../electron/platform/posix-words';
import { ClaudeProvider } from '../../../electron/providers/claude-provider';

/**
 * Claude in Chrome follows Tars's Chrome setting both ways (guard G10 of the computer-use security plan, F10.1).
 *
 * Claude Code turns Claude in Chrome on by default once a user has used it (`claudeInChromeDefaultEnabled` in
 * ~/.claude.json, true on the maintainer's Mac when measured on 11/12), and it drives the user's real, signed-in
 * Chrome and sends its screenshots to the model. Tars passed `--chrome` when its setting was on and nothing when it
 * was off, so with the setting off every claude agent still had Chrome.
 *
 * How it fails, written before the code (2026-12-11):
 * 1. With the setting off (false or unset), the line carries no `--no-chrome`: the CLI's own default decides.
 * 2. With the setting on, the line carries no `--chrome`, or carries `--no-chrome`.
 * 3. A line carries both flags.
 * 4. The flag lands after `--`, where it would be read as part of the task.
 */

function wordsOf(chrome: boolean | undefined): string[] {
  const line = new ClaudeProvider().buildInteractiveCommand({
    binaryPath: 'claude', prompt: 'Fix the build', permissionMode: 'bypass', orchestratorMode: false, chrome,
  });
  return posixWords(line);
}

describe('Claude in Chrome follows the Chrome setting', () => {
  for (const off of [false, undefined]) {
    it(`1, 3, 4. setting ${String(off)}: --no-chrome, and no --chrome, before the task`, () => {
      const words = wordsOf(off);
      const end = words.indexOf('--');
      expect(words, 'the setting is off and the CLI default gives Chrome').toContain('--no-chrome');
      expect(words).not.toContain('--chrome');
      expect(words.indexOf('--no-chrome')).toBeLessThan(end);
    });
  }

  it('2, 3, 4. setting on: --chrome, and no --no-chrome, before the task', () => {
    const words = wordsOf(true);
    expect(words).toContain('--chrome');
    expect(words).not.toContain('--no-chrome');
    expect(words.indexOf('--chrome')).toBeLessThan(words.indexOf('--'));
  });
});
