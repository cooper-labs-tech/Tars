import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs';

/**
 * Every Hermes kanban call names its board.
 *
 * Without `?board=`, Hermes's kanban router answers from its "current" board (plugin_api.py `_resolve_board`,
 * `get_board`), and `hermes kanban boards switch` moves that pointer. A Tars that names no board follows it: after a
 * switch, its agents read and file on another board with no word of it, and a task id read on one board can be written
 * on the other, since Hermes's ids are unique within a board only. Until the kanban learns a project's own board
 * (PLAN-2, P1), every call names the `default` board.
 *
 * The ways this can fail, written before the code:
 * 1. a call sends no `board` at all, so Hermes picks its current board: the board read, each task call, the create, the
 *    comment;
 * 2. a call names a board for its read and none for its write, so the two can land on different boards;
 * 3. naming the board drops the tenant, so an agent sees every project's tasks;
 * 4. a board name is sent unencoded, and a space or an `&` changes the query;
 * 5. a caller that names a board (P1 will) is overridden by `default`.
 *
 * The gateway here is a recorder: what matters is the request each call sends. hermes-kanban-board-live.test.ts runs
 * the same calls against Hermes's own router, with its current board switched away from `default`.
 */

const { TMP_DATA_DIR } = vi.hoisted(() => {
  const base = process.getBuiltinModule('node:os').tmpdir();
  return { TMP_DATA_DIR: process.getBuiltinModule('node:path').join(base, `tars-hermes-board-named-${process.pid}-${Date.now()}`) };
});
vi.mock('../../../electron/constants', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../electron/constants')>()),
  DATA_DIR: TMP_DATA_DIR,
}));

const seen: string[] = [];
let server: http.Server;
let port = 0;

beforeAll(async () => {
  fs.mkdirSync(TMP_DATA_DIR, { recursive: true });
  server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url?.includes('/board') ? { columns: [] } : { id: 't_1' }));
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>(done => server.close(() => done()));
  fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
});

beforeEach(() => { seen.length = 0; });

const conn = () => ({ mode: 'local' as const, localPort: port, authMode: 'token' as const, token: 'tok' });

/** The board a recorded request named, or null when it named none. */
const boardOf = (line: string) => new URL(line.split(' ')[1], 'http://x').searchParams.get('board');

describe('every Hermes kanban call names its board', () => {
  it('names the default board on each of the six calls when the caller names none (1, 2)', async () => {
    const c = await import('../../../electron/services/hermes-client');
    await c.fetchHermesBoard(conn());
    await c.getHermesTask(conn(), 't_1');
    await c.createHermesTask(conn(), { title: 'x' });
    await c.updateHermesTask(conn(), 't_1', { status: 'done' });
    await c.addHermesTaskComment(conn(), 't_1', 'note');
    await c.deleteHermesTask(conn(), 't_1');
    expect(seen).toHaveLength(6);
    expect(seen.map(boardOf)).toEqual(['default', 'default', 'default', 'default', 'default', 'default']);
  });

  it('keeps the tenant beside the board (3)', async () => {
    const c = await import('../../../electron/services/hermes-client');
    await c.fetchHermesBoard(conn(), undefined, '/Users/you/my project');
    const q = new URL(seen[0].split(' ')[1], 'http://x').searchParams;
    expect(q.get('board')).toBe('default');
    expect(q.get('tenant')).toBe('/Users/you/my project');
  });

  it('encodes a board it is given, and does not override it (4, 5)', async () => {
    const c = await import('../../../electron/services/hermes-client');
    await c.fetchHermesBoard(conn(), 'a b&c');
    await c.getHermesTask(conn(), 't_1', 'a b&c');
    await c.createHermesTask(conn(), { title: 'x' }, 'a b&c');
    await c.updateHermesTask(conn(), 't_1', { status: 'done' }, 'a b&c');
    await c.addHermesTaskComment(conn(), 't_1', 'note', 'a b&c');
    await c.deleteHermesTask(conn(), 't_1', 'a b&c');
    expect(seen.map(boardOf)).toEqual(Array(6).fill('a b&c'));
    expect(seen.every(line => !line.includes('a b&c'))).toBe(true);
  });
});
