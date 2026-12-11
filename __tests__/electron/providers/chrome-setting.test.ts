import { describe, it, expect } from 'vitest';
import { posixWords } from '../../../electron/platform/posix-words';

/**
 * No agent uses Claude in Chrome (the owner's decision of 11/12: « ce que je veux c'est que les agents, quel que
 * soit le cli derrière, utilisent le browser qu'on a intégré dans tars, pas de browser externe via claude in
 * chrome »). Claude in Chrome drives the user's real, signed-in Chrome and sends its screenshots to the model, and
 * Claude Code turns it on by default once a user has used it (`claudeInChromeDefaultEnabled` in ~/.claude.json,
 * true on the maintainer's Mac when measured on 11/12). Agents browse through Tars's integrated browser instead;
 * the Chrome setting becomes that browser's switch, and no longer turns Claude in Chrome on.
 *
 * How it fails, written before the code (2026-12-11):
 * 1. A claude agent's line carries no `--no-chrome`: the CLI's own default decides.
 * 2. With the Chrome setting on, the line carries `--chrome` (Claude in Chrome turned on by Tars itself).
 * 3. A line carries both flags.
 * 4. The flag lands after `--`, where it would be read as part of the task.
 * 5. One of the providers that run the claude binary, or one role (worker, orchestrator), builds a line without it.
 */

describe('no agent of the claude binary gets Claude in Chrome', () => {
  it('1 to 5. every provider, both roles, the Chrome setting on, off or unset: --no-chrome, never --chrome, before the task', async () => {
    const { getAllProviders } = await import('../../../electron/providers');
    const providers = getAllProviders().filter(p => p.binaryName === 'claude');
    expect(providers.length).toBeGreaterThanOrEqual(14);
    for (const provider of providers) {
      for (const orchestratorMode of [false, true]) {
        for (const chrome of [true, false, undefined]) {
          const words = posixWords(provider.buildInteractiveCommand({
            binaryPath: 'claude', prompt: 'Fix the build', permissionMode: 'bypass', orchestratorMode, chrome,
          }));
          const at = `${provider.id}, ${orchestratorMode ? 'orchestrator' : 'worker'}, chrome ${String(chrome)}`;
          expect(words, `${at}: Claude in Chrome left to the CLI's default`).toContain('--no-chrome');
          expect(words, `${at}: Claude in Chrome turned on by Tars`).not.toContain('--chrome');
          expect(words.indexOf('--no-chrome'), `${at}: after the task's separator`).toBeLessThan(words.indexOf('--'));
        }
      }
    }
  });
});
