import { describe, it, expect, vi, beforeEach, afterEach, afterAll, beforeAll } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * What the caller reads when the API cannot start an agent's session, or create one, for a cause that is not a
 * refusal of the request (electron/services/api-routes/agent-routes.ts): the local provider (Tasmania) that cannot be
 * asked, a command its provider cannot build, a role that cannot be read. The caller is an agent through mcp-orchestrator
 * (start_agent, send_message, create_agent), or an orchestrator that passes it on.
 *
 * How this can fail, written before the code:
 * 1. Tasmania cannot be asked, and the answer quotes the error: the local server's address and port, an errno;
 * 2. the provider cannot build the command, and the answer quotes the error: a path of Tars's own, an errno;
 * 3. a model name the provider refuses on purpose (a Refusal, the name the agent was given) loses its words;
 * 4. a role refused on purpose ("Invalid role: <what was asked>") loses its words, and a failure to read the role
 *    answers its own text;
 * 5. the status changed: 409 for Tasmania, 400 for the command and the role;
 * 6. the cause dropped or its code missing, or the error not in the log.
 *
 * The spawn is real down to node-pty, which records; Tasmania's client, the provider's command and the role's
 * reading throw what a test plants.
 */

const h = vi.hoisted(() => ({ fail: { at: '', err: null as unknown } }));
/** Throws what the test planted, when the route reaches this call. */
const failAt = (name: string) => {
  if (h.fail.at === name) throw h.fail.err;
};

const mockPtyProcess = { onData: vi.fn(), onExit: vi.fn(), kill: vi.fn(), write: vi.fn() };
vi.mock('node-pty', () => ({ spawn: vi.fn(() => mockPtyProcess) }));
vi.mock('electron', () => ({
  app: { getPath: () => '/Users/test', getAppPath: () => process.cwd() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
}));
vi.mock('../../../../electron/core/agent-manager', () => ({
  agents: new Map(),
  saveAgents: vi.fn(),
  initAgentPty: vi.fn(),
  killStalePty: vi.fn(),
  ensureProjectTrusted: vi.fn(),
  appendAgentOutput: vi.fn(),
  armTaskStartWatch: vi.fn(),
}));
vi.mock('../../../../electron/core/pty-manager', () => ({
  launchPrompt: (_sender: unknown, data: string) => data,
  ptyProcesses: new Map(),
  writeProgrammaticInput: vi.fn(),
  rememberTerminalOwner: vi.fn(),
}));
vi.mock('../../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));
vi.mock('../../../../electron/services/tasmania-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../electron/services/tasmania-client')>()),
  getTasmaniaStatus: async () => { failAt('getTasmaniaStatus'); return { status: 'stopped' }; },
}));
vi.mock('../../../../electron/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../electron/providers')>();
  return {
    ...actual,
    // The agent's provider, whose command fails as the test planted.
    getProvider: (id: string) => {
      const provider = actual.getProvider(id as never);
      if (h.fail.at !== 'buildInteractiveCommand') return provider;
      return Object.assign(Object.create(provider), { buildInteractiveCommand: () => { throw h.fail.err; } });
    },
  };
});
vi.mock('../../../../electron/core/agent-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../electron/core/agent-role')>();
  return { ...actual, requestedRole: (...args: Parameters<typeof actual.requestedRole>) => { failAt('requestedRole'); return actual.requestedRole(...args); } };
});

import { registerAgentRoutes } from '../../../../electron/services/api-routes/agent-routes';
import { agents } from '../../../../electron/core/agent-manager';
import { ptyProcesses } from '../../../../electron/core/pty-manager';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';
import type { AgentStatus, AppSettings } from '../../../../electron/types';

// The launch is darwin and linux's on any host (spawn-launch-settings.test.ts says why).
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
  if (process.platform === 'win32') Object.defineProperty(process, 'platform', { ...hostPlatform, value: 'linux' });
});
afterAll(() => { Object.defineProperty(process, 'platform', hostPlatform); });

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-agent-answers-'));
afterAll(() => fs.rmSync(project, { recursive: true, force: true }));

const app: RouteApp = {
  routes: [],
  add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
  get(pattern, handler) { this.add('GET', pattern, handler); },
  post(pattern, handler) { this.add('POST', pattern, handler); },
  put(pattern, handler) { this.add('PUT', pattern, handler); },
  delete(pattern, handler) { this.add('DELETE', pattern, handler); },
};
registerAgentRoutes(app, {
  mainWindow: null,
  appSettings: {} as AppSettings,
  getAppSettings: () => ({} as AppSettings),
  getTelegramBot: () => null,
  getSlackApp: () => null,
  slackResponseChannel: null,
  slackResponseThreadTs: null,
  handleStatusChangeNotificationCallback: vi.fn(),
  sendNotificationCallback: vi.fn(),
  initAgentPtyCallback: vi.fn(async () => 'unused'),
  agentStatusEmitter: new EventEmitter(),
} as RouteContext);

