import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'os';
import * as path from 'path';

/**
 * What an agent reads when the memory routes or the heavy-run slot's ask fail (electron/services/api-routes/
 * memory-routes.ts, heavy-slot-routes.ts). mcp-memory answers with the route's `error`; tars-slot and heavy_slot_take
 * print the slot's; an orchestrator can pass either on to Telegram.
 *
 * How this can fail, written before the code:
 * 1. the memory search, the sources' status or an observation written answers the error's own text: a path under the
 *    home and an errno, a source's host and port;
 * 2. the cause dropped (the system did not allow it, the server could not be reached), or its code missing;
 * 3. the error not in the log;
 * 4. the answer's shape or status changed: a failed search still answers 200 with no hits and the project's error in
 *    its list, the status 500 with no sources, an observation 500 with success false;
 * 5. a failure of the slot's ask (the process table unreadable: a command line and its exit status) reaches the agent,
 *    or answers another status than 403;
 * 6. the slot's refusals lose their words: no terminal to hold the lease under, a process of Tars's own, a process not
 *    under the agent's terminal, the slot not running;
 * 7. the slot throws those refusals as a machine's errors, so nothing downstream can tell them from one.
 *
 * memory-hub, the slot and the ledger's write are stood in for: each throws what a test plants, at the call a route
 * makes. The slot's refusals are read from the real HeavySlot and the real runtime.
 */

const h = vi.hoisted(() => ({
  fail: { at: '', err: null as unknown },
  fleet: new Map<string, Record<string, unknown>>(),
  terminals: new Map<string, { pid: number }>(),
}));
/** Throws what the test planted, when the route reaches this call. */
const failAt = (name: string) => {
  if (h.fail.at === name) throw h.fail.err;
};

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const appendFileSync = ((...args: Parameters<typeof actual.appendFileSync>) => {
    failAt('appendFileSync');
    return actual.appendFileSync(...args);
  }) as typeof actual.appendFileSync;
  return { ...actual, appendFileSync, default: { ...actual, appendFileSync } };
});
vi.mock('../../../../electron/services/memory-hub', () => ({
  assembleDigest: vi.fn(),
  writeMemory: vi.fn(),
  searchMemory: async () => { failAt('searchMemory'); return { hits: [], errors: [] }; },
  memoryStatus: async () => { failAt('memoryStatus'); return []; },
}));
vi.mock('../../../../electron/services/hermes-config', () => ({ usableHermesConnection: () => undefined }));
vi.mock('../../../../electron/services/overseer-store', () => ({ isOverseerHermesSession: () => false }));
vi.mock('../../../../electron/core/agent-manager', () => ({ agents: h.fleet }));
vi.mock('../../../../electron/core/pty-manager', () => ({ ptyProcesses: h.terminals }));
vi.mock('../../../../electron/core/agent-role', () => ({ hasOrchestratorPowers: () => false }));
vi.mock('../../../../electron/services/heavy-slot-runtime', () => ({
  askSlot: async () => { failAt('askSlot'); return { id: 't1', granted: true }; },
  giveSlotBack: vi.fn(), slotStatus: vi.fn(), slotTicketOf: vi.fn(),
}));

import { registerMemoryRoutes } from '../../../../electron/services/api-routes/memory-routes';
import { registerHeavySlotRoutes } from '../../../../electron/services/api-routes/heavy-slot-routes';
import { HeavySlot, type SlotWorld } from '../../../../electron/services/heavy-slot';
import { Refusal } from '../../../../electron/utils/answer-error';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';

const app: RouteApp = {
  routes: [],
  add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
  get(pattern, handler) { this.add('GET', pattern, handler); },
  post(pattern, handler) { this.add('POST', pattern, handler); },
  put(pattern, handler) { this.add('PUT', pattern, handler); },
  delete(pattern, handler) { this.add('DELETE', pattern, handler); },
};
registerMemoryRoutes(app, { getAppSettings: () => ({}) } as unknown as RouteContext);
registerHeavySlotRoutes(app);

