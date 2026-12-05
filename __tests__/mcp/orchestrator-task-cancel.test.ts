import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * task_cancel, the orchestrator MCP's way to take back work asked of another
 * agent before it went in (POST /api/tasks/:ref/cancel; core/task-cancel.ts;
 * PR D of 2.0.0). Written with its code, and shown to bite by mutants.
 *
 * How it fails:
 * 1. The id or the reason does not reach the route, or the reason is sent
 *    empty when none was given (the route then reads "a reason" where there
 *    is none).
 * 2. A refusal reaches the agent as a bare code ("not_your_task") or as a
 *    tool failure, instead of a sentence saying why and what it may do.
 * 3. A failure the route did not decide (Tars down) is passed off as a refusal.
 * 4. The refusal is read from the error's message, which apiRequest makes the route's own sentence (`reason`) when it
 *    gives one, as the cancel route always does: no refusal is known, and the agent reads "Error cancelling the
 *    task: ..." in place of the tool's words (written before the code, 2026-12-05). Or a code the tool does not know,
 *    or a body with no code, is passed off as a refusal it knows.
 *
 * The real tool, loaded as the server loads it; only the API is replaced, and it throws what apiRequest throws for a
 * refusal: the route's reason as the message, its status, and its body `{ error, reason }`.
 */

vi.mock('../../mcp-orchestrator/src/utils/api.js', () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
  getCallerIdentity: () => ({ agentId: '', projectPath: '' }),
}));

let mockApiRequest: ReturnType<typeof vi.fn>;

function makeFakeServer() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  return {
    tools,
    tool(name: string, _desc: string, _schema: unknown, handler: (args: Record<string, unknown>) => Promise<unknown>) {
      tools.set(name, handler);
    },
  };
}

async function taskCancel() {
  const { registerAgentTools } = await import('../../mcp-orchestrator/src/tools/agents.js');
  const server = makeFakeServer();
  registerAgentTools(server as never);
  return server.tools.get('task_cancel')!;
}

/** What apiRequest throws when the cancel route refuses (task-routes.ts, core/task-cancel.ts). */
const refused = (status: number, body: Record<string, unknown>) =>
  Object.assign(new Error(typeof body.reason === 'string' ? body.reason : String(body.error)), { status, body });

const textOf = (result: unknown) => (result as { content: { text: string }[] }).content[0].text;
const isError = (result: unknown) => (result as { isError?: boolean }).isError === true;

beforeEach(() => {
  mockApiRequest = vi.fn();
  vi.resetModules();
});

describe('task_cancel', () => {
  it('1. sends the id in the path and the reason only when there is one', async () => {
    mockApiRequest.mockResolvedValue({ success: true, cancelled: 't-0000000a', worker: { id: 'w1', name: 'Worker' } });
    const run = await taskCancel();
    expect(textOf(await run({ taskId: 't-0000000a', reason: 'the docs moved' }))).toContain("never went into Worker's terminal");
    expect(mockApiRequest).toHaveBeenLastCalledWith('/api/tasks/t-0000000a/cancel', 'POST', { reason: 'the docs moved' });
    await run({ taskId: 't-0000000a' });
    expect(mockApiRequest).toHaveBeenLastCalledWith('/api/tasks/t-0000000a/cancel', 'POST', {});
  });

  it('2, 4. answers each refusal the route sends with the tool\'s own words, as a problem the agent reads', async () => {
    const run = await taskCancel();
    for (const [status, code, reason, words] of [
      [403, 'not_your_task', "This task was asked for by another chat: only it, or the project's orchestrator with a reason, may cancel it.", 'another chat asked for it'],
      [400, 'reason_required', 'Cancelling a task another chat asked for needs a reason: that chat is told it.', 'needs a reason, which that chat is told'],
      [409, 'already_delivered', "This task is already in the worker's terminal, where Tars cannot take it back: stop the worker to end it.", "it is already in the agent's terminal"],
      [409, 'already_started', 'This task has started: it is no longer waiting in the queue.', 'it has started, and no longer waits'],
      [404, 'not_found', 'No agent holds a task t-0000000a: it ended, or was never asked.', 'no agent holds a task with that id'],
    ] as const) {
      mockApiRequest.mockRejectedValueOnce(refused(status, { error: code, reason }));
      const answer = await run({ taskId: 't-0000000a' });
      expect(isError(answer), code).toBe(true);
      expect(textOf(answer), code).toMatch(/^Task t-0000000a was not cancelled: /);
      expect(textOf(answer), code).toContain(words);
    }
  });

  it('4. passes a code it does not know, or a body with none, on as the failure it is', async () => {
    const run = await taskCancel();
    mockApiRequest.mockRejectedValueOnce(refused(409, { error: 'queue_paused', reason: 'The queue is paused.' }));
    expect(textOf(await run({ taskId: 't-0000000a' }))).toBe('Error cancelling the task: The queue is paused.');
    mockApiRequest.mockRejectedValueOnce(refused(409, { error: 'toString', reason: 'Not a refusal of the table.' }));
    expect(textOf(await run({ taskId: 't-0000000a' }))).toBe('Error cancelling the task: Not a refusal of the table.');
    mockApiRequest.mockRejectedValueOnce(Object.assign(new Error('not_found'), { status: 500, body: null }));
    expect(textOf(await run({ taskId: 't-0000000a' }))).toBe('Error cancelling the task: not_found');
  });

  it('3. lets a failure the route did not decide be a failure', async () => {
    mockApiRequest.mockRejectedValueOnce(new Error('Tars did not answer at http://127.0.0.1:31415'));
    const run = await taskCancel();
    const answer = await run({ taskId: 't-0000000a' });
    expect(textOf(answer)).toContain('Tars did not answer');
  });
});