async function call(match: (pattern: string) => boolean, pathname: string, params: Record<string, string>, body: Record<string, unknown>, callerAgentId: string) {
  const route = app.routes.find(r => r.method === 'POST' && match(String(r.pattern)))!;
  let answer: { body: Record<string, unknown>; status: number } | undefined;
  await route.handler({
    method: 'POST', pathname, url: new URL(`http://localhost${pathname}`), body, raw: {} as never, res: {} as never,
    params, callerAgentId,
  } as unknown as RouteRequest, (json, status) => { answer = { body: json as Record<string, unknown>, status: status ?? 200 }; }, {} as RouteContext);
  return answer!;
}

/** An agent with no session, dispatched to by itself: the API starts its session. */
function dispatch(fields: Partial<AgentStatus> = {}) {
  agents.set('w', {
    id: 'w', name: 'Worker', status: 'idle', projectPath: project, skills: [], output: [],
    lastActivity: new Date().toISOString(), provider: 'claude', permissionMode: 'bypass', role: 'worker', ...fields,
  } as AgentStatus);
  return call(p => p.includes('dispatch'), '/api/agents/w/dispatch', { id: 'w' }, { message: 'Rebase onto main' }, 'w');
}

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.fail = { at: '', err: null };
  agents.clear();
  ptyProcesses.clear();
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

type Carrier = [string, () => unknown, string, string | undefined, string[]];
/** What asking Tasmania can meet. */
const TASMANIA: Carrier[] = [
  ['the local server\'s address and port',
    () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11435'), { code: 'ECONNREFUSED' }) }),
    ': the server could not be reached', 'offline', ['fetch failed', 'ECONNREFUSED', '127.0.0.1', '11435']],
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${os.homedir()}/.tasmania/status.json'`), { code: 'EACCES', errno: -13, syscall: 'open' }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'status.json']],
  ['an error Tars has no words for',
    () => new Error(`model ${os.homedir()}/models/private-llama.gguf is not loaded`),
    '', undefined, ['private-llama', 'not loaded']],
];
/** What building the command can meet. */
const COMMAND: Carrier[] = [
  ['an errno and a path of Tars\'s own',
    () => Object.assign(new Error(`EACCES: permission denied, open '${os.homedir()}/.tars/mcp-config.json'`), { code: 'EACCES', errno: -13, syscall: 'open' }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'mcp-config.json']],
  ['an error Tars has no words for, naming a path of Tars\'s own',
    () => new Error(`The hooks path ${os.homedir()}/.tars/hooks/on-stop.sh cannot be quoted for both Git Bash and PowerShell.`),
    '', undefined, ['hooks path', 'on-stop.sh', 'PowerShell']],
];

describe('what the caller reads when the API cannot start or create an agent', () => {
  it.each(TASMANIA)('Tasmania that cannot be asked, on %s: the sentence, the clause and code, 409, the log (1, 5, 6)',
    async (_what, planted, clause, code, words) => {
      const err = planted();
      h.fail = { at: 'getTasmaniaStatus', err };
      const answer = await dispatch({ provider: 'local' as never });
      expect(answer).toEqual({ body: { error: `Local provider (Tasmania) unavailable${clause}.`, ...(code ? { code } : {}) }, status: 409 });
      holdsNone(answer.body.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it.each(COMMAND)('a command that cannot be built, on %s: the sentence, the clause and code, 400, the log (2, 5, 6)',
    async (_what, planted, clause, code, words) => {
      const err = planted();
      h.fail = { at: 'buildInteractiveCommand', err };
      const answer = await dispatch();
      expect(answer).toEqual({ body: { error: `Invalid agent configuration${clause}.`, ...(code ? { code } : {}) }, status: 400 });
      holdsNone(answer.body.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it('3. a model name refused on purpose keeps its words, 400', async () => {
    expect(await dispatch({ model: 'opus; touch pwned' })).toEqual({ body: { error: 'Invalid model name: opus; touch pwned' }, status: 400 });
  });

  it('4. a role refused on purpose keeps its words, and one that cannot be read answers the sentence, 400', async () => {
    agents.set('caller', {
      id: 'caller', name: 'Caller', status: 'idle', projectPath: project, skills: [], output: [],
      lastActivity: new Date().toISOString(), provider: 'claude', permissionMode: 'bypass', role: 'worker',
    } as AgentStatus);
    const create = (body: Record<string, unknown>) => call(p => p === '/api/agents', '/api/agents', {}, { projectPath: project, ...body }, 'caller');

    expect(await create({ name: 'X', role: 'boss' })).toEqual({ body: { error: 'Invalid role: boss' }, status: 400 });

    const err = new TypeError(`Cannot read properties of undefined (reading 'role') at ${os.homedir()}/.tars/agents.json`);
    h.fail = { at: 'requestedRole', err };
    const answer = await create({ name: 'X', role: 'worker' });
    expect(answer).toEqual({ body: { error: 'Tars could not read the role.' }, status: 400 });
    holdsNone(answer.body.error, 'Cannot read properties', 'agents.json');
    expect(logged()).toContain(err.message);
    expect(agents.size).toBe(1);
  });
});
