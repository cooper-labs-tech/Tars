import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * lesson_record, the orchestrator server's tool for a lesson drawn from a correction (reports/self-learning/PLAN.md §4;
 * the route is electron/services/api-routes/lessons-routes.ts).
 *
 * Every way it can fail, written before the code:
 * R1. It sends a scope, or anything the agent adds beyond the rule, the correction and the quote (M1: no scope).
 * R2. With no agent identity, it asks Tars anyway.
 * R3. A refusal reaches the model without its code and reason, so it cannot rewrite; or reads as a success.
 * R4. A lesson known already does not say which one, or a kept lesson does not say it is its project's only.
 */

vi.mock('../../mcp-orchestrator/src/utils/api.js', () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
  getCallerIdentity: () => identity,
}));

let mockApiRequest: ReturnType<typeof vi.fn>;
let identity = { agentId: 'agent-w', projectPath: '/projects/alpha' };
type Answer = { content: Array<{ text: string }>; isError?: boolean };

async function loadTool() {
  const tools = new Map<string, { shape: Record<string, unknown>; run: (args: Record<string, unknown>) => Promise<Answer> }>();
  const server = {
    tool(name: string, _description: string, shape: Record<string, unknown>, handler: (args: Record<string, unknown>) => Promise<Answer>) {
      tools.set(name, { shape, run: handler });
    },
  };
  const { registerMessagingTools } = await import('../../mcp-orchestrator/src/tools/messaging.js');
  registerMessagingTools(server as never);
  return tools.get('lesson_record');
}

const ARGS = { lesson: 'Before pushing to a pull request, check that it is still open.', correction: 'in-abc-1', quote: 'Check that the pull request is still open before you push to it.' };

beforeEach(() => {
  identity = { agentId: 'agent-w', projectPath: '/projects/alpha' };
  mockApiRequest = vi.fn(async () => ({ ok: true, lesson: { id: 'ls-0123456789ab', text: ARGS.lesson, scope: 'project', source: 'reviewer' } }));
  vi.resetModules();
});

describe('lesson_record', () => {
  it('R1: takes the rule, the correction and the quote, and sends those three only', async () => {
    const tool = await loadTool();
    expect(tool, 'the tool is registered').toBeDefined();
    expect(Object.keys(tool!.shape).sort()).toEqual(['correction', 'lesson', 'quote']);
    await tool!.run({ ...ARGS, scope: 'global' });
    expect(mockApiRequest.mock.calls).toEqual([['/api/lessons', 'POST', ARGS]]);
  });

  it('R2: with no identity, says so and asks Tars nothing', async () => {
    identity = { agentId: '', projectPath: '' };
    const answer = await (await loadTool())!.run(ARGS);
    expect(answer.content[0].text).toMatch(/No agent identity/);
    expect(mockApiRequest).not.toHaveBeenCalled();
  });

  it('R3: a refusal is an error, with its code and its reason', async () => {
    mockApiRequest = vi.fn(async () => {
      throw Object.assign(new Error('permission: "approve"'), { status: 422, body: { code: 'lesson_refused', error: 'permission: "approve"' } });
    });
    const answer = await (await loadTool())!.run(ARGS);
    expect(answer.isError).toBe(true);
    expect(answer.content[0].text).toContain('lesson_refused');
    expect(answer.content[0].text).toContain('permission: "approve"');
  });

  it('R4: kept, it says for its project only; known, it names the lesson', async () => {
    const kept = await (await loadTool())!.run(ARGS);
    expect(kept.isError).toBeFalsy();
    expect(kept.content[0].text).toContain('ls-0123456789ab');
    expect(kept.content[0].text).toMatch(/this project/);
    mockApiRequest = vi.fn(async () => {
      throw Object.assign(new Error('known'), { status: 409, body: { code: 'lesson_known', error: 'This lesson is known already.', lessonId: 'ls-aaaaaaaaaaaa' } });
    });
    const known = await (await loadTool())!.run(ARGS);
    expect(known.content[0].text).toContain('ls-aaaaaaaaaaaa');
  });
});
