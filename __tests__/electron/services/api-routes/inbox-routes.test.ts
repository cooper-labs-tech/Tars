import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { getPath: () => '/tmp' } }));

import { agents } from '../../../../electron/core/agent-manager';
import { createAgentInbox, resetAgentInbox, type AgentInbox } from '../../../../electron/services/agent-inbox';
import { registerInboxRoutes } from '../../../../electron/services/api-routes/inbox-routes';
import type { RouteHandler } from '../../../../electron/services/api-routes/types';
import type { AgentStatus } from '../../../../electron/types';

/**
 * GET /api/agents/:id/inbox, what inbox_read calls (the agent inbox, PR 1; the Audit's C6 and C9): an agent reads its
 * own inbox, with its own terminal's token, and nothing else reads it.
 *
 * Every way the route can fail, written before the code:
 * I1. The shared token (no agent named), Tars's own pass or a Hermes gateway reads an agent's inbox.
 * I2. An agent reads another agent's inbox by naming its id; or the refusal says whether that id exists.
 * I3. A token that is the agent's but not its terminal's (a delegated ACP run's) reads it.
 * I4. (C9) A chat's lead reads its runner's inbox, or a runner its lead's: a runner is an agent with a terminal token of
 *     its own, and its inbox is its own.
 * I5. A read returns a message without the header Tars typed, or another agent's message; or it marks nothing; or a
 *     second read in the same session gets nothing back (C6).
 * I6. An agent with no session yet (just started) makes the route throw.
 */

let dir: string;
let inbox: AgentInbox;
const routes: Array<{ method: string; pattern: string | RegExp; handler: RouteHandler }> = [];
const fromLead = { kind: 'agent' as const, id: 'lead', name: 'Lead' };

function call(path: string, caller: { agentId?: string; terminal?: boolean; internal?: boolean; hermes?: boolean }): Promise<{ data: Record<string, unknown>; status: number }> {
  const route = routes.find(r => r.method === 'GET' && (typeof r.pattern === 'string' ? r.pattern === path : r.pattern.test(path)))!;
  const m = typeof route.pattern === 'string' ? null : path.match(route.pattern);
  return new Promise(resolve => {
    void route.handler(
      { method: 'GET', path, body: {}, params: m?.[1] ? { id: m[1] } : {}, callerAgentId: caller.agentId, callerTerminal: caller.terminal, internal: caller.internal, hermes: caller.hermes } as never,
      (data, status) => resolve({ data: data as Record<string, unknown>, status: status ?? 200 }),
      {} as never,
    );
  });
}

function agent(id: string, extra: Partial<AgentStatus> = {}): void {
  agents.set(id, { id, name: id, projectPath: '/p', role: 'worker', status: 'idle', provider: 'claude', skills: [], output: [], lastActivity: '', ...extra } as unknown as AgentStatus);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-inbox-routes-'));
  inbox = createAgentInbox({ file: path.join(dir, 'agent-inbox.json'), writeDelayMs: 0 });
  resetAgentInbox(inbox);
  agents.clear();
  agent('w', { currentSessionId: 'sess-w' });
  agent('lead', { role: 'orchestrator', currentSessionId: 'sess-lead' });
  agent('runner', { kind: 'chat', currentSessionId: 'sess-runner' } as Partial<AgentStatus>);
  routes.length = 0;
  const app = { add: (method: string, pattern: string | RegExp, handler: RouteHandler) => routes.push({ method, pattern, handler }) } as never as {
    add: (m: string, p: string | RegExp, h: RouteHandler) => void; get: (p: string | RegExp, h: RouteHandler) => void;
  };
  app.get = (p, h) => app.add('GET', p, h);
  registerInboxRoutes(app as never);
  inbox.typed(inbox.add('w', { sender: fromLead, header: 'Message from agent "Lead" ("lead"): ', text: 'for w' }), 'sess-w');
  inbox.typed(inbox.add('runner', { sender: fromLead, header: 'Message from agent "Lead" ("lead"): ', text: 'for the runner' }), 'sess-runner');
});
afterEach(() => {
  resetAgentInbox(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('I1, I2, I3. who may not read', () => {
  it('I1: the shared token, Tars\'s own pass and a gateway are refused, and nothing is marked read', async () => {
    for (const caller of [{}, { internal: true }, { hermes: true }]) {
      const r = await call('/api/agents/w/inbox', caller);
      expect(r.status, JSON.stringify(caller)).toBe(403);
      expect(JSON.stringify(r.data)).not.toContain('for w');
    }
    expect(inbox.list('w')[0].reads).toEqual([]);
  });

  it('I2: another agent is refused alike for an agent that exists and one that does not', async () => {
    const known = await call('/api/agents/w/inbox', { agentId: 'lead', terminal: true });
    const unknown = await call('/api/agents/nobody/inbox', { agentId: 'lead', terminal: true });
    expect([known.status, unknown.status]).toEqual([403, 403]);
    expect(known.data).toEqual(unknown.data);
    expect(inbox.list('w')[0].reads).toEqual([]);
  });

  it('I3: the agent\'s own token from a delegated run (not its terminal\'s) is refused', async () => {
    expect((await call('/api/agents/w/inbox', { agentId: 'w', terminal: false })).status).toBe(403);
  });

  it('I4 (C9): a chat\'s lead does not read its runner\'s inbox, nor the runner its lead\'s', async () => {
    expect((await call('/api/agents/runner/inbox', { agentId: 'lead', terminal: true })).status).toBe(403);
    expect((await call('/api/agents/lead/inbox', { agentId: 'runner', terminal: true })).status).toBe(403);
    const own = await call('/api/agents/runner/inbox', { agentId: 'runner', terminal: true });
    expect(own.status).toBe(200);
    expect((own.data.messages as Array<{ text: string }>).map(m => m.text)).toEqual(['for the runner']);
  });
});

describe('I5, I6. the agent reads its own', () => {
  it('I5: under the header Tars typed, its own only, marked read, and again in the same session (C6)', async () => {
    const first = await call('/api/agents/w/inbox', { agentId: 'w', terminal: true });
    expect(first.status).toBe(200);
    const msgs = first.data.messages as Array<{ header: string; text: string; state: string }>;
    expect(msgs).toEqual([expect.objectContaining({ header: 'Message from agent "Lead" ("lead"): ', text: 'for w', state: 'typed' })]);
    expect(inbox.list('w')[0].reads.map(r => r.session)).toEqual(['sess-w']);
    const second = await call('/api/agents/w/inbox', { agentId: 'w', terminal: true });
    expect((second.data.messages as Array<{ text: string }>).map(m => m.text)).toEqual(['for w']);
  });

  it('I6: an agent with no session yet gets what nobody read, and the route does not throw', async () => {
    agent('fresh');
    inbox.held(inbox.add('fresh', { sender: fromLead, header: 'h', text: 'waiting for you' }), 'field');
    const r = await call('/api/agents/fresh/inbox', { agentId: 'fresh', terminal: true });
    expect(r.status).toBe(200);
    expect((r.data.messages as Array<{ text: string }>).map(m => m.text)).toEqual(['waiting for you']);
  });
});
