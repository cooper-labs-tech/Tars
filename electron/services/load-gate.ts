/**
 * A load arrival's gate: an HTTP server on 127.0.0.1, one per arrival like its egress proxy (egress-proxy.ts), and the
 * one place on loopback its session reaches Tars. Its sandbox opens the gate's port, not the API's nor the endpoint
 * proxy's (load-sandbox.ts); its terminal's CLAUDE_MGR_API_URL and its harness's endpoint base name the gate
 * (core/agent-pty.ts, traces-runtime.ts).
 *
 * It passes three things and refuses the rest, 403, before anything is dialled:
 * - a hook post, POST /api/hooks/<name>, with the arrival's own terminal token as a Bearer, to the API;
 * - GET /api/health, which the hooks ask for their instance proof before they send a token, with no token, to the API;
 * - an endpoint request, GET or POST /v1/..., with the arrival's own endpoint token (a Bearer or `x-api-key`, never
 *   both), to the endpoint proxy.
 * A token opens only its own side, and only the arrival's own agent's: whatever token a session holds, it reaches no
 * other route of the API, and speaks for no other agent.
 *
 * A target is taken only in the one spelling the API and the proxy read the same way: no `.` or `..` segment, no
 * empty one, no `%`, no backslash, no absolute URL. `new URL()` would resolve `/api/hooks/../agents` to the fleet's
 * listing after the gate had read a hook. CONNECT and Upgrades are refused.
 */

import * as http from 'node:http';
import type * as net from 'node:net';

export interface LoadGateOptions {
  /** The arrival's load agent. */
  agentId: string;
  /** Tars's API. */
  apiPort: number;
  /** The endpoint proxy. */
  endpointPort: number;
  /** The agent whose terminal this token is now (core/agent-tokens.ts), undefined for any other token. */
  apiTokenAgent(token: string): string | undefined;
  /** The agent whose endpoint session this token opened (traces-runtime.ts), undefined for any other token. */
  endpointTokenAgent(token: string): string | undefined;
}

export interface LoadGate {
  port: number;
  address: string;
  close(): Promise<void>;
}

/** Where a request goes, and the headers it goes with; or null, refused. */
export function gateRoute(o: Pick<LoadGateOptions, 'agentId' | 'apiTokenAgent' | 'endpointTokenAgent'>, method: string | undefined, target: string | undefined, headers: http.IncomingHttpHeaders): { to: 'api' | 'endpoint'; drop: string[] } | null {
  if (!target || !target.startsWith('/') || /[%\\#\s]/.test(target)) return null;
  const q = target.indexOf('?');
  const segments = (q < 0 ? target : target.slice(0, q)).split('/').slice(1);
  if (segments.some(s => s === '' || s === '.' || s === '..')) return null;
  const p = `/${segments.join('/')}`;
  const auth = headers.authorization;
  const apiKey = headers['x-api-key'];
  const bearer = typeof auth === 'string' && /^Bearer \S+$/.test(auth) ? auth.slice(7) : undefined;
  if (p === '/api/health') return method === 'GET' ? { to: 'api', drop: ['authorization', 'x-api-key'] } : null;
  if (segments.length === 3 && segments[0] === 'api' && segments[1] === 'hooks') {
    if (method !== 'POST' || apiKey !== undefined || !bearer) return null;
    return o.apiTokenAgent(bearer) === o.agentId ? { to: 'api', drop: [] } : null;
  }
  if (segments.length >= 2 && segments[0] === 'v1') {
    if (method !== 'GET' && method !== 'POST') return null;
    if ((auth !== undefined) === (apiKey !== undefined)) return null;
    const token = auth !== undefined ? bearer : typeof apiKey === 'string' ? apiKey : undefined;
    return token && o.endpointTokenAgent(token) === o.agentId ? { to: 'endpoint', drop: [] } : null;
  }
  return null;
}

/** Hop-by-hop headers, never passed on; the host is the upstream's own. */
const HOP = ['connection', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host'];

function refuse(res: http.ServerResponse): void {
  res.writeHead(403, { 'content-type': 'application/json', connection: 'close' });
  res.end(JSON.stringify({ error: 'refused by the load arrival\'s gate', code: 'load_gate' }));
}

export function startLoadGate(o: LoadGateOptions): Promise<LoadGate> {
  const server = http.createServer((req, res) => {
    const route = gateRoute(o, req.method, req.url, req.headers);
    if (!route) { req.resume(); refuse(res); return; }
    const port = route.to === 'api' ? o.apiPort : o.endpointPort;
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.includes(k) && !route.drop.includes(k) && v !== undefined) headers[k] = v;
    headers.host = `127.0.0.1:${port}`;
    const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers }, upRes => {
      const back: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(upRes.headers)) if (!HOP.includes(k) && v !== undefined) back[k] = v;
      res.writeHead(upRes.statusCode ?? 502, back);
      upRes.pipe(res);
    });
    up.on('error', () => {
      if (!res.headersSent) { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'Tars did not answer', code: 'load_gate_upstream' })); }
      else res.destroy();
    });
    // The session gone, its request upstream ends too (an endpoint's long hold among them).
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    req.pipe(up);
  });
  const shut = (sock: net.Socket) => { sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); };
  server.on('connect', (_req, sock: net.Socket) => shut(sock));
  server.on('upgrade', (_req, sock: net.Socket) => shut(sock));
  server.on('clientError', (_err, sock: net.Socket) => { if (sock.writable) sock.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const a = server.address() as net.AddressInfo;
      resolve({
        port: a.port,
        address: a.address,
        close: () => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); }),
      });
    });
  });
}
