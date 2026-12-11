import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';

/**
 * A task delegated to an agent whose CLI exits as it starts fails at once, with a sentence, for every CLI whose turns
 * Tars hears (BAC-701, the Audit's reading of #871 at 99c071cc44). Seen on the owner's real agy 1.5.28: given a model
 * its account does not run, agy prints "invalid model selection" and exits 1 at its start. The delegation then waited
 * for a turn that would never begin: TURN_START_MAX_MS, 15 minutes, before "its turn did not begin", and its asker
 * learnt nothing meanwhile.
 *
 * The routes, the queue, the dispatch, the launch, the task ledger and the terminals' mirror are the real ones; the
 * terminals are fake ptys whose foreground process the test sets (a CLI, or the shell it fell back to) and whose
 * output it writes.
 *
 * How it fails, written before the code (2026-12-11):
 * X1. A task whose session starts with it, the CLI exiting at once (its terminal, which runs it, with it), is followed until
 *     TURN_START_MAX_MS: /run-task answers nothing for 15 minutes. It must fail within the launch's boot time
 *     (CLI_BOOT_MS, 15 s), never started.
 * X2. The failure says nothing of why: it must say the CLI exited as it started, and quote the last line it wrote
 *     (agy's "invalid model selection ...").
 * X3. GET /api/tasks/:id says the task is still starting, or nothing of the cause.
 * X4. The same for every CLI whose turns Tars hears: claude, codex, gemini, agy.
 * X5. A CLI still starting (it runs, slow to begin its turn) is failed early: only one that does not run, once its
 *     launch is over, has exited.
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

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'run-task-cli-exits-'));
let routes: RouteApp & { routes: Array<{ method: string; pattern: string | RegExp; handler: (req: RouteRequest, send: (data: unknown, status?: number) => void, ctx: RouteContext) => unknown }> };
let ctx: RouteContext;
const used = new Set<string>();

type Answer = { data: Record<string, unknown>; status: number };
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

/** An agent whose terminal is open, its CLI gone (the shell in front): a delegation starts its session there. */
function cliGone(id: string, provider: string) {
  const terminal = spawnAgentPty({ binaryName: provider === 'antigravity' ? 'agy' : provider, shell: '/bin/bash', args: ['-l'], runsCommand: false, cwd: project, cols: 120, rows: 30, env: { CLAUDE_AGENT_ID: id } }) as unknown as FakePty;
  terminal.process = 'bash';
  ptyProcesses.set(`pty-${id}`, terminal as never);
  const agent = member(id, { provider: provider as AgentStatus['provider'], ptyId: `pty-${id}`, ptyCwd: project });
  return { agent, terminal };
}
/** What the terminal shows, written as the CLI would: every listener node-pty would call, the mirror's included. */
function prints(terminal: FakePty, text: string) {
  for (const [listener] of terminal.onData.mock.calls) (listener as (d: string) => void)(text);
}
/** The terminal's exit, as node-pty reports it to every listener. */
function exits(terminal: FakePty, exitCode: number) {
  for (const [listener] of terminal.onExit.mock.calls) (listener as (e: { exitCode: number }) => void)({ exitCode });
}
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Real time, which fake timers do not move: what a launch's own I/O (codex reads its flags from a process) needs. */
const realSetTimeout = globalThis.setTimeout;
const realPause = (ms: number) => new Promise((resolve) => realSetTimeout(resolve, ms));
/** The terminal the delegation's session opened, once it is there (a launch waits for its shell first). */
async function sessionTerminal(): Promise<FakePty> {
  for (let i = 0; i < 60 && spawned.length < 2; i++) { await realPause(25); await later(500); }
  expect(spawned.length, 'no terminal opened for the session').toBeGreaterThan(1);
  return spawned[spawned.length - 1];
}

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

describe.each(['antigravity', 'claude', 'codex', 'gemini'])('a task delegated to a %s agent whose CLI exits as it starts', (provider) => {
  it('X1, X2, X3, X4. fails within the launch\'s boot time, saying the CLI exited and what it wrote', { timeout: 60_000 }, async () => {
    const id = `x-${provider}`;
    cliGone(id, provider);
    const task = call('POST', `/api/agents/${id}/run-task`, { task: 'TASK-X review it' }, 'orch');
    // The session starts in a terminal of its own, which runs the CLI as its command: the CLI prints its refusal
    // and exits, and its terminal with it.
    const launched = await sessionTerminal();
    prints(launched, 'Error: invalid model selection (--model "gemini-4-neon-high"): model is not recognized\r\n');
    exits(launched, 1);
    for (let i = 0; i < 40 && !task.answer(); i++) { await realPause(10); await later(500); }
    const answer = task.answer();
    expect(answer, 'no answer 20 s after the exit: the task is still waiting for a turn').toBeDefined();
    expect(answer!.data).toMatchObject({ ok: false, started: false, outcome: 'error' });
    expect(String(answer!.data.error)).toMatch(/exited as it started/);
    expect(String(answer!.data.error)).toContain('invalid model selection');
    const taskId = String(answer!.data.taskId);
    const seen = call('GET', `/api/tasks/${taskId}`, {}, 'orch');
    await seen.done;
    expect(seen.answer()?.data.task, JSON.stringify(seen.answer())).toMatchObject({ id: taskId, outcome: 'error' });
    expect(String((seen.answer()?.data.task as { error?: string }).error)).toMatch(/exited as it started/);
  });
});

describe('a CLI that runs and is slow to begin its turn (X5)', () => {
  it('is not failed: its delegation goes on waiting for the turn', { timeout: 60_000 }, async () => {
    cliGone('slow', 'antigravity');
    const task = call('POST', '/api/agents/slow/run-task', { task: 'TASK-Y review it' }, 'orch');
    // agy runs in the session's own terminal, and its turn has not begun.
    await sessionTerminal();
    for (let i = 0; i < 60; i++) { await realPause(5); await later(500); }
    expect(task.answer(), JSON.stringify(task.answer())).toBeUndefined();
  });
});
