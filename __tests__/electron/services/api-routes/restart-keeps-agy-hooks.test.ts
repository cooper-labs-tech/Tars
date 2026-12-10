import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The hook routes after a restart that keeps an agy agent's conversation under its own id (TEAM-CHECKLIST line 8;
 * the list is in __tests__/electron/core/restart-keeps-agy-conversation.test.ts, revised after the Audit's reading,
 * reports/audit-871-restart-list.md). The routes are the real ones, and so are the tokens.
 *
 * How it fails, written before the code (2026-12-11):
 * N1. A resumed agy conversation sends no SessionStart: its first turn adopts it, and the adoption sets only
 *     currentSessionId and resumableSessionId. sessionPtyId still names the old terminal, so agent-watch never binds
 *     a message held for the new one (agent-watch.ts, sessionPtyId === ptyId), sessionRegisteredAt is the old
 *     session's, and restPending the old CLI's timers. The adoption must reset what a registration resets.
 * N2. (C2) A post authenticated with the old terminal's token, which then waits on the process table (the
 *     registration's check of its CLI, or fromAnotherCli for an agent nobody owns), finishes after the new terminal's
 *     token replaced it and is taken as the new session's: the token is checked once, at dispatch, never after the
 *     wait. Since #871's L1 fix, agy's posts name their CLI, so they do wait.
 */

vi.mock('electron', () => ({ app: { getPath: () => '/Users/test', getAppPath: () => process.cwd() }, BrowserWindow: vi.fn() }));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('../../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../../electron/core/pty-manager', () => ({ ptyProcesses: new Map(), writeProgrammaticInput: vi.fn(), rememberTerminalOwner: vi.fn(), noteSubmitted: vi.fn() }));
vi.mock('../../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));

import { agents } from '../../../../electron/core/agent-manager';
import { registerHooksRoutes } from '../../../../electron/services/api-routes/hooks-routes';
import { ptyProcesses } from '../../../../electron/core/pty-manager';
import { mintAgentToken } from '../../../../electron/core/agent-tokens';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';
import type { AgentStatus } from '../../../../electron/types';

const CONV = '11111111-2222-4333-8444-555555555555';

const ctx = {
  mainWindow: null, appSettings: {}, getAppSettings: () => ({}), getTelegramBot: () => null, getSlackApp: () => null,
  slackResponseChannel: null, slackResponseThreadTs: null, handleStatusChangeNotificationCallback: vi.fn(), sendNotificationCallback: vi.fn(),
  initAgentPtyCallback: vi.fn(async () => 'x'), agentStatusEmitter: { emit: vi.fn(), on: vi.fn() },
} as unknown as RouteContext;

function routes(): RouteApp {
  const list: Array<{ method: string; pattern: string | RegExp; handler: (req: RouteRequest, send: unknown) => unknown }> = [];
  const add = (method: string) => (pattern: string | RegExp, handler: (req: RouteRequest, send: unknown) => unknown) => { list.push({ method, pattern, handler }); };
  const a = { routes: list, get: add('GET'), post: add('POST'), put: add('PUT'), delete: add('DELETE'), patch: add('PATCH') } as unknown as RouteApp;
  registerHooksRoutes(a, ctx);
  return a;
}

/** A hook post as the server hands it on: its body, its headers (the token, the CLI's pid). Answered later, maybe. */
function post(a: RouteApp, body: Record<string, unknown>, headers: Record<string, string>): Record<string, unknown> {
  const route = (a as unknown as { routes: Array<{ pattern: unknown; handler: (req: RouteRequest, send: unknown) => unknown }> }).routes.find((r) => r.pattern === '/api/hooks/status')!;
  const answer: Record<string, unknown> = {};
  void route.handler({ body, params: {}, raw: { headers }, callerAgentId: body.agent_id, callerTerminal: true } as unknown as RouteRequest,
    ((payload: Record<string, unknown>) => { Object.assign(answer, payload); }) as never);
  return answer;
}
const settle = () => new Promise((r) => setTimeout(r, 1500));

function agent(terminalPid: number, over: Partial<AgentStatus> = {}): AgentStatus {
  const a = { id: 'ag', name: 'Gem', provider: 'antigravity', status: 'idle', ptyId: 'pty-new', output: [], projectPath: '/p', skills: [], ...over } as AgentStatus;
  agents.set(a.id, a);
  ptyProcesses.set('pty-new', { pid: terminalPid, write: vi.fn(), kill: vi.fn() } as never);
  return a;
}

beforeEach(() => { agents.clear(); ptyProcesses.clear(); });

describe('N1. the first turn of a conversation resumed under its own id resets what a registration resets', () => {
  it('its terminal, its registration time and the old CLI\'s timers', async () => {
    const then = '2026-12-11T08:00:00.000Z';
    // After a restart that kept CONV and lifted its tombstone: no owner, the new terminal, the old one's state.
    const a = agent(4242, {
      resumableSessionId: CONV, sessionPtyId: 'pty-old', sessionRegisteredAt: then,
      restPending: { timers: 1, background: 0 },
    } as Partial<AgentStatus>);
    const token = mintAgentToken(a.id);
    post(routes(), { agent_id: a.id, session_id: CONV, status: 'running', event: 'UserPromptSubmit', hook: 'UserPromptSubmit', current_task: 'go on' },
      { authorization: `Bearer ${token}`, 'x-tars-cli-pid': '4242' });
    await settle();
    expect(a.currentSessionId).toBe(CONV);
    expect(a.sessionPtyId, 'agent-watch binds what it holds for the new terminal by this').toBe('pty-new');
    expect(a.sessionRegisteredAt).not.toBe(then);
    expect(a.restPending, 'the old CLI\'s timers').toBeUndefined();
  });
});

describe('N2. a post authenticated with the old token, finished after the new terminal\'s token replaced it (C2)', () => {
  it('its SessionStart, which waits on the process table, registers nothing', async () => {
    // The CLI is this process, the terminal its parent: the route reads the parent (ps, /proc) before it decides.
    const a = agent(process.ppid);
    const old = mintAgentToken(a.id);
    const answer = post(routes(), { agent_id: a.id, session_id: CONV, status: 'running', source: 'startup', cli_pid: String(process.pid) },
      { authorization: `Bearer ${old}`, 'x-tars-cli-pid': String(process.pid) });
    // The restart's new terminal, while the route waits.
    mintAgentToken(a.id);
    await settle();
    expect(a.currentSessionId, JSON.stringify(answer)).toBeUndefined();
    expect(answer).toMatchObject({ success: false });
  });

  it('its first turn, for an agent nobody owns, adopts nothing', async () => {
    const a = agent(process.ppid);
    const old = mintAgentToken(a.id);
    const answer = post(routes(), { agent_id: a.id, session_id: CONV, status: 'running', event: 'UserPromptSubmit', hook: 'UserPromptSubmit' },
      { authorization: `Bearer ${old}`, 'x-tars-cli-pid': String(process.pid) });
    mintAgentToken(a.id);
    await settle();
    expect(a.currentSessionId, JSON.stringify(answer)).toBeUndefined();
    expect(a.status).toBe('idle');
  });

  it('the same post with the token still the terminal\'s is taken: the check refuses only the replaced one', async () => {
    const a = agent(process.ppid);
    const live = mintAgentToken(a.id);
    post(routes(), { agent_id: a.id, session_id: CONV, status: 'running', source: 'startup', cli_pid: String(process.pid) },
      { authorization: `Bearer ${live}`, 'x-tars-cli-pid': String(process.pid) });
    await settle();
    expect(a.currentSessionId).toBe(CONV);
  });
});
