import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * What an agent reads when Tars refuses a call: apiRequest (mcp-shared/src/tars-api.ts), which every tool of
 * mcp-orchestrator and mcp-memory calls Tars with. A route that refuses says why for the agent, in `reason`, beside a
 * code in `error` (`{ error: 'chats_read_off', reason: "The project's chats do not read one another: ..." }`,
 * chat-read-routes.ts; the task routes the same). A tool that does not catch the refusal answers with the error's
 * message (mcp-shared/src/tools.ts, failed).
 *
 * How this can fail, written before the code (2026-12-05):
 * 1. A refusal that gives its reason reaches the agent as its bare code: chat_list answers "Error listing the
 *    project's chats: chats_read_off", and the sentence Tars wrote for the agent is lost.
 * 2. A refusal with a code and no reason loses its code, said as "API error: <status>" instead.
 * 3. A refusal with neither does not say its status.
 * 4. A reason that is not text, or is empty, is said in place of the code.
 * 5. The status and the whole body stop going with the error: a caller that reads the code (`body.error`),
 *    `body.reason`, `body.code` or the status (messaging.ts, agents.ts) loses it.
 * 6. A refusal whose body is null (or a number, a string) is said as a TypeError of the client's own ("Cannot read
 *    properties of null"), not as its status (found by the MCP contract, which records list_agents' answer to one).
 * 7. A refusal that is not JSON (a proxy's page, an empty body) is said as the parser's SyntaxError ("Unexpected
 *    token '<'"), not as "Tars answered <status> with no JSON", which mcp-kanban says; or its status is lost; or the
 *    whole page is said, past 200 characters (written before the code).
 * 8. An answer that is not JSON and is no refusal (200) stops failing as it did, or is taken for one.
 *
 * A real server on a free port stands in for Tars, and chat_list is the real tool, calling the real apiRequest.
 */

const REASON = "The project's chats do not read one another: the user has not turned it on (Settings, Agents).";

const answers: Record<string, [number, unknown]> = {
  '/api/chats/list': [403, { error: 'chats_read_off', reason: REASON }],
  '/api/reasoned': [409, { error: 'not_your_task', reason: 'Only the agent that asked for this task may cancel it.', code: 'x1' }],
  '/api/coded': [404, { error: 'Agent not found' }],
  '/api/bare': [500, {}],
  '/api/empty-reason': [403, { error: 'worker_may_not_update', reason: '' }],
  '/api/object-reason': [403, { error: 'other_project', reason: { why: 'elsewhere' } }],
  '/api/null-body': [500, null],
  '/api/text-body': [502, 'bad gateway'],
};

/** Answers sent as they are, not as JSON. */
const raw: Record<string, [number, string]> = {
  '/api/proxy-page': [502, '<html><body>Bad gateway</body></html>'],
  '/api/long-page': [503, `<p>${'x'.repeat(300)}</p>`],
  '/api/empty-refusal': [503, ''],
  '/api/not-json': [200, 'oops'],
};

let tars: http.Server;
let origin: string;
const before = { url: process.env.CLAUDE_MGR_API_URL, chats: process.env.TARS_CHATS_READ };

beforeAll(async () => {
  tars = http.createServer((req, res) => {
    const sent = raw[req.url ?? ''];
    if (sent) {
      res.writeHead(sent[0], { 'Content-Type': 'text/html' });
      res.end(sent[1]);
      return;
    }
    const [status, body] = answers[req.url ?? ''] ?? [200, { ok: true }];
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>(resolve => tars.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(tars.address() as AddressInfo).port}`;
  // tars-api reads both when it loads: each test loads a fresh copy pointed at this server.
  process.env.CLAUDE_MGR_API_URL = origin;
  process.env.TARS_CHATS_READ = '1';
});

afterAll(async () => {
  tars.closeAllConnections();
  await new Promise(resolve => tars.close(resolve));
  for (const [key, value] of [['CLAUDE_MGR_API_URL', before.url], ['TARS_CHATS_READ', before.chats]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** The error a call to `path` threw. */
async function refusal(path: string): Promise<Error & { status?: number; body?: Record<string, unknown> }> {
  vi.resetModules();
  const { apiRequest } = await import('../../mcp-shared/src/tars-api');
  return apiRequest(path, 'GET').then(
    value => { throw new Error(`answered: ${JSON.stringify(value)}`); },
    (err: Error) => err,
  );
}

describe('a refusal from Tars, as the agent reads it', () => {
  it('1. says the reason Tars gave, not its bare code, through chat_list itself', async () => {
    vi.resetModules();
    const { registerChatTools } = await import('../../mcp-orchestrator/src/tools/chats.js');
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
    registerChatTools({ tool: (name: string, _d: unknown, _s: unknown, run: never) => { tools.set(name, run); } } as never);
    const answer = await tools.get('chat_list')!({});
    expect(answer.content[0].text).toBe(`Error listing the project's chats: ${REASON}`);
    expect(answer.isError).toBe(true);
  });

  it('1. says the reason for any route that gives one', async () => {
    expect((await refusal('/api/reasoned')).message).toBe('Only the agent that asked for this task may cancel it.');
  });

  it('2. says the code when there is no reason', async () => {
    expect((await refusal('/api/coded')).message).toBe('Agent not found');
  });

  it('3. says the status when there is neither', async () => {
    expect((await refusal('/api/bare')).message).toBe('API error: 500');
  });

  it('4. says the code when the reason is empty or not text', async () => {
    expect((await refusal('/api/empty-reason')).message).toBe('worker_may_not_update');
    expect((await refusal('/api/object-reason')).message).toBe('other_project');
  });

  it('5. keeps the status and the whole body on the error', async () => {
    const err = await refusal('/api/reasoned');
    expect(err.status).toBe(409);
    expect(err.body).toEqual({ error: 'not_your_task', reason: 'Only the agent that asked for this task may cancel it.', code: 'x1' });
  });

  it('6. says the status when the body is null or not an object, and keeps that body', async () => {
    const empty = await refusal('/api/null-body');
    expect(empty.message).toBe('API error: 500');
    expect(empty.status).toBe(500);
    expect(empty.body).toBeNull();
    expect((await refusal('/api/text-body')).message).toBe('API error: 502');
  });

  it('7. says a refusal that is not JSON as Tars answering with none, its status kept, the page cut at 200', async () => {
    const page = await refusal('/api/proxy-page');
    expect(page.message).toBe('Tars answered 502 with no JSON: <html><body>Bad gateway</body></html>');
    expect(page.name).toBe('Error');
    expect(page.status).toBe(502);
    expect((await refusal('/api/long-page')).message).toBe(`Tars answered 503 with no JSON: ${`<p>${'x'.repeat(300)}</p>`.slice(0, 200)}`);
    expect((await refusal('/api/empty-refusal')).message).toBe('Tars answered 503 with no JSON');
  });

  it('8. fails on an answer that is not JSON as before, and takes it for no refusal', async () => {
    const err = await refusal('/api/not-json');
    expect(err.name).toBe('SyntaxError');
    expect(err.status).toBeUndefined();
  });
});
