import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';

/**
 * An agy terminal is typed into only at rest (the Audit's M1 on #871 at fed7c9155d). agy's permission and trust
 * dialogs are drawn only for a signed-in account, so they are not measured, and dialogOnScreen
 * (core/terminal-mirror.ts) does not know them: a message typed while one is drawn could answer it for the user.
 * Until they are measured, whatever Tars types into an agy agent at work waits for its turn's end, as `queue` does.
 * The routes, the queue, the terminals' writer and the task ledger are the real ones; the terminals are fake ptys.
 *
 * How it fails, written before the code (2026-12-11):
 * A1. send_message in its default mode (`auto`) to an agy worker in a turn is typed into that turn.
 * A2. The same with `note-now`, which is `auto` for a note.
 * A3. /message (an alias of `auto`) to an agy worker in a turn is typed into that turn.
 * A4. A task delegated to an agy worker in a turn is typed into that turn.
 * A5. Held for the turn's end, the message is never typed in once agy rests (it waits for ever).
 * A6. The rule reaches another CLI: `auto` to a claude worker in a turn no longer goes into the turn.
 * A7. An agy worker at rest has its `auto` message held, though no turn runs.
 */

type FakePty = { pid: number; process: string; write: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn>; onExit: ReturnType<typeof vi.fn> };
const spawned = vi.hoisted(() => [] as FakePty[]);
vi.mock('node-pty', () => ({
  spawn: vi.fn((file: string): FakePty => {
    const t: FakePty = { pid: 7000 + spawned.length, process: file, write: vi.fn(), kill: vi.fn(), resize: vi.fn(), onData: vi.fn(), onExit: vi.fn() };
    spawned.push(t);
    return t;
  }),
}));
let uuidCounter = 0;
vi.mock('uuid', () => ({ v4: vi.fn(() => `pty-spawned-${++uuidCounter}`) }));
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd() }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));
vi.mock('../../../../electron/services/memory-hub', () => ({ needsPromptInjection: () => false, assembleDigest: async () => '', wrapDigestForPrompt: (d: string) => d }));

import { registerAgentRoutes, resetWaitsDigest } from '../../../../electron/services/api-routes/agent-routes';
import { registerTaskRoutes } from '../../../../electron/services/api-routes/task-routes';
import { resetLaunches } from '../../../../electron/core/agent-launch';
import { agents, wireDialogProbe } from '../../../../electron/core/agent-manager';
import { ptyProcesses, resetTerminalInput } from '../../../../electron/core/pty-manager';
import { spawnAgentPty } from '../../../../electron/core/agent-pty';
import { oneTaskQueue } from '../../../../electron/core/one-task';
import { startTaskWatch, stopTaskWatch } from '../../../../electron/services/task-watch';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';
import type { AgentStatus, AppSettings } from '../../../../electron/types';

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-typed-at-rest-'));
let routes: RouteApp & { routes: Array<{ method: string; pattern: string | RegExp; handler: (req: RouteRequest, send: (data: unknown, status?: number) => void, ctx: RouteContext) => unknown }> };
let ctx: RouteContext;
const used = new Set<string>();

type Answer = { data: Record<string, unknown>; status: number };

/** A route called as the agent `caller` presents its own token. */
function call(method: string, url: string, body: Record<string, unknown>, caller: string | undefined) {
  const pathname = url.split('?')[0];
  const route = routes.routes.find(r => r.method === method && (typeof r.pattern === 'string' ? r.pattern === pathname : r.pattern.test(pathname)))!;
  const m = typeof route.pattern === 'string' ? [pathname] : pathname.match(route.pattern)!;
  let got: Answer | undefined;
  const req = {
    method, pathname, url: new URL(`http://localhost${url}`), body, raw: { headers: {}, on: () => {} }, res: {},
    params: m[1] ? { id: m[1] } : {}, callerAgentId: caller,
  } as unknown as RouteRequest;
  const done = route.handler(req, (data, status = 200) => { if (!got) got = { data: data as Record<string, unknown>, status }; }, ctx);
  return { done: Promise.resolve(done), answer: () => got };
}

function member(id: string, extra: Partial<AgentStatus> = {}): AgentStatus {
  used.add(id);
  const agent = {
    id, name: id.toUpperCase(), role: 'worker', status: 'idle', projectPath: project, provider: 'claude', skills: [], output: [],
    lastActivity: new Date().toISOString(), permissionMode: 'auto', ...extra,
  } as AgentStatus;
  agents.set(id, agent);
  return agent;
}

