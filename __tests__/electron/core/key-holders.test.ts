import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'node:os';

/**
 * Which agents hold a key of Tars's settings: the agents whose terminal, open now, was handed one in its
 * environment (core/key-holders.ts, noted by spawnAgentPty, the one function that opens an agent's terminal). The
 * load window reads it: a load window waits until no agent holding a key runs (the owner's decision of 07/12).
 *
 * Every way it can fail, written before the code (2026-12-07):
 *  K1. A terminal handed a key is not named: a key provider's (ANTHROPIC_AUTH_TOKEN, which the claude binary reads),
 *      a CLI's own (CODEX_API_KEY), one under a variable the user named for the CLI, or one inside a longer value (a
 *      CLI's whole config in one variable). Judged by the variables' names, the last two are missed.
 *  K2. Judged on the environment the caller built rather than the one the terminal got: an agent on an inference
 *      endpoint, whose key variable the endpoint proxy's token replaced (spawnAgentPty sets it last), is named though
 *      its terminal holds no key.
 *  K3. Judged on the settings as they are when asked rather than when the terminal opened: a key changed or cleared
 *      since is still in that terminal's environment, and its agent is no longer named.
 *  K4. A terminal still named after it exited (an agent stopped or asleep named for good, and no window would ever
 *      start again), or forgotten while it runs.
 *  K5. Every agent named: a secret too short to be a key ("1", "true", the flags every terminal gets) or an empty one
 *      matched against every value; or a terminal that holds none named.
 *  K6. A terminal of no agent (the quick terminal, a skill's runner) named; an agent with two terminals open (a
 *      restart's old one still exiting) named twice, or no longer named while one of them lives.
 * (The owner's decision of 07/12 for a window's whole length: a window ends when an agent holding a key starts.
 * Written before the code.)
 *  K7. A terminal holding a key opens and nobody is told, so a window running then runs on beside it: each one that
 *      opens must tell every listener (onKeyHolderStarted), with its agent, as it opens. It fails if a listener is not
 *      told, or is told of a terminal holding none or of no agent; if a listener that throws keeps the terminal from
 *      its exit handler (never forgotten), or the listeners after it from being told; or if one that stopped
 *      listening is still told.
 * Each through spawnAgentPty on darwin, linux and win32 (where the terminal is the CLI itself).
 */

type Exit = (e: { exitCode?: number; signal?: number }) => void;
const spawned: Array<{ env: Record<string, string>; exit: () => void }> = [];

vi.mock('node-pty', () => ({
  spawn: vi.fn((_shell: string, _args: string[], opts: { env: Record<string, string> }) => {
    const exits: Exit[] = [];
    const p = { onData: vi.fn(), onExit: vi.fn((cb: Exit) => { exits.push(cb); }), kill: vi.fn(), write: vi.fn(), pid: 4242, resize: vi.fn() };
    spawned.push({ env: opts.env, exit: () => { for (const cb of exits) cb({ exitCode: 0 }); } });
    return p;
  }),
}));
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() }, BrowserWindow: vi.fn(), Notification: vi.fn() }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
// The endpoint proxy's session of an agent on an endpoint: its token, in the variable its harness reads the key from.
const endpointEnv: { current: Record<string, string> } = { current: {} };
vi.mock('../../../electron/services/traces-runtime', () => ({
  openEndpointSession: vi.fn(() => ({ env: endpointEnv.current, ...(Object.keys(endpointEnv.current).length ? { token: 'endpoint-session' } : {}) })),
  closeEndpointSession: vi.fn(),
}));

import { spawnAgentPty } from '../../../electron/core/agent-pty';
import { agentsHoldingKeys, onKeyHolderStarted } from '../../../electron/core/key-holders';
import { saveSettingsSplit } from '../../../electron/services/settings-secrets';
import type { AppSettings } from '../../../electron/types';

const DS = 'ds-key-0123456789abcdef';
const CX = 'cx-key-fedcba9876543210';
const NAMED = 'pi-key-a1b2c3d4e5f6';

function keys(over: Partial<AppSettings> | Record<string, unknown> = {}): void {
  saveSettingsSplit({ deepSeekApiKey: DS, cliApiKeys: { codex: { key: CX }, pi: { key: NAMED, envVar: 'MY_PI_KEY' } }, ...over } as unknown as AppSettings);
}

function open(agentId: string | undefined, env: Record<string, string | undefined>): () => void {
  spawnAgentPty({
    binaryName: 'claude', shell: process.platform === 'win32' ? 'C:\\cli\\claude.exe' : '/bin/bash', args: process.platform === 'win32' ? [] : ['-l'],
    runsCommand: process.platform === 'win32', cwd: '/work/app', cols: 80, rows: 24,
    env: { PATH: '/usr/bin', ...(agentId ? { CLAUDE_AGENT_ID: agentId } : {}), ...env },
  });
  return spawned[spawned.length - 1].exit;
}

const realPlatform = process.platform;
const pin = (p: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: p, configurable: true });

