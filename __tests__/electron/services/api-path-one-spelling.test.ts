import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as http from 'http';
import * as net from 'net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The local API reads a request's path as it was received, spelled one way (the Audit's gate of #747). Written
 * before the code, failures first.
 *
 * How the server can fail:
 *  1. A path with a dot segment (`/a/../b`) is answered as the path it resolves to: one request read as two paths,
 *     the one it names and the one it reaches.
 *  2. The same with the dots percent-encoded (`%2e%2e`, `.%2E`), which the URL parser decodes as dot segments.
 *  3. A path starting with two slashes (`//../b`), which the URL parser reads as a host followed by a path.
 *  4. A path the parser rewrites otherwise (a backslash read as a slash).
 *  5. The guard refuses the paths Tars's own callers send: a plain path, a query, an encoded character that is no
 *     dot (`%2F`, `%20`), an id.
 * A path spelled two ways is a 404, the answer for a path that does not exist, with nothing said about why.
 *
 * The real server on a port of its own; requests sent with `http.request`, which sends the path as written (`fetch`
 * would resolve it first).
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-api-spelling-'));
let port = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: picked } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(picked));
    });
  });
}

vi.mock('../../../electron/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/constants')>();
  // Read when the server listens, after beforeAll has picked it.
  return { ...actual, get API_PORT() { return port; }, API_TOKEN_FILE: path.join(tmp, 'api-token') };
});

let api: typeof import('../../../electron/services/api-server');

/** One request with its path exactly as written. */
function get(rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  port = await freePort();
  api = await import('../../../electron/services/api-server');
  api.startApiServer(null, { notificationsEnabled: false } as never, () => null, null, null, () => {}, () => {}, async () => 'pty',
    () => ({ notificationsEnabled: false } as never));
  await vi.waitUntil(() => api.getApiServerState().phase === 'listening', { timeout: 5000, interval: 20 });
});

afterAll(() => {
  api.stopApiServer();
});

describe('a request\'s path, spelled one way', () => {
  it('5. the paths Tars\'s callers send are answered as before', async () => {
    expect((await get('/api/health')).status).toBe(200);
    expect((await get('/api/health?x=..%2F..')).status).toBe(200);
    // No token: refused by the token check, not by the path's.
    expect((await get('/api/agents/a%2Fb')).status).toBe(401);
    expect((await get('/api/agents/a%20b')).status).toBe(401);
  });

  it('1 to 4. a path the parser would read as another is a 404, whatever it resolves to', async () => {
    const twoWays = [
      '/api/x/../health',
      '/api/./health',
      '/api/x/%2e%2e/health',
      '/api/x/.%2E/health',
      '/api/%2e/health',
      '//../api/health',
      '//x/api/health',
      '/api/x\\..\\health',
    ];
    const answers: Record<string, number> = {};
    for (const p of twoWays) answers[p] = (await get(p)).status;
    expect(answers).toEqual(Object.fromEntries(twoWays.map((p) => [p, 404])));
    const refused = await get('/api/x/../health');
    expect(JSON.parse(refused.body)).toEqual({ error: 'Not found' });
  });
});
