import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as http from 'node:http';
import * as net from 'node:net';
import { startLoadGate, type LoadGate } from '../../../electron/services/load-gate';

/**
 * A load arrival's gate (services/load-gate.ts): an HTTP server on 127.0.0.1, one per arrival like its egress proxy,
 * the one place on loopback its session reaches Tars. Its sandbox opens the gate's port and not the API's nor the
 * endpoint proxy's; the session's CLAUDE_MGR_API_URL and its harness's endpoint base name the gate. The gate passes a
 * hook post with the arrival's own terminal token to the API, an endpoint request with the arrival's own endpoint
 * token to the endpoint proxy, and the hooks' instance proof (/api/health, which takes no token); nothing else. Here
 * with two stand-ins on loopback for the API and the endpoint proxy, which record what reaches them.
 *
 * How it fails, written before the code:
 *  G1. A hook post (POST /api/hooks/<name>) with the arrival's own terminal token does not reach the API as sent (its
 *      method, path and query, body, Authorization), or the API's answer does not come back as given (status, body).
 *  G2. An API request with a token that is not the arrival's own terminal token reaches the API, on any path, a hook
 *      post's included: another agent's terminal token, a token Tars never minted, none. Refused, nothing dialled.
 *  G3. Any API path but the hooks' and /api/health is passed with the arrival's own token: the fleet's listing
 *      (/api/agents), a message to an agent, its bootstrap, the memory, a task, the health of the fleet. A hook route
 *      by another method than POST.
 *  G4. /api/health is refused (the hooks ask it for their instance proof before they send a token, so a session
 *      whose /api/health fails posts nothing), or a token is carried to it.
 *  G5. An endpoint request (/v1/...) with the arrival's own endpoint token, as a Bearer or as `x-api-key`, does not
 *      reach the endpoint proxy as sent, or its answer does not stream back: a response written in parts arrives in
 *      parts, before its end.
 *  G6. A token opens the other side, or another arrival's: the arrival's terminal token on /v1, its endpoint token on
 *      a hook, another agent's endpoint token on /v1; or two tokens in one request (a Bearer and an `x-api-key`),
 *      which the gate and the proxy could read differently.
 *  G7. A path that names one thing and reaches another once the API reads it as a URL: a `.` or `..` segment, an
 *      encoded character (`%2e`, `%2f`, `%5c`, any `%`), a backslash, an empty segment, an absolute URL or `*` as the
 *      request's target. Each refused, nothing dialled.
 *  G8. CONNECT or an Upgrade (a WebSocket) is served or dialled.
 *  G9. It listens on another address than 127.0.0.1, or close() leaves its port listening.
 * (Added after the code, from its mutants, which survived the first G1 to G9: a hook post with a second token as
 * `x-api-key` (G2); /v1 by another method than GET or POST (G6); a backslash target that splits as a hook route and that
 * the API reads as `/api/hooks/x/../../agents`, and a target with no leading `/` that splits as one (G7); CONNECT
 * answered with the gate's 403, not merely dropped (G8).)
 */

const AGENT = 'agent-load-1';
const OTHER = 'agent-orchestrator';
const OWN_API = 'tok-own-terminal';
const OTHER_API = 'tok-other-terminal';
const OWN_EP = 'tep_own';
const OTHER_EP = 'tep_other';

interface Seen { method?: string; url?: string; auth?: string; apiKey?: string; body: string }

function standIn(name: string, seen: Seen[], answer: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<http.Server> {
  const s = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, apiKey: req.headers['x-api-key'] as string | undefined, body });
      answer(req, res);
    });
  });
  s.on('connect', (_r, sock) => { seen.push({ method: 'CONNECT', body: name }); sock.destroy(); });
  s.on('upgrade', (_r, sock) => { seen.push({ method: 'UPGRADE', body: name }); sock.destroy(); });
  return new Promise(r => s.listen(0, '127.0.0.1', () => r(s)));
}

const portOf = (s: http.Server | net.Server) => (s.address() as net.AddressInfo).port;

