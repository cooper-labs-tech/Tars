import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

/**
 * What the window's call says when the Hermes gateway does not answer it at all.
 *
 * Every Hermes call of the window (the Kanban, the schedules, the model picker, the memory files) reaches the gateway
 * through hermesRequest, and none of them catches a request that fails: the handler rejects, and the window's call is
 * answered by the wrapper (electron/core/ipc-handle.ts) with its sentence and the cause's clause. The window never shows
 * the error's own words; it reads the clause to say what happened: "the server could not be reached" (nothing
 * listening, no such host) or "it took too long to answer" (a gateway that went quiet, a tunnel that hangs).
 *
 * How it fails, written before the fix:
 * 1. A gateway that takes the connection and then says nothing rejects with an error no code names, so the call says
 *    only its sentence: the window cannot tell a slow gateway from any other failure.
 * 2. The request is left open once its time is up, so the gateway's socket stays held.
 * 3. Nothing listening at the address no longer says the server could not be reached.
 * 4. The log no longer says it was a timeout: the error the wrapper logs loses its words.
 */

type Listener = (event: unknown, ...args: unknown[]) => unknown;
const { registered } = vi.hoisted(() => ({ registered: new Map<string, Listener>() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, listener: Listener) => { registered.set(channel, listener); } },
}));

import { handle, FAILED } from '../../../electron/core/ipc-handle';
import { hermesRequest } from '../../../electron/services/hermes-client';

/** The clauses the window reads. Written out: they are the contract with its pages, not a copy of a constant. */
const TOOK_TOO_LONG = 'it took too long to answer';
const NOT_REACHED = 'the server could not be reached';
const said = (clause: string) => `${FAILED.replace(/\.$/, '')}: ${clause}.`;

let silent: http.Server;
let silentUrl = '';
const held = new Set<Socket>();
const released: Socket[] = [];

beforeAll(async () => {
  // Takes the request, reads it, and never answers.
  silent = http.createServer((req) => { req.resume(); });
  silent.on('connection', (socket) => {
    held.add(socket);
    socket.on('close', () => { held.delete(socket); released.push(socket); });
  });
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  silentUrl = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const socket of held) socket.destroy();
  await new Promise<void>((resolve) => silent.close(() => resolve()));
});

afterEach(() => { vi.restoreAllMocks(); registered.clear(); });

/** A port nothing listens on: one the system gave, then closed. */
async function closedPort(): Promise<string> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

/** The window's call, as the Kanban makes it: the board, from the gateway at `baseUrl`. */
async function theWindowAsks(baseUrl: string): Promise<Error> {
  handle('hermes:kanban:board', () => hermesRequest(baseUrl, '/api/plugins/kanban/board', { timeoutMs: 150 }));
  const listener = registered.get('hermes:kanban:board');
  if (!listener) throw new Error('hermes:kanban:board is not registered');
  try {
    await listener({ sender: 'the window' });
  } catch (err) {
    return err as Error;
  }
  throw new Error('the call did not reject');
}

describe('a Hermes call the gateway does not answer', () => {
  it('1. a gateway that goes quiet: the call says it took too long to answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = await theWindowAsks(silentUrl);
    expect(err.message).toBe(said(TOOK_TOO_LONG));
  });

  it('2. the request is closed once its time is up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = released.length;
    await theWindowAsks(silentUrl);
    await vi.waitFor(() => expect(released.length).toBeGreaterThan(before), { timeout: 2_000 });
  });

  it('3. nothing listening at the address: the call says the server could not be reached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = await theWindowAsks(await closedPort());
    expect(err.message).toBe(said(NOT_REACHED));
  });

  it('4. the log still says it was a timeout, under the channel', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await theWindowAsks(silentUrl);
    expect(logged).toHaveBeenCalledTimes(1);
    const [where, error] = logged.mock.calls[0];
    expect(String(where)).toContain('[hermes:kanban:board]');
    expect(String(error)).toMatch(/\btimeout\b/);
  });
});
