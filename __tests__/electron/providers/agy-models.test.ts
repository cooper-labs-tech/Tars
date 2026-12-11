import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * An agy agent is offered, and started on, only the models its account runs (BAC-701).
 *
 * Measured on the owner's real, signed-in agy 1.5.28 on 2026-12-11 (reports/antigravity/MEASURE-REAL.md and
 * NEXT-STEPS.md): his personal account runs Gemini 4 Hydrogen alone, and agy refuses any other slug at its start
 * ("invalid model selection ... not recognized", exit 1). `agy models` prints the account's list, one
 * `slug<TAB>name` line per model, a spinner on stderr, in about 2 s (it asks Google's server). With an API key it
 * refuses ("Please sign in to view available models"), and the slugs Tars lists ran there.
 *
 * How it fails, written before the code:
 * A1. `agy models`' output misread: a model lost, its name cut at a space, the spinner or a message taken for one.
 * A2. The list read again at every call (2 s each, a server call), or never again once read: a sign-in to another
 *     account, or a plan that changed, stays unseen for the run.
 * A3. A failure of `agy models` (not signed in, an API key, agy missing, no network) taken for an empty account: every
 *     model refused. It must read as unknown, and then any model goes, as before.
 * A4. A launch with a model the account does not run passes `--model` all the same: agy exits at its start. It must
 *     start on agy's own choice, and the agent be told which model was refused and why.
 * A5. A launch reads no list first: the guard never knows the account's models (prepareLaunch, the real `agy models`
 *     of the agent's CLI path, here a stand-in that prints what agy 1.5.28 printed).
 * A6. update_agent (the API's and the window's) saves a model the account does not run: the next launch would drop
 *     it, and the orchestrator that asked is never told. It must be refused, with the account's models, nothing saved.
 * A7. A model the account runs, or any model when the list is unknown, refused.
 */

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd() }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { parseAgyModels, agyAccountModels, agyModelRefusal, onAgyModelRefused, resetAgyModels } from '../../../electron/providers/agy-models';
import { AntigravityProvider } from '../../../electron/providers/antigravity-provider';
import { updateAgent } from '../../../electron/core/agent-update';
import { agents } from '../../../electron/core/agent-manager';
import type { AgentStatus } from '../../../electron/types';

/** What `agy models` printed on the owner's account (stdout; the spinner went to stderr). */
const OWNERS = 'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)\ngemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n';

/** A stand-in agy on disk: `agy models` prints `out` and exits `code`. */
function standIn(out: string, code = 0): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-models-'));
  const bin = path.join(dir, 'agy');
  fs.writeFileSync(bin, `#!/bin/sh\nif [ "$1" = models ]; then printf 'Fetching available models...' >&2; printf '%s' '${out.replace(/'/g, "'\\''")}'; exit ${code}; fi\nexit 0\n`, { mode: 0o755 });
  return bin;
}
const posix = process.platform !== 'win32';

beforeEach(() => {
  resetAgyModels();
  agents.clear();
});

describe('the account\'s models, from `agy models`', () => {
  it('A1. every line read whole, names with spaces kept, nothing else taken for a model', () => {
    expect(parseAgyModels(`Fetching available models...\n${OWNERS}\n\n`)).toEqual([
      { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
      { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
      { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
      { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
    ]);
    expect(parseAgyModels('Error: Please sign in to view available models.\n')).toEqual([]);
  });

  it.skipIf(!posix)('A2. read once, kept for a while, read again after', async () => {
    let now = 1_000_000;
    const bin = standIn(OWNERS);
    expect((await agyAccountModels(bin, { now: () => now })).map(m => m.id)).toContain('gemini-4-hydrogen-low');
    fs.writeFileSync(bin, '#!/bin/sh\nprintf "gemini-4-neon-high\\tGemini 4 Neon (High)\\n"\n', { mode: 0o755 });
    expect((await agyAccountModels(bin, { now: () => now })).map(m => m.id), 'read again at once').toContain('gemini-4-hydrogen-low');
    now += 11 * 60_000;
    expect((await agyAccountModels(bin, { now: () => now })).map(m => m.id), 'never read again').toEqual(['gemini-4-neon-high']);
  });

  it.skipIf(!posix)('A3. a failure reads as unknown: no list, and any model goes', async () => {
    expect(await agyAccountModels(standIn('Error: Please sign in to view available models.\n', 1))).toEqual([]);
    expect(agyModelRefusal('gemini-4-neon-high')).toBeUndefined();
    expect(await agyAccountModels(path.join(os.tmpdir(), 'no-such-agy-here'))).toEqual([]);
    expect(agyModelRefusal('gemini-4-neon-high')).toBeUndefined();
  });
});

describe('a launch (A4, A5, A7)', () => {
  it.skipIf(!posix)('drops a model the account does not run, says so, and keeps one it runs', async () => {
    const provider = new AntigravityProvider();
    const bin = standIn(OWNERS);
    const told: Array<[string, string]> = [];
    onAgyModelRefused((agentId, sentence) => told.push([agentId, sentence]));
    await provider.prepareLaunch?.(bin, 'auto');
    const refused = provider.buildInteractiveCommand({ agentId: 'ag', binaryPath: bin, model: 'gemini-4-neon-high', permissionMode: 'auto' } as never);
    expect(refused).not.toContain('--model');
    expect(told).toHaveLength(1);
    expect(told[0][0]).toBe('ag');
    expect(told[0][1]).toMatch(/gemini-4-neon-high/);
    expect(told[0][1]).toMatch(/gemini-4-hydrogen-high/);
    const kept = provider.buildInteractiveCommand({ agentId: 'ag', binaryPath: bin, model: 'gemini-4-hydrogen-medium', permissionMode: 'auto' } as never);
    expect(kept).toContain("--model 'gemini-4-hydrogen-medium'");
  });

  it('passes any model while the account\'s list is unknown', () => {
    const provider = new AntigravityProvider();
    const command = provider.buildInteractiveCommand({ agentId: 'ag', binaryPath: '/x/agy', model: 'gemini-4-neon-high', permissionMode: 'auto' } as never);
    expect(command).toContain("--model 'gemini-4-neon-high'");
  });
});

describe('update_agent (A6)', () => {
  it.skipIf(!posix)('refuses a model the account does not run, with its models, and saves nothing', async () => {
    await agyAccountModels(standIn(OWNERS));
    const agent = { id: 'ag', name: 'Gem', provider: 'antigravity', status: 'running', projectPath: os.tmpdir(), skills: [], output: [], lastActivity: '', model: 'gemini-4-hydrogen-high' } as unknown as AgentStatus;
    agents.set('ag', agent);
    const refused = await updateAgent({ id: 'ag', model: 'gemini-4-neon-high' });
    expect(refused).toMatchObject({ success: false });
    expect((refused as { error: string }).error).toMatch(/gemini-4-neon-high/);
    expect((refused as { error: string }).error).toMatch(/gemini-4-hydrogen-medium/);
    expect(agent.model).toBe('gemini-4-hydrogen-high');
    const kept = await updateAgent({ id: 'ag', model: 'gemini-4-hydrogen-low' });
    expect(kept).toMatchObject({ success: true });
    expect(agent.model).toBe('gemini-4-hydrogen-low');
  });
});