describe.each(['darwin', 'linux', 'win32'] as const)('on %s', (platform) => {
  const exits: Array<() => void> = [];
  const opened = (agentId: string | undefined, env: Record<string, string | undefined>) => {
    const exit = open(agentId, env);
    exits.push(exit);
    return exit;
  };

  beforeEach(() => {
    pin(platform);
    spawned.length = 0;
    endpointEnv.current = {};
    keys();
  });
  afterEach(() => {
    // Every terminal of the case exits, so the next case starts with none open.
    for (const exit of exits.splice(0)) exit();
    pin(realPlatform);
  });

  it('K1: a key provider\'s key, a CLI\'s own, one under a variable the user named, and one inside a longer value', () => {
    opened('a-provider', { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: DS, ANTHROPIC_API_KEY: '' });
    opened('a-codex', { CODEX_API_KEY: CX });
    opened('a-named', { MY_PI_KEY: NAMED });
    opened('a-config', { OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { x: { options: { apiKey: DS } } } }) });
    opened('a-plain', { HOME: '/Users/someone', TERM: 'xterm-256color' });
    expect(agentsHoldingKeys()).toEqual(['a-provider', 'a-codex', 'a-named', 'a-config']);
  });

  it('K2: the environment the terminal got decides: the endpoint proxy\'s token in place of the key is no key', () => {
    endpointEnv.current = { OPENAI_API_KEY: 'tars-endpoint-session-token-0001' };
    opened('a-endpoint', { OPENAI_API_KEY: CX });
    expect(spawned[spawned.length - 1].env.OPENAI_API_KEY).toBe('tars-endpoint-session-token-0001');
    expect(agentsHoldingKeys()).toEqual([]);
  });

  it('K3: the settings when the terminal opened decide: a key changed or cleared since still names it', () => {
    opened('a-provider', { ANTHROPIC_AUTH_TOKEN: DS });
    keys({ deepSeekApiKey: 'ds-key-rotated-99999999' });
    expect(agentsHoldingKeys()).toEqual(['a-provider']);
    saveSettingsSplit({} as AppSettings);
    expect(agentsHoldingKeys()).toEqual(['a-provider']);
  });

  it('K4: named while its terminal runs, and no longer once it exited', () => {
    const exit = opened('a-provider', { ANTHROPIC_AUTH_TOKEN: DS });
    expect(agentsHoldingKeys()).toEqual(['a-provider']);
    exit();
    expect(agentsHoldingKeys()).toEqual([]);
  });

  it('K5: a secret too short to be a key, or an empty one, names nobody', () => {
    keys({ deepSeekApiKey: '1', moonshotApiKey: '', zhipuApiKey: 'true', cliApiKeys: {} });
    opened('a-flags', { CLAUDE_CODE_DISABLE_MOUSE_CLICKS: '1', DISABLE_AUTOUPDATER: '1', FORCE_COLOR: 'true', EMPTY: '' });
    expect(agentsHoldingKeys()).toEqual([]);
  });

  it('K6: a terminal of no agent is nobody\'s; an agent with two terminals is named once, while either lives', () => {
    opened(undefined, { ANTHROPIC_AUTH_TOKEN: DS });
    const first = opened('a-provider', { ANTHROPIC_AUTH_TOKEN: DS });
    const second = opened('a-provider', { ANTHROPIC_AUTH_TOKEN: DS });
    expect(agentsHoldingKeys()).toEqual(['a-provider']);
    first();
    expect(agentsHoldingKeys()).toEqual(['a-provider']);
    second();
    expect(agentsHoldingKeys()).toEqual([]);
  });

  it('K7: each terminal holding a key that opens tells every listener, with its agent; a listener that throws keeps nothing back', () => {
    const told: string[] = [];
    const after: string[] = [];
    const stops = [
      onKeyHolderStarted((id) => { told.push(id); }),
      onKeyHolderStarted(() => { throw new Error('a listener failed'); }),
      onKeyHolderStarted((id) => { after.push(id); }),
    ];
    try {
      opened('a-plain', { TERM: 'xterm-256color' });
      opened(undefined, { ANTHROPIC_AUTH_TOKEN: DS });
      expect(told).toEqual([]);
      const exit = opened('a-provider', { ANTHROPIC_AUTH_TOKEN: DS });
      opened('a-codex', { CODEX_API_KEY: CX });
      expect(told).toEqual(['a-provider', 'a-codex']);
      expect(after).toEqual(['a-provider', 'a-codex']);
      // The throw kept the terminal from nothing: its exit still forgets it.
      exit();
      expect(agentsHoldingKeys()).toEqual(['a-codex']);
      // One that stopped listening is told nothing more; the others are.
      stops[0]();
      opened('a-named', { MY_PI_KEY: NAMED });
      expect(told).toEqual(['a-provider', 'a-codex']);
      expect(after).toEqual(['a-provider', 'a-codex', 'a-named']);
    } finally {
      for (const stop of stops) stop();
    }
  });
});
