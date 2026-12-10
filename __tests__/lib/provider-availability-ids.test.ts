import { describe, it, expect } from 'vitest';
import { computeProviderAvailability, PROVIDER_REGISTRY } from '../../src/lib/providers';
import { CLIS } from '../../src/lib/clis';

/**
 * computeProviderAvailability answers, by provider id, whether a provider can run. Its readers look an answer up by
 * the registry's id: ProviderAndModel takes `installedProviders[id] === true` as installed, MembersTable offers a
 * provider unless `availability[id] === false`.
 *
 * Written before the fix. The ways it can fail:
 * 1. A CLI detected on the machine is answered under its CLI Paths key (`qwencode`) instead of its provider id
 *    (`qwen-code`): the reader finds nothing under the id, and New agent shows Qwen Code not installed while it is.
 * 2. The same CLI not detected: no `false` under its id, so MembersTable, which reads a missing answer as available,
 *    offers a CLI that is not on the machine.
 * 3. Another provider of the registry has no answer under its id, the same slip elsewhere.
 * 4. A key that is no provider id (a CLI Paths key, a typo) is answered, which no reader ever looks up.
 * 5. A CLI's answer is read from another CLI's path key, so one CLI found makes another available.
 */

/** The CLIs Tars drives: each has a provider id and a CLI Paths key. */
const DRIVEN = CLIS.filter(c => c.provider !== null && c.pathKey !== null).map(c => ({ name: c.name, command: c.command, provider: c.provider as string, pathKey: c.pathKey as string }));
const FOUND: Record<string, string> = Object.fromEntries(DRIVEN.map(c => [c.pathKey, `/usr/local/bin/${c.command}`]));

describe('every CLI is answered under its provider id (1, 2, 5)', () => {
  it('covers the nine CLIs Tars drives', () => expect(DRIVEN.map(c => c.provider).sort()).toEqual(['amp', 'antigravity', 'claude', 'codex', 'gemini', 'grok', 'opencode', 'pi', 'qwen-code']));
  for (const cli of DRIVEN) {
    it(`${cli.name}: available when its path is found, under "${cli.provider}"`, () => {
      expect(computeProviderAvailability({ [cli.pathKey]: `/usr/local/bin/${cli.command}` }, {})[cli.provider]).toBe(true);
    });
    it(`${cli.name}: not available, and said so, when its path is not found`, () => {
      expect(computeProviderAvailability({}, {})[cli.provider]).toBe(false);
    });
    it(`${cli.name}: not made available by the other CLIs' paths`, () => {
      const others = { ...FOUND, [cli.pathKey]: '' };
      expect(computeProviderAvailability(others, {})[cli.provider]).toBe(false);
    });
  }
});

describe('the answers and the registry name the same providers (3, 4)', () => {
  it('answers every provider of the registry, as true or false', () => {
    const a = computeProviderAvailability({}, {});
    for (const p of PROVIDER_REGISTRY) expect(typeof a[p.id], p.id).toBe('boolean');
  });
  it('answers nothing that is not a provider id, but the legacy "local"', () => {
    const ids = new Set<string>(PROVIDER_REGISTRY.map(p => p.id));
    const stray = Object.keys(computeProviderAvailability(FOUND, {})).filter(k => !ids.has(k) && k !== 'local');
    expect(stray).toEqual([]);
  });
});
