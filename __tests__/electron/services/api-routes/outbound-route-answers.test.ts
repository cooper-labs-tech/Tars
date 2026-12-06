import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import * as os from 'os';

/**
 * What an agent reads when a call Tars makes outward for it fails (electron/services/api-routes/integration-routes.ts,
 * mcp-routes.ts, slack-routes.ts): mcp-x's post, reply and delete, mcp-socialdata's reads, a shared MCP server reached
 * through Tars, and send_slack. Each tool answers with the route's `error`, and an orchestrator can pass it on.
 *
 * How this can fail, written before the code:
 * 1. a route answers with the error's own text: a host, an address and its port, a socket's or a library's words;
 * 2. the cause dropped (the server could not be reached, it took too long to answer), or its code missing;
 * 3. the error not in the log;
 * 4. the status changed: 502 for X, SocialData and a shared MCP server, 500 for Slack;
 * 5. the deadline's words lost: a host that does not answer in time still reads "<service> API request failed: no
 *    answer within <n> s", the words every MCP server here has for it (mcp-deadlines.test.ts);
 * 6. Slack's own words reach the agent (a platform error's "An API error occurred: ..."), or its network cause, which
 *    Slack's client keeps in `original`, is not named;
 * 7. over-correction: the refusals given on purpose (posting off, a call Tars does not make, keys missing, a message
 *    required, a server Tars does not share) changed.
 * Written before Slack's refusals were named:
 * 8. send_slack, refused by Slack with an error token that says why (the bot's token refused, a channel the bot is not
 *    in or may not post to, a channel that does not exist, Slack's own failure), answers the bare sentence, so the agent
 *    cannot tell the user what to fix. Each must read its clause in Tars's words, with its code, and never Slack's
 *    token; a token Tars has no words for, no clause and no code; the status stays 500, and the error goes to the log.
 *
 * The network is stood in for: http and https hand back a request that fails as a test plants, and Slack's client
 * rejects what it plants. Nothing leaves the process.
 */

type FakeRequest = EventEmitter & { destroyed: boolean };
const h = vi.hoisted(() => ({
  fail: { at: '', err: null as unknown },
  sent: [] as Array<{ options: Record<string, unknown>; req: FakeRequest }>,
  fleet: new Map<string, Record<string, unknown>>([['a', { id: 'a', name: 'Harbor Worker', role: 'worker', projectPath: '/work/harbor', status: 'running' }]]),
}));

/** A request that sends nothing: it fails with what the test planted once it is ended, and records its deadline. */
async function transport(actual: Record<string, unknown>) {
  const { EventEmitter: Emitter } = await import('node:events');
  const request = (options: Record<string, unknown>) => {
    const req = Object.assign(new Emitter(), {
      destroyed: false,
      write: () => true,
      end: () => {
        if (h.fail.at === 'request') {
          const err = h.fail.err;
          setImmediate(() => req.emit('error', err));
        }
        return req;
      },
      setTimeout(ms: number) { options.timeout = ms; return req; },
      destroy(err?: Error) { req.destroyed = true; if (err) req.emit('error', err); return req; },
    });
    h.sent.push({ options, req: req as unknown as FakeRequest });
    return req;
  };
  return { ...actual, request, default: { ...actual, request } };
}
vi.mock('http', async importOriginal => transport(await importOriginal()));
vi.mock('https', async importOriginal => transport(await importOriginal()));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.6' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
}));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('../../../../electron/core/agent-manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../electron/core/agent-manager')>()),
  agents: h.fleet,
}));
vi.mock('../../../../electron/core/agent-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../electron/core/agent-role')>()),
  hasOrchestratorPowers: () => false,
}));

import { registerIntegrationRoutes } from '../../../../electron/services/api-routes/integration-routes';
import { registerMcpRoutes } from '../../../../electron/services/api-routes/mcp-routes';
import { registerSlackRoutes } from '../../../../electron/services/api-routes/slack-routes';
import { setSharedMcpTarget } from '../../../../electron/services/mcp-shared';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';
import type { AppSettings } from '../../../../electron/types';

const KEYS = { socialDataApiKey: 'sd-key', xApiKey: 'k', xApiSecret: 's', xAccessToken: 't', xAccessTokenSecret: 'ts', xPostingEnabled: true, slackChannelId: 'C123' };
let settings: Record<string, unknown> = { ...KEYS };
const postMessage = vi.fn();
let slackApp: unknown = { client: { chat: { postMessage } } };
const ctx = {
  mainWindow: null,
  getAppSettings: () => settings as unknown as AppSettings,
  getSlackApp: () => slackApp,
  slackResponseChannel: null,
  slackResponseThreadTs: null,
} as unknown as RouteContext;

const app: RouteApp = {
  routes: [],
  add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
  get(pattern, handler) { this.add('GET', pattern, handler); },
  post(pattern, handler) { this.add('POST', pattern, handler); },
  put(pattern, handler) { this.add('PUT', pattern, handler); },
  delete(pattern, handler) { this.add('DELETE', pattern, handler); },
};
registerIntegrationRoutes(app, ctx);
registerMcpRoutes(app);
registerSlackRoutes(app, ctx);