/** A route's answer, as the API server would send it: its body and its status. */
async function call(method: string, pathname: string, query = '', body: Record<string, unknown> = {}, callerAgentId?: string) {
  const route = app.routes.find(r => r.method === method && r.pattern === pathname);
  if (!route) throw new Error(`no route for ${method} ${pathname}`);
  let answer: { body: Record<string, unknown>; status: number } | undefined;
  await route.handler({
    method, pathname, url: new URL(`http://localhost${pathname}${query}`), body, raw: {} as never, res: {} as never, params: {},
    callerAgentId,
  } as unknown as RouteRequest, (json, status) => { answer = { body: json as Record<string, unknown>, status: status ?? 200 }; }, {} as RouteContext);
  if (!answer) throw new Error(`${method} ${pathname} answered nothing`);
  return answer;
}

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.fail = { at: '', err: null };
  h.fleet.clear();
  h.terminals.clear();
  h.fleet.set('a', { id: 'a', name: 'Harbor Worker', projectPath: '/w/harbor', ptyId: 'pty-a' });
  h.terminals.set('pty-a', { pid: 4100 });
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  errored.mockRestore();
  warned.mockRestore();
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(os.homedir());
  for (const p of planted) expect(text).not.toContain(p);
}

const LEDGER = path.join(os.homedir(), '.tars', 'observations', '-w-harbor.jsonl');
/** What a memory route can meet: [what, the error, the clause Tars adds, its code, words the agent must not read]. */
const CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${LEDGER}'`), { code: 'EACCES', errno: -13, syscall: 'open', path: LEDGER }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'observations']],
  ['a source\'s address and port',
    () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8642'), { code: 'ECONNREFUSED', address: '127.0.0.1', port: 8642 }),
    ': the server could not be reached', 'offline', ['ECONNREFUSED', '127.0.0.1', '8642']],
  ['an error Tars has no words for',
    () => new Error('Honcho said: workspace sk-live-0123 is unknown'),
    '', undefined, ['Honcho said', 'sk-live-0123', 'workspace']],
];

/** Each route: [route, method, path, query, body, the call it fails at, Tars's sentence, the rest of its answer, its status]. */
const ROUTES: Array<[string, string, string, string, Record<string, unknown>, string, string, (said: Record<string, unknown>) => Record<string, unknown>, number]> = [
  ['the search', 'GET', '/api/memory/search', '?q=notes', {}, 'searchMemory', 'Tars could not search the memory.',
    said => ({ hits: [], errors: [{ source: 'project', ...said }] }), 200],
  ['the sources\' status', 'GET', '/api/memory/status', '', {}, 'memoryStatus', 'Tars could not read the memory sources.',
    said => ({ sources: [], ...said }), 500],
  ['an observation', 'POST', '/api/memory/remember', '', { project_path: '/w/harbor', content: 'Rebased onto main' }, 'appendFileSync',
    'Tars could not write the observation.', said => ({ success: false, ...said }), 500],
];

const CASES = ROUTES.flatMap(route => CARRIERS.map(carrier => [route[0], carrier[0], route, carrier] as const));

describe('what an agent reads when a memory route fails', () => {
  it.each(CASES)('%s, on %s: the sentence, the clause and code, the shape and status, the log (1 to 4)',
    async (_route, _what, [, method, pathname, query, body, at, sentence, shape, status], [, planted, clause, code, words]) => {
      const err = planted();
      h.fail = { at, err };
      const answer = await call(method, pathname, query, body);
      const said = { error: `${sentence.replace(/\.$/, '')}${clause}.`, ...(code ? { code } : {}) };
      expect(answer).toEqual({ body: shape(said), status });
      holdsNone(JSON.stringify(answer.body), ...words);
      expect(logged()).toContain((err as Error).message);
    });
});

