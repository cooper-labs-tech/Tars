import { describe, it, expect, afterEach } from 'vitest';
import type * as pty from 'node-pty';
import { spawnAgentPty } from '../../../electron/core/agent-pty';
import { openTerminals } from '../../../electron/core/pty-spawn';
import { setLoadSandboxResolver, loadSandboxWrap, LOAD_SESSION_MARK } from '../../../electron/core/load-sandbox-env';
import { LoadSandboxRefused } from '../../../electron/services/load-sandbox';
import { skipOnWindows } from '../../setup/platform-limits';
import { API_PORT } from '../../../electron/constants';

/**
 * Whether an agent's terminal is a load arrival's, and so runs sandboxed or not at all (the load-window sandbox plan's
 * C5): decided in spawnAgentPty, the one function that starts an agent's terminal, whoever calls it (a launch, a
 * restart, a wake, the bots, the API).
 *
 * How it fails, written before the code:
 *  E1. A terminal whose environment Tars built for a load session (the mark loadTerminalEnv sets) opens unsandboxed:
 *      when no resolver is registered, when the resolver does not know the agent as a load agent, or with no agent id.
 *      Each must refuse.
 *  E2. A load agent's terminal opens unsandboxed because its caller built its environment another way (no mark): the
 *      agent's record decides, and its arrival's wrap applies.
 *  E3. The resolver's refusal (no arrival prepared, a platform with no sandbox) is swallowed, and the terminal opens.
 *  E4. Any other agent's terminal is wrapped or refused.
 *  E5. In spawnAgentPty: the wrap is not what node-pty runs, or a refused terminal is opened anyway (a terminal of the
 *      pool spent, a process started).
 *  E6. (The arrival's gate, services/load-gate.ts, written before the code.) A load terminal's CLAUDE_MGR_API_URL
 *      names Tars's API, which its sandbox does not reach, rather than its arrival's gate; or another agent's names
 *      anything but the API.
 */

const wrapEnv = (file: string, args: string[]) => ({ file: '/usr/bin/env', args: ['TARS_WRAPPED=1', file, ...args] });
const loadTerm = { wrap: wrapEnv, apiUrl: 'http://127.0.0.1:41002' };

afterEach(() => { setLoadSandboxResolver(undefined); });

describe('the decision', () => {
  it('E1: the mark with no resolver, no load agent, or no agent id refuses', () => {
    const marked = { [LOAD_SESSION_MARK]: '1' };
    expect(() => loadSandboxWrap('a1', marked)).toThrow(LoadSandboxRefused);
    setLoadSandboxResolver(() => null);
    expect(() => loadSandboxWrap('a1', marked)).toThrow(LoadSandboxRefused);
    expect(() => loadSandboxWrap(undefined, marked)).toThrow(LoadSandboxRefused);
  });

  it('E2: a load agent\'s record wraps its terminal, marked or not', () => {
    setLoadSandboxResolver(id => (id === 'load-1' ? loadTerm : null));
    expect(loadSandboxWrap('load-1', {})).toBe(loadTerm);
    expect(loadSandboxWrap('load-1', { [LOAD_SESSION_MARK]: '1' })).toBe(loadTerm);
  });

  it('E3: the resolver\'s refusal reaches the caller', () => {
    setLoadSandboxResolver(() => { throw new LoadSandboxRefused('no arrival prepared'); });
    expect(() => loadSandboxWrap('load-1', {})).toThrow('no arrival prepared');
  });

  it('E4: another agent\'s terminal, or a shell of no agent, is neither wrapped nor refused', () => {
    expect(loadSandboxWrap('a1', {})).toBeNull();
    expect(loadSandboxWrap(undefined, {})).toBeNull();
    setLoadSandboxResolver(() => null);
    expect(loadSandboxWrap('a1', {})).toBeNull();
  });
});

const posix = () => skipOnWindows('a load arrival\'s terminal is refused on Windows (load-sandbox.ts)');

describe.skipIf(posix())('E5: in spawnAgentPty, a real terminal', () => {
  const opened: pty.IPty[] = [];
  afterEach(() => { for (const t of opened.splice(0)) { try { t.kill(); } catch { /* gone */ } } });
  const env = (over: Record<string, string>) => ({ PATH: '/usr/bin:/bin', HOME: process.env.HOME, TERM: 'xterm-256color', ...over });

  it('a load agent\'s terminal runs what its wrap says, its API its gate (E6)', async () => {
    setLoadSandboxResolver(id => (id === 'load-1' ? loadTerm : null));
    const t = spawnAgentPty({
      binaryName: 'qwen', shell: '/bin/sh', args: ['-c', 'echo "wrapped=${TARS_WRAPPED:-no} api=${CLAUDE_MGR_API_URL}"'], runsCommand: true, cwd: '/tmp', cols: 80, rows: 24,
      env: env({ CLAUDE_AGENT_ID: 'load-1', CLAUDE_MGR_API_URL: `http://127.0.0.1:${API_PORT}` }),
    });
    opened.push(t);
    let out = '';
    t.onData(d => { out += d; });
    await new Promise<void>(resolve => t.onExit(() => resolve()));
    expect(out).toContain('wrapped=1 api=http://127.0.0.1:41002');
  }, 20_000);

  it('a marked terminal with no arrival opens nothing', () => {
    const before = openTerminals();
    expect(() => spawnAgentPty({
      binaryName: 'qwen', shell: '/bin/sh', args: ['-c', 'echo opened'], runsCommand: true, cwd: '/tmp', cols: 80, rows: 24,
      env: env({ CLAUDE_AGENT_ID: 'load-2', [LOAD_SESSION_MARK]: '1' }),
    })).toThrow(LoadSandboxRefused);
    expect(openTerminals()).toBe(before);
  });

  it('another agent\'s terminal is untouched', async () => {
    setLoadSandboxResolver(() => null);
    const t = spawnAgentPty({
      binaryName: 'claude', shell: '/bin/sh', args: ['-c', 'echo "wrapped=${TARS_WRAPPED:-no} api=${CLAUDE_MGR_API_URL}"'], runsCommand: true, cwd: '/tmp', cols: 80, rows: 24,
      env: env({ CLAUDE_AGENT_ID: 'a1' }),
    });
    opened.push(t);
    let out = '';
    t.onData(d => { out += d; });
    await new Promise<void>(resolve => t.onExit(() => resolve()));
    expect(out).toContain(`wrapped=no api=http://127.0.0.1:${API_PORT}`);
  }, 20_000);
});