const MCP = 'claude-mgr-kanban';

/** A route's answer, as the API server would send it: its body and its status. */
async function call(pathname: string, body: Record<string, unknown> = {}, params: Record<string, string> = {}) {
  const route = app.routes.find(r => r.method === 'POST' && (typeof r.pattern === 'string' ? r.pattern === pathname : r.pattern.test(pathname)));
  if (!route) throw new Error(`no route for POST ${pathname}`);
  let answer: { body: Record<string, unknown>; status: number } | undefined;
  const sendJson = (json: unknown, status?: number) => { answer = { body: json as Record<string, unknown>, status: status ?? 200 }; };
  const res = Object.assign(new EventEmitter(), { headersSent: false, writableFinished: false, destroy: vi.fn(), writeHead: vi.fn() });
  await route.handler({
    method: 'POST', pathname, url: new URL(`http://localhost${pathname}`), body, raw: { headers: {} } as never, res: res as never, params,
    callerAgentId: 'a',
  } as unknown as RouteRequest, sendJson, ctx);
  // The proxy answers from its request's 'error', after the handler has returned.
  await vi.waitFor(() => { if (!answer) throw new Error(`POST ${pathname} answered nothing`); }, { timeout: 2000, interval: 5 });
  return answer!;
}

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.fail = { at: '', err: null };
  h.sent.length = 0;
  settings = { ...KEYS };
  slackApp = { client: { chat: { postMessage } } };
  postMessage.mockReset();
  setSharedMcpTarget(MCP, { port: 43117, secret: 'f'.repeat(64) } as never);
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  errored.mockRestore();
  warned.mockRestore();
  setSharedMcpTarget(MCP, undefined);
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(os.homedir());
  for (const p of planted) expect(text).not.toContain(p);
}

/** What a request can meet: [what, the error, the clause Tars adds, its code, words the agent must not read]. */
const CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['a host the system could not find',
    () => Object.assign(new Error('getaddrinfo ENOTFOUND api.x.com'), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'api.x.com' }),
    ': the server could not be reached', 'offline', ['ENOTFOUND', 'getaddrinfo', 'api.x.com']],
  ['an address and its port',
    () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:43117'), { code: 'ECONNREFUSED', address: '127.0.0.1', port: 43117 }),
    ': the server could not be reached', 'offline', ['ECONNREFUSED', '127.0.0.1', '43117']],
  ['a socket\'s words Tars has no words for',
    () => Object.assign(new Error('write EPROTO 8C0B:error:0A00010B:SSL routines:ssl3_get_record:wrong version number'), { code: 'EPROTO' }),
    '', undefined, ['EPROTO', 'SSL routines', 'wrong version number']],
];

