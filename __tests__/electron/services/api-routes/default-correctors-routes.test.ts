import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A name given over the API never makes a corrector (reports/self-learning/PLAN.md §12 Q2, the Audit's binding of
 * 07/12). create_agent (POST /api/agents) and update_agent (POST /api/agents/:id/update) take a name from any caller
 * resolveDriver accepts, in another project with allowCrossProject; being a corrector lets an agent's words become
 * another agent's lasting rule, so it is granted as the orchestrator role is: from the window only.
 *
 * How it fails, written before the code:
 * A1. An orchestrator's create_agent named "QA", in its own project or in another with allowCrossProject, binds it.
 * A2. A worker's create_agent named "Tars - Audit Engineer" binds it.
 * A3. update_agent renaming a worker "Design Reviewer", by its orchestrator or by Tars's own pass (the super chat),
 *     binds it.
 * A4. Tars's own pass creating a "QA" binds it.
 * A5. The agent so named is not offered to the owner either: the correctors view does not suggest it.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn(() => ({ onData: vi.fn(), onExit: vi.fn(), kill: vi.fn(), write: vi.fn() })) }));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isPackaged: false },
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
  ptyProcesses: new Map(),
  writeProgrammaticInput: vi.fn(),
  rememberTerminalOwner: vi.fn(),
  endTerminalTree: vi.fn(async () => {}),
}));
vi.mock('../../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));
vi.mock('../../../../electron/core/agent-restart', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../electron/core/agent-restart')>()),
  restartForSettings: vi.fn(() => ({ action: 'next-launch', why: 'no CLI is running in its terminal' })),
}));

import { registerAgentRoutes } from '../../../../electron/services/api-routes/agent-routes';
import { agents } from '../../../../electron/core/agent-manager';
import { createLessons } from '../../../../electron/services/lessons';
import { lessonsStore, resetLessonsStore } from '../../../../electron/services/lessons-runtime';
import { suggestedCorrectors } from '../../../../electron/services/default-correctors';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';
import type { AgentStatus, AppSettings } from '../../../../electron/types';

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
  if (process.platform === 'win32') Object.defineProperty(process, 'platform', { ...hostPlatform, value: 'linux' });
});
afterAll(() => { Object.defineProperty(process, 'platform', hostPlatform); });

let dir: string;
let alpha: string;
let beta: string;
let ctx: RouteContext;
type Caller = { callerAgentId?: string; internal?: boolean };

function routes(): RouteApp {
  const app: RouteApp = {
    routes: [],
    add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
    get(pattern, handler) { this.add('GET', pattern, handler); },
    post(pattern, handler) { this.add('POST', pattern, handler); },
    put(pattern, handler) { this.add('PUT', pattern, handler); },
    delete(pattern, handler) { this.add('DELETE', pattern, handler); },
  };
  registerAgentRoutes(app, ctx);
  return app;
}

async function post(match: (pattern: string) => boolean, pathname: string, params: Record<string, string>, body: Record<string, unknown>, caller: Caller) {
  const route = routes().routes.find(r => r.method === 'POST' && match(String(r.pattern)));
  expect(route, pathname).toBeDefined();
  const sendJson = vi.fn();
  await route!.handler({
    method: 'POST', pathname, url: new URL(`http://localhost${pathname}`), body, raw: {} as never, res: {} as never,
    params, ...caller,
  } as RouteRequest, sendJson, ctx);
  const [answer, status] = sendJson.mock.calls[0] as [Record<string, unknown>, number | undefined];
  return { answer, status: status ?? 200 };
}
const createAs = (caller: Caller, body: Record<string, unknown>) =>
  post(p => p === '/api/agents', '/api/agents', {}, body, caller);
const updateAs = (caller: Caller, id: string, body: Record<string, unknown>) =>
  post(p => p.includes('\\/update$'), `/api/agents/${id}/update`, { id }, body, caller);

function agent(id: string, fields: Partial<AgentStatus>): AgentStatus {
  const a = {
    id, name: id, status: 'idle', projectPath: alpha, skills: [], output: [], lastActivity: new Date().toISOString(),
    provider: 'claude', permissionMode: 'bypass', role: 'worker', orchestratorMode: false, ...fields,
  } as AgentStatus;
  agents.set(id, a);
  return a;
}
const createdId = (answer: Record<string, unknown>) => (answer.agent as { id: string }).id;
/** No corrector anywhere, and none suggested but the names the case expects to be offered. */
const correctors = () => [lessonsStore().correctorsOf(alpha), lessonsStore().correctorsOf(beta)];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-default-correctors-routes-'));
  alpha = path.join(dir, 'alpha');
  beta = path.join(dir, 'beta');
  fs.mkdirSync(alpha);
  fs.mkdirSync(beta);
  resetLessonsStore(createLessons({
    file: path.join(dir, 'lessons.json'), correctorsFile: path.join(dir, 'lesson-correctors.json'),
    tripwireKey: () => undefined, names: () => ({ privateNames: [], fleetNames: [] }), writeDelayMs: 0,
  }));
  agents.clear();
  ctx = {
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
  } as RouteContext;
  agent('lead', { name: 'Lead', role: 'orchestrator', orchestratorMode: true });
  agent('w', { name: 'Tars-Frontend' });
  agent('blead', { name: 'Beta lead', role: 'orchestrator', orchestratorMode: true, projectPath: beta });
});
afterEach(() => {
  resetLessonsStore(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('names given over the API', () => {
  it('A1: an orchestrator creating a "QA", here or in another project, makes no corrector', async () => {
    const here = await createAs({ callerAgentId: 'lead' }, { name: 'QA', projectPath: alpha });
    const there = await createAs({ callerAgentId: 'lead' }, { name: 'QA', projectPath: beta, allowCrossProject: true });
    expect([here.status, there.status], JSON.stringify([here.answer, there.answer])).toEqual([200, 200]);
    expect(correctors()).toEqual([[], []]);
    // A5, and the owner is offered them: one click each, his.
    expect(suggestedCorrectors(alpha, agents.values())).toEqual([createdId(here.answer)]);
    expect(suggestedCorrectors(beta, agents.values())).toEqual([createdId(there.answer)]);
  });

  it('A2: a worker creating a "Tars - Audit Engineer" makes no corrector', async () => {
    const made = await createAs({ callerAgentId: 'w' }, { name: 'Tars - Audit Engineer', projectPath: alpha });
    expect(made.status, JSON.stringify(made.answer)).toBe(200);
    expect(correctors()).toEqual([[], []]);
  });

  it('A3: update_agent renaming a worker "Design Reviewer", by its orchestrator or by Tars\'s pass, makes no corrector', async () => {
    const byLead = await updateAs({ callerAgentId: 'lead' }, 'w', { name: 'Tars - Design Reviewer' });
    expect(byLead.status, JSON.stringify(byLead.answer)).toBe(200);
    expect(agents.get('w')!.name).toBe('Tars - Design Reviewer');
    agent('w2', { name: 'Tars-Backend' });
    const byTars = await updateAs({ internal: true }, 'w2', { name: 'QA' });
    expect(byTars.status, JSON.stringify(byTars.answer)).toBe(200);
    expect(correctors()).toEqual([[], []]);
    expect(suggestedCorrectors(alpha, agents.values())).toEqual(['w', 'w2']);
  });

  it("A4: Tars's own pass creating a \"QA\" makes no corrector", async () => {
    const made = await createAs({ internal: true }, { name: 'QA', projectPath: beta });
    expect(made.status, JSON.stringify(made.answer)).toBe(200);
    expect(correctors()).toEqual([[], []]);
  });
});
