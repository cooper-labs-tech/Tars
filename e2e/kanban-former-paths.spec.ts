import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A moved project's agents keep the kanban tasks Hermes holds under its former path, in the real app (PR #873).
 *
 * Hermes keeps a task's tenant (the project's path) exactly as it was filed, and cannot change it. After a project's
 * folder moved, its agents listed none of the tasks filed before the move, and every old id answered "No task ... in
 * this project". Tars now reads the project's former paths from its record in ~/.tars/project-registry.json.
 *
 * The chain, end to end: the real app on a sandbox HOME, whose ~/.tars holds the registry; the real kanban MCP server
 * (mcp-kanban/dist/bundle.js), run with the agent's own terminal token as Tars mints it, spoken to over stdio as a CLI
 * speaks to it; the API's kanban routes; and a stand-in of Hermes's kanban plugin, on the loopback, which the
 * sandbox's connection file names. The stand-in matches a tenant loosely, by its start, as a gateway that filtered
 * badly would: asked for `<home>/tars`, it also hands back `<home>/tars-hermes`, a project whose path only starts the
 * same way. Tars's own exact match is what keeps that one out.
 *
 * The project moved from `<home>/tars` to `<home>/usetars/tars`. Asserted:
 * 1. Mover, a worker of the moved project, lists the task filed under the former path, claims it and finishes it,
 *    and the stand-in records the claim on its lane and the task done;
 * 2. the task of `<home>/tars-hermes` stays out: not listed, "No task" to get_task and assign_task, and the stand-in
 *    records no write to it;
 * 3. a task Mover files now goes under the current path, not the former one;
 * 4. Tars asked the board for both paths.
 *
 * Red on main (8ef578b5ec's parent): the former path's task is not listed. The artefact: values.json (every tool's
 * answer, every request the stand-in took, the board at the end) in the run directory.
 */

const MOVER = 'eeee5555-0000-4000-8000-0000000000e5';
const VERSION = '0.21.5';

type Reply = { result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: unknown };
type Answer = { tool: string; args: Record<string, unknown>; text: string; isError: boolean };
type Task = { id: string; title: string; body: string; tenant: string; status: string; assignee: string | null; priority: number; result?: string | null; summary?: string | null };
type Seen = { method: string; path: string; tenant?: string | null; body?: unknown };

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address() as net.AddressInfo;
    s.close(() => resolve(port));
  });
});

