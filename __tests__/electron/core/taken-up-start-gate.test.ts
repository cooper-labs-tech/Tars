import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * A conversation of the user's taken up as an agent is checked again at its first start, whoever starts it (the
 * Audit's B.6 and E.1 on #903, 3.0.0's 30-day take-up): the gate in electron/core/agent-launch.ts, which
 * handlers/conversations-handlers.ts sets, and which launchAgent (the window's start, a team, a wake) and
 * spawnAgentSession (delegate_task, /run-task, start_agent, /start) both consult. Written before the code.
 *
 * How it fails:
 * 1. Started by the window, a taken-up agent whose conversation is open in another terminal gets a second writer:
 *    the start is refused, with why, and nothing is launched.
 * 2. Started by a task (spawnAgentSession: /start, delegate_task), it skips the check: the route answers the
 *    reason, 409, and spawns nothing.
 * 3. With no gate set, or an agent the gate lets through, a start is held up.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn(() => ({ onData: vi.fn(), onExit: vi.fn(), kill: vi.fn(), write: vi.fn(), pid: 1 })) }));
vi.mock('uuid', () => ({ v4: vi.fn(() => 'test-uuid') }));
vi.mock('electron', () => ({
  app: { getPath: () => '/Users/test' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
}));
vi.mock('../../../electron/core/agent-manager', () => ({
  agents: new Map(),
  saveAgents: vi.fn(),
  initAgentPty: vi.fn(),
  killStalePty: vi.fn(),
  ensureProjectTrusted: vi.fn(),
  appendAgentOutput: vi.fn(),
  armTaskStartWatch: vi.fn(),
}));
vi.mock('../../../electron/core/pty-manager', () => ({
  ptyProcesses: new Map(),
  writeProgrammaticInput: vi.fn(),
  rememberTerminalOwner: vi.fn(),
}));
vi.mock('../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));

import { EventEmitter } from 'events';
import * as pty from 'node-pty';
import { launchAgent, registerAgentLauncher, setStartGate } from '../../../electron/core/agent-launch';
import { noteApiPhase } from '../../../electron/core/api-listening';
import { registerAgentRoutes } from '../../../electron/services/api-routes/agent-routes';
import { agents } from '../../../electron/core/agent-manager';
import type { RouteApp, RouteContext, RouteRequest } from '../../../electron/services/api-routes/types';
import type { AgentStatus, AppSettings } from '../../../electron/types';

const REASON = 'Its conversation is open in another terminal: close it there, then start this agent.';

afterEach(() => {
  setStartGate(undefined);
  registerAgentLauncher(undefined as never);
});

describe('a taken-up agent\'s first start', () => {
  it('1. the window\'s start: refused with why, nothing launched', async () => {
    const launcher = vi.fn(async () => ({ success: true }));
    registerAgentLauncher(launcher as never);
    setStartGate(async agentId => (agentId === 'taken' ? REASON : null));
    expect(await launchAgent('taken', '')).toEqual({ success: false, error: REASON });
    expect(launcher).not.toHaveBeenCalled();
  });

  it('2. a task\'s start (/start, through spawnAgentSession): 409 with why, nothing spawned', async () => {
    noteApiPhase('listening');
    vi.mocked(pty.spawn).mockClear();
    const agent = {
      id: 'taken', status: 'idle', projectPath: '/test/project', skills: [], output: [], lastActivity: '', provider: 'codex', permissionMode: 'auto',
      takenUpFrom: { provider: 'codex', sessionId: '019b0000-1111-7aaa-8bbb-222233334444', title: null, at: '2026-12-11T00:00:00Z' },
    } as unknown as AgentStatus;
    agents.set('taken', agent);
    const asked: string[] = [];
    setStartGate(async agentId => { asked.push(agentId); return REASON; });
    const routes: { method: string; pattern: string | RegExp; handler: (...a: unknown[]) => unknown }[] = [];
    const app = { add(method: string, pattern: string | RegExp, handler: (...a: unknown[]) => unknown) { routes.push({ method, pattern, handler }); },
      get(p: string, h: never) { this.add('GET', p, h); }, post(p: string, h: never) { this.add('POST', p, h); },
      put(p: string, h: never) { this.add('PUT', p, h); }, delete(p: string, h: never) { this.add('DELETE', p, h); }, routes: [] } as unknown as RouteApp;
    const appSettings = {} as AppSettings;
    const ctx = { getAppSettings: () => appSettings, appSettings, agentStatusEmitter: new EventEmitter(), handleStatusChangeNotificationCallback: vi.fn() } as unknown as RouteContext;
    registerAgentRoutes(app, ctx);
    const start = routes.find(r => r.method === 'POST' && String(r.pattern).includes('\\/start'))!.handler;
    const sendJson = vi.fn();
    await start({ params: { id: 'taken' }, body: { prompt: 'work' }, callerAgentId: 'taken' } as unknown as RouteRequest, sendJson, ctx);
    expect(asked).toEqual(['taken']);
    expect(sendJson).toHaveBeenCalledWith(expect.objectContaining({ error: REASON, takenUp: true }), 409);
    expect(pty.spawn).not.toHaveBeenCalled();
  });

  it('3. no gate, or one that lets it through: the start goes on', async () => {
    const launcher = vi.fn(async () => ({ success: true }));
    registerAgentLauncher(launcher as never);
    expect(await launchAgent('a', '')).toEqual({ success: true });
    setStartGate(async () => null);
    expect(await launchAgent('a', '')).toEqual({ success: true });
    expect(launcher).toHaveBeenCalledTimes(2);
  });
});