/** What the slot's ask can meet that is no refusal. */
const SLOT_CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['the process table unreadable, a command line and its exit status',
    () => Object.assign(new Error(`Command failed: /bin/ps -axo pid=,ppid=\nps: ${os.homedir()}/.tars/tmp: Operation not permitted`), { code: 1, cmd: '/bin/ps -axo pid=,ppid=' }),
    '', undefined, ['Command failed', '/bin/ps', 'Operation not permitted']],
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${os.homedir()}/.tars/heavy-slot.json'`), { code: 'EACCES', errno: -13, syscall: 'open' }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'heavy-slot.json']],
];

/** The slot's refusals, as the slot words them. */
const NO_TERMINAL = 'you have no terminal to hold the lease under: a heavy run is asked for from an agent\'s terminal';
const TARS_OWN = 'process 900 is Tars\'s own, or one of its parents: a lease is held by one of your own processes';
const NOT_UNDER = 'process 4242 is not under your terminal: a lease is held by one of your own processes';
const NOT_RUNNING = 'the heavy-run slot is not running';

/** A machine with room, a process table where 4100 is the agent's terminal and 900 is Tars. */
function world(): SlotWorld {
  return {
    slots: () => 1,
    floors: () => ({ diskGb: 15, memFreePct: 20 }),
    machine: async () => ({ diskFreeGb: 200, memFreePct: 60, swapGrowthMbPerMin: 0 }),
    processes: async () => [{ pid: 4101, ppid: 4100 }, { pid: 4100, ppid: 900 }, { pid: 900, ppid: 899 }, { pid: 899, ppid: 1 }, { pid: 4242, ppid: 1 }],
    alive: () => true,
    now: () => 1_000_000,
    changed: () => {},
    alert: () => {},
    tars: () => [900, 899],
  };
}
const asking = (pid: number, terminalPid?: number) => ({
  agentId: 'a', agentName: 'Harbor Worker', projectPath: '/w/harbor', pid, priority: 'normal' as const, label: 'a build',
  orchestrator: false, terminalPid,
});

describe('what an agent reads when its ask for the heavy-run slot fails', () => {
  it.each(SLOT_CARRIERS)('5. on %s: its sentence, 403, the error in the log', async (_what, planted, clause, code, words) => {
    const err = planted();
    h.fail = { at: 'askSlot', err };
    const answer = await call('POST', '/api/heavy-slot/ask', '', { untilTurnEnds: true }, 'a');
    expect(answer).toEqual({ body: { error: `Tars could not ask for the heavy-run slot${clause}.`, ...(code ? { code } : {}) }, status: 403 });
    holdsNone(answer.body.error, ...words);
    expect(logged()).toContain((err as Error).message);
  });

  it.each([NO_TERMINAL, TARS_OWN, NOT_UNDER, NOT_RUNNING])('6. a refusal of the slot keeps its words, 403: %s', async (words) => {
    h.fail = { at: 'askSlot', err: new Refusal(words) };
    expect(await call('POST', '/api/heavy-slot/ask', '', { untilTurnEnds: true }, 'a')).toEqual({ body: { error: words }, status: 403 });
  });

  it('7. the slot and its runtime refuse with a Refusal, in the same words', async () => {
    const slot = new HeavySlot(world());
    const refusals = await Promise.all([
      slot.ask(asking(4101)).catch((e: unknown) => e),
      slot.ask(asking(900, 4100)).catch((e: unknown) => e),
      slot.ask(asking(4242, 4100)).catch((e: unknown) => e),
    ]);
    const runtime = await vi.importActual<typeof import('../../../../electron/services/heavy-slot-runtime')>('../../../../electron/services/heavy-slot-runtime');
    refusals.push(await runtime.askSlot(asking(4101, 4100)).catch((e: unknown) => e));
    for (const refusal of refusals) expect(refusal).toBeInstanceOf(Refusal);
    expect(refusals.map(r => (r as Error).message)).toEqual([NO_TERMINAL, TARS_OWN, NOT_UNDER, NOT_RUNNING]);
  });
});
