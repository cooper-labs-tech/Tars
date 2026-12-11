import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Tars's Hermes kanban calls against Hermes's own router, with Hermes's current board switched away from `default`.
 *
 * __tests__/fixtures/hermes-kanban-router.py mounts Hermes's kanban router (plugins/kanban/dashboard/plugin_api.py) in a
 * throwaway HERMES_HOME and pins no board, so a call that names none resolves to Hermes's current board, as on a
 * gateway. The test creates a second board, makes it current, then runs the six calls Tars makes, through
 * hermes-client as Tars runs it. Measured on Hermes 0.23.4 before the fix: the create lands on the other board.
 *
 * The ways this can fail, written before the code (with hermes-kanban-board-named.test.ts):
 * 1. a task Tars files lands on whichever board is current, not on `default`;
 * 2. the board read lists the current board's tasks, so an agent sees another board's;
 * 3. a task read, updated, commented or deleted by id is looked up on the current board, which may hold another task
 *    with the same id, or none;
 * 4. the tenant filter stops working once a board is named.
 *
 * Runs where a Hermes checkout is: TARS_HERMES_TREE (a Hermes source tree) and TARS_HERMES_PYTHON (a python with its
 * dependencies), as e2e/kanban-hermes.live.spec.ts does. Skipped elsewhere, the CI included.
 */

const TREE = process.env.TARS_HERMES_TREE;
const PYTHON = process.env.TARS_HERMES_PYTHON;
const live = !!TREE && !!PYTHON && fs.existsSync(path.join(TREE, 'hermes_cli'));

const { TMP_DATA_DIR } = vi.hoisted(() => {
  const base = process.getBuiltinModule('node:os').tmpdir();
  return { TMP_DATA_DIR: process.getBuiltinModule('node:path').join(base, `tars-hermes-board-live-${process.pid}-${Date.now()}`) };
});
vi.mock('../../../electron/constants', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../electron/constants')>()),
  DATA_DIR: TMP_DATA_DIR,
}));

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address() as net.AddressInfo;
    s.close(() => resolve(port));
  });
});

let router: ChildProcess | undefined;
let port = 0;
let home = '';
const kanban = () => `http://127.0.0.1:${port}/api/plugins/kanban`;

async function json(url: string, init?: RequestInit): Promise<any> {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${init?.method ?? 'GET'} ${url}: ${r.status} ${await r.text()}`);
  return r.json();
}

/** The task ids on one board, named explicitly. */
async function idsOn(board: string): Promise<string[]> {
  const b = await json(`${kanban()}/board?board=${board}`);
  return (b.columns ?? []).flatMap((c: { tasks?: Array<{ id: string }> }) => (c.tasks ?? []).map(t => t.id));
}

describe.skipIf(!live)("Tars's Hermes calls stay on the default board when Hermes's current board moves", () => {
  beforeAll(async () => {
    fs.mkdirSync(TMP_DATA_DIR, { recursive: true });
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-hermes-router-'));
    port = await freePort();
    router = spawn(PYTHON!, [path.join(__dirname, '../../fixtures/hermes-kanban-router.py'), TREE!, home, String(port)], { stdio: 'ignore' });
    for (let i = 0; i < 120; i++) {
      try { await json(`http://127.0.0.1:${port}/api/status`); break; } catch { await new Promise(r => setTimeout(r, 250)); }
    }
    await json(`${kanban()}/boards`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: 'other' }) });
    const switched = await json(`${kanban()}/boards/other/switch`, { method: 'POST' });
    expect(switched.current).toBe('other');
  }, 60_000);

  afterAll(() => {
    if (router?.pid) router.kill();
    if (home) fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
  });

  it('files, lists, reads, updates, comments and deletes on default, and leaves the current board alone (1 to 4)', async () => {
    const c = await import('../../../electron/services/hermes-client');
    const conn = { mode: 'local' as const, localPort: port, authMode: 'token' as const, token: 'tok' };

    const made = await c.createHermesTask(conn, { title: 'filed by Tars', tenant: '/projects/alpha' });
    expect(made.success).toBe(true);
    const id = (made as { task: { task?: { id: string }; id?: string } }).task.task?.id
      ?? (made as { task: { id: string } }).task.id;
    expect(await idsOn('default')).toEqual([id]);
    expect(await idsOn('other')).toEqual([]);

    const listed = await c.fetchHermesBoard(conn, undefined, '/projects/alpha');
    expect(JSON.stringify(listed)).toContain(id);
    const otherTenant = await c.fetchHermesBoard(conn, undefined, '/projects/beta');
    expect(JSON.stringify(otherTenant)).not.toContain(id);

    expect((await c.getHermesTask(conn, id)).success).toBe(true);
    expect((await c.updateHermesTask(conn, id, { priority: 2 })).success).toBe(true);
    expect((await c.addHermesTaskComment(conn, id, 'a note')).success).toBe(true);
    expect((await c.deleteHermesTask(conn, id)).success).toBe(true);
    expect(await idsOn('other')).toEqual([]);
  }, 60_000);
});
