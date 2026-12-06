import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { Server } from 'http';

/**
 * What the local API's state says went wrong when it cannot listen (electron/services/api-server.ts,
 * getApiServerState().lastError): the port held by another process while it retries and once it gives up, and any
 * other failure to bind.
 *
 * How this can fail, written before the code:
 * 1. lastError holds the bind error's own text: an errno, the address and the port as Node words them;
 * 2. a failure other than a port in use (the system refusing the bind) holds its text, drops its cause, or is not
 *    logged;
 * 3. the phases change: retrying while the port is held, failed once Tars gives up or the bind is refused.
 *
 * The server is the real one, on a port of its own; a bind the system refuses is planted on the server it creates.
 * Once it gives up is held by api-server-port-retry.test.ts, whose run takes the backoff's fake clock.
 */

const h = vi.hoisted(() => ({ servers: [] as Server[] }));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-api-last-error-'));
let port = 0;

vi.mock('http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('http')>();
  const createServer = ((...args: Parameters<typeof actual.createServer>) => {
    const server = actual.createServer(...(args as [])) as Server;
    h.servers.push(server);
    return server;
  }) as typeof actual.createServer;
  return { ...actual, createServer, default: { ...actual, createServer } };
});
vi.mock('../../../electron/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/constants')>();
  // Read when the server listens, which is after beforeAll has picked it.
  return { ...actual, get API_PORT() { return port; }, API_TOKEN_FILE: path.join(tmp, 'api-token') };
});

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

let api: typeof import('../../../electron/services/api-server');
let squatter: net.Server | null = null;

function start(): void {
  api.startApiServer(
    null, { notificationsEnabled: false } as never, () => null, null, null, () => {}, () => {}, async () => 'pty',
    () => ({ notificationsEnabled: false } as never),
  );
}

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeAll(async () => { port = await freePort(); });
beforeEach(async () => {
  vi.resetModules();
  h.servers.length = 0;
  api = await import('../../../electron/services/api-server');
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  api.stopApiServer();
  await new Promise<void>(resolve => (squatter ? squatter.close(() => resolve()) : resolve()));
  squatter = null;
  errored.mockRestore();
  warned.mockRestore();
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');

describe('what the local API says when it cannot listen', () => {
  it('1, 3. a port held by another process: the sentence while it retries', async () => {
    squatter = net.createServer();
    await new Promise<void>(resolve => squatter!.listen(port, '127.0.0.1', resolve));
    start();
    await vi.waitUntil(() => api.getApiServerState().phase === 'retrying', { timeout: 3000, interval: 10 });

    const state = api.getApiServerState();
    expect(state.lastError).toBe(`Port ${port} is held by another process.`);
    for (const word of ['EADDRINUSE', 'address already in use', '127.0.0.1']) expect(state.lastError).not.toContain(word);
  });

  it('2, 3. a bind refused for another cause: the sentence with its clause, failed, the error in the log', () => {
    start();
    const server = h.servers.at(-1)!;
    expect(server.listening).toBe(false);
    const err = Object.assign(new Error(`listen EACCES: permission denied 127.0.0.1:${port}`), { code: 'EACCES', errno: -13, syscall: 'listen', address: '127.0.0.1', port });
    server.emit('error', err);

    const state = api.getApiServerState();
    expect(state.phase).toBe('failed');
    expect(state.lastError).toBe(`Tars could not open its local API on port ${port}: the system did not allow it.`);
    for (const word of ['EACCES', 'permission denied', 'listen', '127.0.0.1']) expect(state.lastError).not.toContain(word);
    expect(logged()).toContain(err.message);
  });
});
