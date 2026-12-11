import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * No agent's electron-builder picks a signing identity from the keychain by itself (BAC-684, path 0 of
 * reports/release-signing/DEVID-AGENTS.md). On 02/12 an agent's bench build found the owner's Developer ID in the
 * login keychain and signed itself with no question asked: electron-builder looks for an identity whenever
 * CSC_IDENTITY_AUTO_DISCOVERY is not "false". Tars now hands every agent "false"; the release's own build turns it
 * back on (scripts/mac-signing.mjs signingEnv, tested in mac-signing.test.ts).
 *
 * A guard against the accident, not a boundary: an agent of the same account can still run codesign, or set the
 * variable back in its own command. The key on a hardware token is what closes it.
 *
 * Every way it can fail, written before the code (11/12):
 *  D1. An agent's terminal is started without CSC_IDENTITY_AUTO_DISCOVERY=false, for any of its CLIs.
 *  D2. A value from the caller's environment (Tars's own, or an agent that started this one, set to "true") takes
 *      it back.
 *  D3. codex, which hands its MCP servers only the variables it is told to (env_vars), is not told this one, so its
 *      MCP servers and what they start would look for an identity again.
 * Off macOS, electron-builder looks for no identity in a keychain, and nothing else reads the variable: it is set on
 * every system all the same (D1 runs on the CI's Linux and Windows), so that one environment is the same everywhere.
 */

const spawnCalls: Array<{ env: Record<string, string> }> = [];

vi.mock('node-pty', () => ({
  spawn: vi.fn((_shell: string, _args: string[], opts: { env: Record<string, string> }) => {
    spawnCalls.push({ env: opts.env });
    return { onData: vi.fn(), onExit: vi.fn(), kill: vi.fn(), write: vi.fn(), pid: 1, resize: vi.fn() };
  }),
}));
vi.mock('uuid', () => ({ v4: vi.fn(() => 'test-uuid') }));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: vi.fn(),
  Notification: vi.fn(),
}));
// Reached during a spawn; none of it is what these tests are about.
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../electron/utils/agents-tick', () => ({ scheduleTick: vi.fn() }));
vi.mock('../../../electron/services/agent-events', () => ({ emitAgentStatus: vi.fn() }));
vi.mock('../../../electron/services/tasmania-client', () => ({
  getTasmaniaStatus: vi.fn(async () => ({ status: 'stopped' })),
}));
vi.mock('../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));

import { initAgentPty, agents } from '../../../electron/core/agent-manager';
import { TARS_MCP_ENV } from '../../../electron/services/mcp-orchestrator-env';
import type { AgentStatus } from '../../../electron/types';

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-signing-discovery-cwd-'));
const agent = (id: string, provider: string) => ({
  id, status: 'idle', provider, projectPath: cwd, skills: [], output: [], lastActivity: new Date().toISOString(),
} as unknown as AgentStatus);

const saved = process.env.CSC_IDENTITY_AUTO_DISCOVERY;
beforeEach(() => {
  spawnCalls.length = 0;
  agents.clear();
});
afterEach(() => {
  if (saved === undefined) delete process.env.CSC_IDENTITY_AUTO_DISCOVERY;
  else process.env.CSC_IDENTITY_AUTO_DISCOVERY = saved;
});

describe("an agent's electron-builder does not find a signing identity by itself", () => {
  it.each(['claude', 'codex', 'gemini', 'opencode', 'deepseek'])('D1. a %s agent\'s terminal gets CSC_IDENTITY_AUTO_DISCOVERY=false', async provider => {
    await initAgentPty(agent(`a-${provider}`, provider), null, vi.fn(), vi.fn());
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0].env.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false');
  });

  it('D2. "true" in the environment it is started from does not take it back', async () => {
    process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'true';
    await initAgentPty(agent('a-true', 'claude'), null, vi.fn(), vi.fn());
    expect(spawnCalls[0].env.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false');
  });

  it('D3. codex is told to hand it to its MCP servers', () => {
    expect(TARS_MCP_ENV).toContain('CSC_IDENTITY_AUTO_DISCOVERY');
  });
});