/** Each route: [route, path, body, params, Tars's sentence]. All answer 502. */
const ROUTES: Array<[string, string, Record<string, unknown>, Record<string, string>, string]> = [
  ['X', '/api/x/request', { method: 'POST', endpoint: '/2/tweets', body: { text: 'Hi' } }, {}, 'X API request failed.'],
  ['SocialData', '/api/socialdata/request', { endpoint: '/twitter/search', query: { query: 'tars' } }, {}, 'SocialData API request failed.'],
  ['a shared MCP server', `/api/mcp/${MCP}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { id: MCP }, `${MCP} did not answer.`],
];
const CASES = ROUTES.flatMap(route => CARRIERS.map(carrier => [route[0], carrier[0], route, carrier] as const));

/** What Slack's client can reject with. */
const SLACK_CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['Slack\'s own words for a refusal',
    () => Object.assign(new Error('An API error occurred: invalid_auth'), { code: 'slack_webapi_platform_error', data: { ok: false, error: 'invalid_auth' } }),
    ': the bot\'s token was refused, so check it in Settings > Slack', 'denied', ['An API error occurred', 'invalid_auth', 'slack_webapi']],
  ['a request that failed on the network, its cause kept in original',
    () => Object.assign(new Error('A request error occurred: getaddrinfo ENOTFOUND slack.com'), {
      code: 'slack_webapi_request_error', original: Object.assign(new Error('getaddrinfo ENOTFOUND slack.com'), { code: 'ENOTFOUND' }),
    }),
    ': the server could not be reached', 'offline', ['request error', 'ENOTFOUND', 'slack.com']],
  ['an error Tars has no words for',
    () => new Error('token xoxb-0123-secret was rejected'),
    '', undefined, ['xoxb-0123-secret', 'rejected']],
];

/** Slack's refusal as its client rejects with it: its words, and its error token in `data`. */
const slackRefused = (token: string) => () =>
  Object.assign(new Error(`An API error occurred: ${token}`), { code: 'slack_webapi_platform_error', data: { ok: false, error: token } });

const TOKEN_REFUSED = ': the bot\'s token was refused, so check it in Settings > Slack';
const MAY_NOT_POST = ': the bot may not post in that channel';
/** Why Slack refused a post, by its token: [token, the clause Tars adds, its code]. */
const SLACK_REFUSALS: Array<[string, string, string | undefined]> = [
  ['invalid_auth', TOKEN_REFUSED, 'denied'],
  ['not_authed', TOKEN_REFUSED, 'denied'],
  ['account_inactive', TOKEN_REFUSED, 'denied'],
  ['token_revoked', TOKEN_REFUSED, 'denied'],
  ['token_expired', TOKEN_REFUSED, 'denied'],
  ['not_in_channel', MAY_NOT_POST, 'denied'],
  ['is_archived', MAY_NOT_POST, 'denied'],
  ['restricted_action', MAY_NOT_POST, 'denied'],
  ['channel_not_found', ': there is no such channel', 'missing'],
  ['internal_error', ': the service failed on its side', 'server-error'],
  ['fatal_error', ': the service failed on its side', 'server-error'],
  ['service_unavailable', ': the service failed on its side', 'server-error'],
  ['msg_too_long', '', undefined],
];

describe('what an agent reads when a call Tars makes outward fails', () => {
  it.each(CASES)('%s, on %s: the sentence, the clause and code, 502, the log (1 to 4)',
    async (_route, _what, [, pathname, body, params, sentence], [, planted, clause, code, words]) => {
      const err = planted();
      h.fail = { at: 'request', err };
      const answer = await call(pathname, body, params);
      expect(answer).toEqual({ body: { error: `${sentence.replace(/\.$/, '')}${clause}.`, ...(code ? { code } : {}) }, status: 502 });
      holdsNone(answer.body.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it.each([
    ['X', '/api/x/request', { method: 'POST', endpoint: '/2/tweets', body: { text: 'Hi' } }, 'X API request failed'],
    ['SocialData', '/api/socialdata/request', { endpoint: '/twitter/search', query: { query: 'tars' } }, 'SocialData API request failed'],
  ])('5. %s, a host that does not answer in time keeps its words, 502', async (_route, pathname, body, lead) => {
    const pending = call(pathname, body);
    await vi.waitFor(() => { if (h.sent.length !== 1) throw new Error('no request yet'); }, { timeout: 2000, interval: 5 });
    const { options, req } = h.sent[0];
    req.emit('timeout');
    expect(await pending).toEqual({ body: { error: `${lead}: no answer within ${(options.timeout as number) / 1000} s`, code: 'timeout' }, status: 502 });
    expect(req.destroyed).toBe(true);
  });

  it.each(SLACK_CARRIERS)('Slack, on %s: the sentence, the clause and code, 500, the log (1 to 4, 6)', async (_what, planted, clause, code, words) => {
    const err = planted();
    postMessage.mockRejectedValue(err);
    const answer = await call('/api/slack/send', { message: 'Rebased onto main' });
    expect(answer).toEqual({ body: { error: `Tars could not send the message to Slack${clause}.`, ...(code ? { code } : {}) }, status: 500 });
    holdsNone(answer.body.error, ...words);
    expect(logged()).toContain((err as Error).message);
  });

  it.each(SLACK_REFUSALS)('8. Slack, refused with %s: the clause in Tars\'s words and its code, 500, the log', async (token, clause, code) => {
    const err = slackRefused(token)();
    postMessage.mockRejectedValue(err);
    const answer = await call('/api/slack/send', { message: 'Rebased onto main' });
    expect(answer).toEqual({ body: { error: `Tars could not send the message to Slack${clause}.`, ...(code ? { code } : {}) }, status: 500 });
    holdsNone(answer.body.error, token, 'An API error occurred', 'slack_webapi');
    expect(logged()).toContain(err.message);
  });

  it('7. keeps the refusals given on purpose', async () => {
    settings = { ...KEYS, xPostingEnabled: false };
    expect((await call('/api/x/request', { method: 'POST', endpoint: '/2/tweets' })).status).toBe(403);
    settings = { ...KEYS };
    expect(await call('/api/x/request', { method: 'GET', endpoint: '/2/users/me' }))
      .toEqual({ body: { error: 'Tars makes only a post, a reply or a delete of one tweet on X.' }, status: 400 });
    expect(await call('/api/socialdata/request', { endpoint: '/../keys' }))
      .toEqual({ body: { error: 'Tars makes only SocialData\'s Twitter reads.' }, status: 400 });
    settings = { ...KEYS, socialDataApiKey: '' };
    expect(await call('/api/socialdata/request', { endpoint: '/twitter/search' }))
      .toEqual({ body: { error: 'SocialData API key not configured. Please add your API key in Tars Settings > SocialData.' }, status: 400 });
    expect(await call('/api/slack/send', {})).toEqual({ body: { error: 'message is required' }, status: 400 });
    expect(await call('/api/mcp/not-a-server', {}, { id: 'not-a-server' }))
      .toEqual({ body: { error: 'not-a-server is not one of Tars\'s shared MCP servers' }, status: 404 });
    expect(h.sent).toEqual([]);
  });
});