/** An agent whose terminal runs its CLI (the foreground process is what cliRunningIn reads). */
function withCli(id: string, provider: 'antigravity' | 'claude', status: AgentStatus['status']) {
  const binary = provider === 'claude' ? 'claude' : 'agy';
  const terminal = spawnAgentPty({ binaryName: binary, shell: '/bin/bash', args: ['-l'], runsCommand: false, cwd: project, cols: 120, rows: 30, env: { CLAUDE_AGENT_ID: id } }) as unknown as FakePty;
  terminal.process = provider === 'claude' ? '2.1.300' : 'agy';
  ptyProcesses.set(`pty-${id}`, terminal as never);
  const agent = member(id, { status, provider, ptyId: `pty-${id}`, ptyCwd: project, currentSessionId: `sess-${id}` });
  return { agent, terminal };
}
const typedInto = (t: FakePty) => t.write.mock.calls.map(c => String(c[0])).join('');
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  resetWaitsDigest();
  resetLaunches(); vi.useFakeTimers(); agents.clear(); ptyProcesses.clear(); spawned.length = 0; used.clear();
  const ledgerDir = fs.mkdtempSync(path.join(project, 'ledger-'));
  startTaskWatch(path.join(ledgerDir, 'l.jsonl'), path.join(ledgerDir, 't.jsonl'), path.join(ledgerDir, 'r.jsonl'));
  routes = { routes: [], add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); }, get(p, h) { this.add('GET', p, h); }, post(p, h) { this.add('POST', p, h); }, put(p, h) { this.add('PUT', p, h); }, delete(p, h) { this.add('DELETE', p, h); } } as typeof routes;
  const settings = {} as AppSettings;
  ctx = { mainWindow: null, appSettings: settings, getAppSettings: () => settings, getTelegramBot: () => null, getSlackApp: () => null, slackResponseChannel: null, slackResponseThreadTs: null, handleStatusChangeNotificationCallback: vi.fn(), sendNotificationCallback: vi.fn(), initAgentPtyCallback: vi.fn(async () => 'unused'), agentStatusEmitter: new EventEmitter() } as RouteContext;
  registerAgentRoutes(routes, ctx);
  registerTaskRoutes(routes);
  // What main.ts wires at launch: a message sent to wait for a turn's end reads the agents.
  wireDialogProbe();
  member('orch', { role: 'orchestrator', status: 'running' });
});

afterEach(() => {
  for (const id of used) {
    for (const t of oneTaskQueue.queued(id)) oneTaskQueue.cancel(t.ref);
    oneTaskQueue.runEnded(id);
  }
  for (const t of spawned) resetTerminalInput(t as never);
  vi.useRealTimers();
  stopTaskWatch();
});

describe('an agy terminal is typed into only at rest (the Audit\'s M1 on #871)', () => {
  it('A1, A5. send_message in auto to an agy worker in a turn waits for its end, said queued, then goes in', async () => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'running');
    const sent = call('POST', '/api/agents/ag/dispatch', { message: 'MSG-AUTO look at this' }, 'orch');
    await later(3000);
    await sent.done;
    expect(sent.answer()?.data, JSON.stringify(sent.answer())).toMatchObject({ success: true, queued: true });
    expect(typedInto(terminal), 'typed into the turn, where a dialog may be drawn').not.toContain('MSG-AUTO');
    agent.status = 'idle';
    await later(3000);
    expect(typedInto(terminal), 'typed in once agy rests').toContain('MSG-AUTO');
  });

  it('A2. a note-now to an agy worker in a turn waits for its end', async () => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'running');
    const sent = call('POST', '/api/agents/ag/dispatch', { message: 'NOTE-NOW read this', mode: 'note-now' }, 'orch');
    await later(3000);
    await sent.done;
    expect(sent.answer()?.data, JSON.stringify(sent.answer())).toMatchObject({ success: true, note: true });
    expect(typedInto(terminal)).not.toContain('NOTE-NOW');
    agent.status = 'idle';
    await later(3000);
    expect(typedInto(terminal)).toContain('NOTE-NOW');
  });

  it('A3, A5. /message to an agy worker in a turn waits for its end, said queued, then goes in', async () => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'running');
    const sent = call('POST', '/api/agents/ag/message', { message: 'MSG-ALIAS look at this' }, 'orch');
    await later(3000);
    await sent.done;
    expect(sent.answer()?.data, JSON.stringify(sent.answer())).toMatchObject({ success: true, queued: true });
    expect(typedInto(terminal)).not.toContain('MSG-ALIAS');
    agent.status = 'idle';
    await later(3000);
    expect(typedInto(terminal)).toContain('MSG-ALIAS');
  });

  it('A4. a task delegated to an agy worker in a turn is queued, then typed in once agy rests', async () => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'running');
    const task = call('POST', '/api/agents/ag/run-task', { task: 'TASK-A review', answer: 'started' }, 'orch');
    await later(1500);
    expect(task.answer()?.data, JSON.stringify(task.answer())).toMatchObject({ queued: true, outcome: 'queued' });
    expect(typedInto(terminal)).not.toContain('TASK-A');
    agent.status = 'idle';
    await later(1500);
    expect(typedInto(terminal)).toContain('TASK-A');
  });

  it('A6. auto to a claude worker in a turn still goes into the turn: the rule is agy\'s alone', async () => {
    const { terminal } = withCli('cl', 'claude', 'running');
    const sent = call('POST', '/api/agents/cl/dispatch', { message: 'MSG-CLAUDE look at this' }, 'orch');
    await later(3000);
    await sent.done;
    expect(sent.answer()?.data, JSON.stringify(sent.answer())).toMatchObject({ success: true, mode: 'message' });
    expect(typedInto(terminal)).toContain('MSG-CLAUDE');
  });

  it('A7. auto to an agy worker at rest goes in at once', async () => {
    const { terminal } = withCli('ag', 'antigravity', 'idle');
    const sent = call('POST', '/api/agents/ag/dispatch', { message: 'MSG-REST look at this' }, 'orch');
    await later(3000);
    await sent.done;
    expect(sent.answer()?.data, JSON.stringify(sent.answer())).toMatchObject({ success: true, mode: 'message' });
    expect(typedInto(terminal)).toContain('MSG-REST');
  });
});