test('a moved project\'s agent lists, claims and finishes the kanban task filed under its former path, and a lookalike project\'s stays out', async () => {
  test.setTimeout(180_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-kanban-former-'));
  const former = path.join(home, 'tars');
  const current = path.join(home, 'usetars', 'tars');
  const lookalike = path.join(home, 'tars-hermes');
  const dir = path.join(home, '.tars');
  // The former folder is gone: the project moved.
  for (const d of [current, lookalike, dir]) fs.mkdirSync(d, { recursive: true });

  // The stand-in of Hermes's kanban plugin, and everything asked of it.
  const board = new Map<string, Task>();
  const comments = new Map<string, string[]>();
  const seen: Seen[] = [];
  const seed = (t: Partial<Task> & Pick<Task, 'id' | 'title' | 'tenant'>) => board.set(t.id, { body: '', status: 'scheduled', assignee: 'tars:unclaimed', priority: 0, ...t });
  seed({ id: 't_0ld0f1ed', title: 'Filed before the move', tenant: former, body: 'Filed under the former path.' });
  seed({ id: 't_100ka11e', title: 'Not this project', tenant: lookalike, body: 'Filed by the lookalike project.' });
  let nextId = 1;
  const columns = (tasks: Task[]) => ['triage', 'todo', 'scheduled', 'ready', 'running', 'blocked', 'review', 'done']
    .map(name => ({ name, tasks: tasks.filter(t => t.status === name) }));
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://stand-in');
      const body = raw ? JSON.parse(raw) as Record<string, unknown> : undefined;
      const tenant = url.searchParams.get('tenant');
      seen.push({ method: req.method ?? '', path: url.pathname, ...(tenant !== null ? { tenant } : {}), ...(body ? { body } : {}) });
      const send = (status: number, out: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out)); };
      const one = /^\/api\/plugins\/kanban\/tasks\/([^/]+)(\/comments)?$/.exec(url.pathname);
      if (req.method === 'GET' && url.pathname === '/api/status') return send(200, { version: VERSION, auth_required: false });
      if (req.method === 'GET' && url.pathname === '/api/plugins/kanban/board') {
        // Loose on purpose: a tenant that only starts like the one asked for is handed back too.
        return send(200, { columns: columns([...board.values()].filter(t => !tenant || t.tenant.startsWith(tenant))) });
      }
      if (req.method === 'POST' && url.pathname === '/api/plugins/kanban/tasks') {
        const task: Task = { id: `t_new${String(nextId++).padStart(5, '0')}`, title: '', body: '', tenant: '', status: 'ready', assignee: null, priority: 0, ...(body as Partial<Task>) };
        board.set(task.id, task);
        return send(200, { task });
      }
      if (one && board.has(one[1])) {
        const id = one[1];
        if (req.method === 'GET' && !one[2]) return send(200, { task: board.get(id), comments: (comments.get(id) ?? []).map(b => ({ body: b })) });
        if (req.method === 'PATCH' && !one[2]) {
          const task = { ...board.get(id)!, ...(body as Partial<Task>) };
          board.set(id, task);
          return send(200, { task });
        }
        if (req.method === 'POST' && one[2]) {
          comments.set(id, [...(comments.get(id) ?? []), String((body as { body?: unknown } | undefined)?.body ?? '')]);
          return send(200, { ok: true });
        }
      }
      return send(404, { detail: 'Not Found' });
    });
  });
  const hermesPort = await freePort();
  await new Promise<void>(r => server.listen(hermesPort, '127.0.0.1', () => r()));

  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: MOVER, name: 'Mover', character: 'robot', provider: 'claude', status: 'idle', role: 'worker', permissionMode: 'normal',
    projectPath: current, skills: [], createdAt: '2026-12-10T08:00:00.000Z', lastActivity: '2026-12-10T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([current, lookalike]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: hermesPort, authMode: 'token' }));
  // The move's record, in the project-move plan's shape.
  const registry = { version: 1, projects: [{ path: current, formerPaths: [{ path: former }] }] };
  fs.writeFileSync(path.join(dir, 'project-registry.json'), JSON.stringify(registry, null, 2));

  const port = apiPort(31523);
  const dist = path.resolve('electron', 'dist');
  const values: Record<string, unknown> = { home, former, current, lookalike, registry, hermesPort };
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const calls: Answer[] = [];
  let mcp: ChildProcessWithoutNullStreams | undefined;
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, {
      env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
    });
    await app.firstWindow();
    // What Tars hands the agent's CLI and its tools: the terminal's own token, and the instance they check.
    const identity = await app.evaluate((_e, { dist, id }) => {
      const tokens = process.mainModule!.require(`${dist}/core/agent-tokens.js`);
      return { token: tokens.mintAgentToken(id) as string, instance: tokens.tarsInstanceId() as string };
    }, { dist, id: MOVER });

    mcp = spawn(process.execPath, [path.resolve('mcp-kanban', 'dist', 'bundle.js')], {
      env: {
        PATH: process.env.PATH ?? '', HOME: home, CLAUDE_MGR_API_URL: `http://127.0.0.1:${port}`, CLAUDE_MGR_API_TOKEN: identity.token,
        CLAUDE_AGENT_ID: MOVER, CLAUDE_AGENT_NAME: 'Mover', CLAUDE_PROJECT_PATH: current, TARS_INSTANCE_ID: identity.instance,
      },
    });
    const replies = new Map<number, (msg: Reply) => void>();
    let buffered = '';
    mcp.stdout.on('data', (chunk) => {
      buffered += chunk;
      for (let at = buffered.indexOf('\n'); at >= 0; at = buffered.indexOf('\n')) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (typeof msg.id === 'number') replies.get(msg.id)?.(msg);
      }
    });
    let rpcId = 1;
    const rpc = (method: string, params: unknown) => new Promise<Reply>((resolve) => {
      const id = rpcId++;
      replies.set(id, resolve);
      mcp!.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const mover = async (tool: string, args: Record<string, unknown>): Promise<Answer> => {
      const reply = await rpc('tools/call', { name: tool, arguments: args });
      const answer = {
        tool, args,
        text: reply.result?.content?.map((c) => c.text ?? '').join('\n') ?? JSON.stringify(reply.error),
        isError: !!reply.result?.isError || !!reply.error,
      };
      calls.push(answer);
      keep({ calls, seen });
      return answer;
    };
    const ok = async (p: Promise<Answer>): Promise<Answer> => {
      const a = await p;
      expect(a.isError, `${a.tool} ${JSON.stringify(a.args)}: ${a.text}`).toBe(false);
      return a;
    };
    const writesTo = (id: string) => seen.filter(s => s.method !== 'GET' && s.path.startsWith(`/api/plugins/kanban/tasks/${id}`));

    // 1. Listed, claimed and finished: the task filed under the former path.
    const listed = await ok(mover('list_tasks', {}));
    expect(listed.text, 'the task filed under the former path is listed').toContain('t_0ld0f1ed');
    expect(listed.text, 'the lookalike project\'s task is not').not.toContain('t_100ka11e');
    expect((await ok(mover('assign_task', { task_id: 't_0ld0f1ed' }))).text).toContain('is yours now');
    expect(board.get('t_0ld0f1ed')).toMatchObject({ assignee: `tars:${MOVER}`, status: 'ready', tenant: former });
    await ok(mover('update_task_progress', { task_id: 't_0ld0f1ed', progress: 50 }));
    expect((await ok(mover('mark_task_done', { task_id: 't_0ld0f1ed', summary: 'Done after the move.' }))).text).toContain('is done');
    expect(board.get('t_0ld0f1ed')).toMatchObject({ status: 'done', result: 'Done after the move.', tenant: former });
    expect((await ok(mover('list_tasks', { column: 'done' }))).text).toContain('t_0ld0f1ed');

    // 2. The lookalike project's task stays out, read or written, by its id or by the start of it.
    for (const [tool, args] of [['get_task', { task_id: 't_100ka11e' }], ['assign_task', { task_id: 't_100ka11e' }], ['get_task', { task_id: 't_100' }]] as const) {
      const a = await mover(tool, args);
      expect(a.isError, `${tool} ${JSON.stringify(args)}: ${a.text}`).toBe(true);
      expect(a.text).toContain('No task');
    }
    expect(writesTo('t_100ka11e'), 'nothing was written to the lookalike project\'s task').toEqual([]);
    expect(board.get('t_100ka11e')).toMatchObject({ status: 'scheduled', assignee: 'tars:unclaimed' });

    // 3. Filed now: under the current path.
    const filed = await ok(mover('create_task', { title: 'Filed after the move', description: 'New.' }));
    const newId = /\[(t_[0-9a-z]+)\]/.exec(filed.text)?.[1];
    expect(newId, filed.text).toBeTruthy();
    expect(board.get(newId!)?.tenant, 'a new task goes under the current path').toBe(current);

    // 4. The board was asked for the current path and the former one.
    const asked = [...new Set(seen.filter(s => s.path === '/api/plugins/kanban/board').map(s => s.tenant))];
    expect(asked.sort()).toEqual([current, former].sort());
    keep({ calls, seen, asked, finalBoard: [...board.values()], comments: Object.fromEntries(comments) });
  } finally {
    keep({ calls, seen, finalBoard: [...board.values()] });
    mcp?.kill();
    await app?.close();
    await new Promise(r => server.close(r));
    await removeHome(home);
  }
});