/** One raw request to the gate, its target exactly as written (no client normalises it). */
function raw(port: number, head: string, body = ''): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let data = '';
    sock.on('data', c => { data += c; });
    sock.on('end', () => {
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(data)?.[1] ?? 0);
      const head = data.slice(0, data.indexOf('\r\n\r\n'));
      let text = data.slice(data.indexOf('\r\n\r\n') + 4);
      // A chunked body, as the gate passes one on: its chunks joined.
      if (/^transfer-encoding: chunked$/im.test(head)) {
        let out = '';
        for (let i = 0; ;) {
          const eol = text.indexOf('\r\n', i);
          const n = parseInt(text.slice(i, eol), 16);
          if (!n) break;
          out += text.slice(eol + 2, eol + 2 + n);
          i = eol + 2 + n + 2;
        }
        text = out;
      }
      resolve({ status, text });
    });
    sock.on('error', reject);
    sock.write(`${head}\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  });
}

describe('load-gate', () => {
  const api: Seen[] = [];
  const endpoint: Seen[] = [];
  let apiServer: http.Server;
  let endpointServer: http.Server;
  let gate: LoadGate;
  const tokens = new Map([[OWN_API, AGENT], [OTHER_API, OTHER]]);
  const endpointTokens = new Map([[OWN_EP, AGENT], [OTHER_EP, OTHER]]);

  beforeAll(async () => {
    apiServer = await standIn('api', api, (req, res) => {
      res.writeHead(req.url?.startsWith('/api/hooks/') ? 200 : 299, { 'content-type': 'application/json', 'x-from': 'api' });
      res.end(JSON.stringify({ ok: true, url: req.url }));
    });
    endpointServer = await standIn('endpoint', endpoint, (_req, res) => {
      // A stream: a first part, then the rest a moment later (G5).
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: one\n\n');
      setTimeout(() => res.end('data: two\n\n'), 300);
    });
    gate = await startLoadGate({
      agentId: AGENT, apiPort: portOf(apiServer), endpointPort: portOf(endpointServer),
      apiTokenAgent: t => tokens.get(t), endpointTokenAgent: t => endpointTokens.get(t),
    });
  });
  afterAll(async () => {
    await gate?.close();
    for (const s of [apiServer, endpointServer]) await new Promise<void>(r => s.close(() => r()));
  });
  beforeEach(() => { api.length = 0; endpoint.length = 0; });

  const req = (method: string, target: string, headers: Record<string, string> = {}, body = '') =>
    raw(gate.port, [`${method} ${target} HTTP/1.1`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)].join('\r\n'), body);
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  it('G1: a hook post with its own terminal token reaches the API as sent, and its answer comes back', async () => {
    const r = await req('POST', '/api/hooks/status?x=1', { ...bearer(OWN_API), 'Content-Type': 'application/json' }, '{"agent_id":"agent-load-1","status":"running"}');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ ok: true, url: '/api/hooks/status?x=1' });
    expect(api).toEqual([{ method: 'POST', url: '/api/hooks/status?x=1', auth: `Bearer ${OWN_API}`, apiKey: undefined, body: '{"agent_id":"agent-load-1","status":"running"}' }]);
  });

  it('G2: another agent\'s token, a token never minted, or none: refused, on a hook too, nothing dialled', async () => {
    for (const h of [bearer(OTHER_API), bearer('tok-never-minted'), {}, { Authorization: OWN_API }, { 'x-api-key': OWN_API }, { ...bearer(OWN_API), 'x-api-key': OTHER_API }]) {
      expect((await req('POST', '/api/hooks/status', h, '{}')).status, JSON.stringify(h)).toBe(403);
      expect((await req('GET', '/api/agents', h)).status, JSON.stringify(h)).toBe(403);
    }
    expect(api).toEqual([]);
  });

  it('G3: the fleet\'s listing and every other API path refused with its own token; a hook by GET too', async () => {
    for (const [m, p] of [['GET', '/api/agents'], ['POST', '/api/agents/agent-orchestrator/message'], ['GET', `/api/agents/${AGENT}/bootstrap`],
      ['GET', '/api/memory/context'], ['POST', '/api/memory/remember'], ['GET', '/api/tasks/t-1'], ['GET', '/api/health/fleet'],
      ['GET', '/api/hooks/status'], ['PUT', '/api/hooks/status'], ['POST', '/api/hooks'], ['POST', '/api/hooks/'], ['GET', '/'], ['POST', '/v2/x']]) {
      expect((await req(m, p, bearer(OWN_API), '{}')).status, `${m} ${p}`).toBe(403);
    }
    expect(api).toEqual([]);
    expect(endpoint).toEqual([]);
  });

  it('G4: /api/health passes for the instance proof, with no token carried', async () => {
    const r = await req('GET', '/api/health?challenge=abc', { ...bearer(OWN_API), 'x-api-key': OWN_EP });
    expect(r.status).toBe(299);
    expect(api).toEqual([{ method: 'GET', url: '/api/health?challenge=abc', auth: undefined, apiKey: undefined, body: '' }]);
    expect((await req('POST', '/api/health', {}, '{}')).status).toBe(403);
  });

  it('G5: an endpoint request with its own endpoint token, Bearer or x-api-key, reaches the proxy and streams back', async () => {
    const got = await new Promise<{ first: string; firstAt: number; endAt: number; all: string; status?: number }>((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: gate.port, method: 'POST', path: '/v1/chat/completions', headers: { ...bearer(OWN_EP), 'content-type': 'application/json' } }, res => {
        let all = ''; let first = ''; let firstAt = 0;
        res.on('data', c => { if (!first) { first = String(c); firstAt = Date.now(); } all += c; });
        res.on('end', () => resolve({ first, firstAt, endAt: Date.now(), all, status: res.statusCode }));
      });
      r.on('error', reject);
      r.end('{"model":"m"}');
    });
    expect(got.status).toBe(200);
    expect(got.first).toBe('data: one\n\n');
    expect(got.endAt - got.firstAt).toBeGreaterThanOrEqual(200);
    expect(got.all).toBe('data: one\n\ndata: two\n\n');
    const r2 = await req('GET', '/v1/models', { 'x-api-key': OWN_EP });
    expect(r2.status).toBe(200);
    expect(endpoint).toEqual([
      { method: 'POST', url: '/v1/chat/completions', auth: `Bearer ${OWN_EP}`, apiKey: undefined, body: '{"model":"m"}' },
      { method: 'GET', url: '/v1/models', auth: undefined, apiKey: OWN_EP, body: '' },
    ]);
    expect(api).toEqual([]);
  });

  it('G6: each token opens its own side only, and one token per request', async () => {
    expect((await req('POST', '/v1/responses', bearer(OWN_API), '{}')).status).toBe(403);
    expect((await req('POST', '/v1/responses', bearer(OTHER_EP), '{}')).status).toBe(403);
    expect((await req('POST', '/v1/responses', { 'x-api-key': OTHER_EP }, '{}')).status).toBe(403);
    expect((await req('POST', '/v1/responses', {}, '{}')).status).toBe(403);
    expect((await req('POST', '/v1/responses', { ...bearer(OWN_EP), 'x-api-key': OTHER_EP }, '{}')).status).toBe(403);
    expect((await req('POST', '/v1/responses', { ...bearer(OTHER_EP), 'x-api-key': OWN_EP }, '{}')).status).toBe(403);
    expect((await req('POST', '/api/hooks/status', bearer(OWN_EP), '{}')).status).toBe(403);
    for (const m of ['PUT', 'DELETE', 'PATCH']) expect((await req(m, '/v1/responses', bearer(OWN_EP), '{}')).status, m).toBe(403);
    expect(endpoint).toEqual([]);
    expect(api).toEqual([]);
  });

  it('G7: a target that names one thing and reaches another: refused, nothing dialled', async () => {
    const targets = [
      '/api/hooks/../agents', '/api/hooks/./status', '/api/hooks/%2e%2e/agents', '/api/hooks/%2E%2E/agents', '/api/hooks/x%2f..%2f..%2fagents',
      '/api/hooks/status%00', '/api/hooks\\..\\agents', '/api/hooks//status', '//api/hooks/status', '/v1/../api/agents', '/v1/%2e%2e/api/agents',
      'http://127.0.0.1:31415/api/agents', '*', 'api/hooks/status', '/api/hooks/status#x',
      '/api/hooks/x\\..\\..\\agents', 'x/api/hooks/status',
    ];
    for (const t of targets) {
      const r = await req('POST', t, bearer(t.startsWith('/v1') ? OWN_EP : OWN_API), '{}');
      expect(r.status === 403 || r.status === 400, `${t}: ${r.status}`).toBe(true);
    }
    expect(api).toEqual([]);
    expect(endpoint).toEqual([]);
  });

  it('G8: CONNECT and an Upgrade are neither served nor dialled', async () => {
    const c = await raw(gate.port, `CONNECT 127.0.0.1:${portOf(apiServer)} HTTP/1.1\r\n${`Authorization: Bearer ${OWN_API}`}`).catch(() => ({ status: 0, text: '' }));
    expect(c.status).toBe(403);
    const u = await raw(gate.port, `GET /api/hooks/status HTTP/1.1\r\nAuthorization: Bearer ${OWN_API}\r\nUpgrade: websocket\r\nConnection: Upgrade`).catch(() => ({ status: 0, text: '' }));
    expect(u.status).not.toBe(101);
    expect(api).toEqual([]);
  });

  it('G9: on 127.0.0.1 only, and close() frees its port', async () => {
    const g = await startLoadGate({ agentId: AGENT, apiPort: portOf(apiServer), endpointPort: portOf(endpointServer), apiTokenAgent: () => undefined, endpointTokenAgent: () => undefined });
    expect(g.address).toBe('127.0.0.1');
    await g.close();
    const err = await new Promise<string>(r => net.connect(g.port, '127.0.0.1').on('connect', function (this: net.Socket) { this.destroy(); r('open'); }).on('error', e => r((e as NodeJS.ErrnoException).code ?? 'error')));
    expect(err).toBe('ECONNREFUSED');
  });
});
