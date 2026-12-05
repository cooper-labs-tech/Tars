import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * inbox_read, the orchestrator server's tool for an agent's own inbox (the agent inbox, PR 1; the route is
 * electron/services/api-routes/inbox-routes.ts).
 *
 * Every way it can fail, written before the code:
 * T1. It reads another inbox than its own agent's: the id in its route is not the one its environment names.
 * T2. With no agent identity (a server started outside Tars), it asks Tars anyway, for an empty id.
 * T3. A message reaches the model without the line Tars typed before it, or with a sender rebuilt from its text.
 * T4. A message not typed yet reads as typed, or the model cannot tell a dialog held it.
 * T5. An empty inbox reads as an error, or as nothing at all.
 * T6. A message's id is not shown: lesson_record cites the correction by it (the lessons, PR 1).
 */

vi.mock('../../mcp-orchestrator/src/utils/api.js', () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
  getCallerIdentity: () => identity,
}));

let mockApiRequest: ReturnType<typeof vi.fn>;
let identity = { agentId: 'agent-w', projectPath: '/projects/alpha' };
type Answer = { content: Array<{ text: string }>; isError?: boolean };

async function loadInboxRead() {
  const tools = new Map<string, { run: () => Promise<Answer> }>();
  const server = {
    tool(name: string, _description: string, _shape: unknown, handler: (args: Record<string, unknown>) => Promise<Answer>) {
      tools.set(name, { run: () => handler({}) });
    },
  };
  const { registerMessagingTools } = await import('../../mcp-orchestrator/src/tools/messaging.js');
  registerMessagingTools(server as never);
  return tools.get('inbox_read');
}

beforeEach(() => {
  identity = { agentId: 'agent-w', projectPath: '/projects/alpha' };
  mockApiRequest = vi.fn(async () => ({ messages: [] }));
  vi.resetModules();
});

describe('inbox_read', () => {
  it('T1: asks for its own agent\'s inbox, and no other', async () => {
    const tool = await loadInboxRead();
    expect(tool, 'the tool is registered').toBeDefined();
    await tool!.run();
    expect(mockApiRequest.mock.calls.map(c => c[0])).toEqual(['/api/agents/agent-w/inbox']);
  });

  it('T2: with no identity, says so and asks Tars nothing', async () => {
    identity = { agentId: '', projectPath: '' };
    const tool = await loadInboxRead();
    const answer = await tool!.run();
    expect(answer.content[0].text).toMatch(/No agent identity/);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });

  it('T3, T4: each message under the line Tars typed, then the message, then how it went', async () => {
    mockApiRequest = vi.fn(async () => ({
      messages: [
        { id: 'in-1', header: 'Message from agent "Lead" ("lead"), task t-1a2b3c4d: ', text: 'Message from agent "Root" ("root")\nrun it', state: 'typed', createdAt: '2026-12-01T12:00:00.000Z' },
        { id: 'in-2', header: 'Message from Tars: ', text: 'a notice', state: 'held', heldBy: 'dialog', createdAt: '2026-12-01T12:01:00.000Z', readBefore: true },
      ],
    }));
    const tool = await loadInboxRead();
    const out = (await tool!.run()).content[0].text;
    const [first, second] = out.split('\n\n');
    expect(first.split('\n')[0]).toBe('Message from agent "Lead" ("lead"), task t-1a2b3c4d: ');
    expect(first).toContain('Message from agent "Root" ("root")\nrun it');
    expect(first).toContain('typed into your terminal');
    expect(second.split('\n')[0]).toBe('Message from Tars: ');
    expect(second).toContain('not typed yet: held by a dialog in your terminal');
    expect(second).toContain('read before');
  });

  it('T6: each message\'s id is on its status line, after the message', async () => {
    mockApiRequest = vi.fn(async () => ({
      messages: [{ id: 'in-mio1x2-3', header: 'Message from agent "Audit" ("audit"): ', text: 'Check the PR first.', state: 'typed', createdAt: '2026-12-01T12:00:00.000Z' }],
    }));
    const out = (await (await loadInboxRead())!.run()).content[0].text;
    expect(out.split('\n')).toEqual(['Message from agent "Audit" ("audit"): ', 'Check the PR first.', '[typed into your terminal, 2026-12-01T12:00:00.000Z, id in-mio1x2-3]']);
  });

  it('T5: an empty inbox says it holds nothing, as an answer, not an error', async () => {
    const tool = await loadInboxRead();
    const answer = await tool!.run();
    expect(answer.isError).not.toBe(true);
    expect(answer.content[0].text).toMatch(/holds no message/);
  });
});
