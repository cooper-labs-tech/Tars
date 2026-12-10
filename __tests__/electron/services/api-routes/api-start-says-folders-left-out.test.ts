import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * The API's start says the folders it leaves out (#666, QA's FIX FIRST of 01/12, mutant MW11).
 *
 * How it fails, written before its case:
 *  1. The start an orchestrator's start_agent sends (POST /api/agents/:id/start, spawnAgentSession) leaves a saved
 *     credential folder off the line, as every launch does, and says nothing of it: the "[Tars] Left out of this
 *     start" line is not in the agent's kept output, which get_agent_output hands the orchestrator. That terminal
 *     comes from spawnAgentPty directly, never through launchIntoTerminal, so the call in spawnAgentSession is its
 *     only notice (MW11 removes it).
 *     Measured at c1384cdd7, the head this was written on: red there too. The call ran, then the same start cleared
 *     the kept output (`agent.output = []`, a few lines later) and the line was gone from it, kept only in the
 *     terminal's mirror.
 *  2. The folder is handed after all: it is on the line.
 *  3. A start with nothing left out says something anyway.
 *
 * The route runs for real down to spawnAgentPty, whose node-pty records the line; the agent's kept output is its own
 * array (core/folders-left-out.ts keepOutput, before agent-manager sets its own).
 */

vi.mock('node-pty', () => ({
  spawn: vi.fn(() => ({ pid: 5252, onData: vi.fn(), onExit: vi.fn(), kill: vi.fn(), write: vi.fn() })),
}));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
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
  noteTurnCut: vi.fn(),
  ptyProcesses: new Map(),
  writeProgrammaticInput: vi.fn(),
  rememberTerminalOwner: vi.fn(),
}));
vi.mock('../../../../electron/utils/path-builder', () => ({
  buildFullPath: vi.fn(() => '/usr/bin'),
}));

import * as pty from 'node-pty';
import { registerAgentRoutes } from '../../../../electron/services/api-routes/agent-routes';
import { agents } from '../../../../electron/core/agent-manager';
import { ptyProcesses } from '../../../../electron/core/pty-manager';
import { DATA_DIR } from '../../../../electron/constants';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';
import type { AgentStatus, AppSettings } from '../../../../electron/types';

// The launch read here is darwin and linux's (`bash -l -c '<line>'`); on a Windows host the file runs as linux.
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
  if (process.platform === 'win32') Object.defineProperty(process, 'platform', { ...hostPlatform, value: 'linux' });
});
afterAll(() => { Object.defineProperty(process, 'platform', hostPlatform); });

function routes(): RouteApp {
  return {
    routes: [],
    add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
    get(pattern, handler) { this.add('GET', pattern, handler); },
    post(pattern, handler) { this.add('POST', pattern, handler); },
    put(pattern, handler) { this.add('PUT', pattern, handler); },
    delete(pattern, handler) { this.add('DELETE', pattern, handler); },
  };
}

const ctx: RouteContext = {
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
};

let project: string;

beforeEach(() => {
  agents.clear();
  ptyProcesses.clear();
  vi.mocked(pty.spawn).mockClear();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  project = fs.mkdtempSync(path.join(os.homedir(), 'project-'));
});

/** POST /api/agents/:id/start from the project's orchestrator, as start_agent sends it: the line, and what was kept. */
async function startFromOrchestrator(fields: Partial<AgentStatus>): Promise<{ line: string; kept: string }> {
  const base = { status: 'idle', projectPath: project, skills: [], output: [], lastActivity: new Date().toISOString(), provider: 'claude', permissionMode: 'bypass' };
  agents.set('lead', { id: 'lead', name: 'Lead', role: 'orchestrator', ...base } as unknown as AgentStatus);
  agents.set('worker', { id: 'worker', name: 'Worker', ...base, output: [], ...fields } as unknown as AgentStatus);
  const app = routes();
  registerAgentRoutes(app, ctx);
  const route = app.routes.find(r => r.method === 'POST' && String(r.pattern).includes('\\/start$'))!;
  const req = {
    method: 'POST', pathname: '/api/agents/worker/start', url: new URL('http://localhost/'),
    body: { prompt: 'Rebase onto main' }, raw: {} as never, res: {} as never,
    params: { id: 'worker' }, callerAgentId: 'lead',
  } as unknown as RouteRequest;
  const answers: Array<{ body: unknown; status?: number }> = [];
  await route.handler(req, (body, status) => { answers.push({ body, status }); });
  expect(answers[0]?.status ?? 200, JSON.stringify(answers[0]?.body)).toBe(200);
  const call = vi.mocked(pty.spawn).mock.calls.at(-1)!;
  return { line: (call[1] as string[])[2], kept: (agents.get('worker')!.output ?? []).join('') };
}

describe('the API\'s start says the folders it leaves out', () => {
  it('1 and 2. a credential folder saved as the secondary folder: off the line, and said in the kept output', async () => {
    const ssh = path.join(os.homedir(), '.ssh');
    fs.mkdirSync(ssh, { recursive: true });
    const { line, kept } = await startFromOrchestrator({ secondaryProjectPath: ssh });
    expect(line, 'the folder is not handed').not.toContain(ssh);
    expect(kept).toMatch(/\[Tars\] Left out of this start: /);
    expect(kept).toContain(ssh);
    expect(kept).toMatch(/Change the agent's secondary folder in its settings\./);
  });

  it('3. nothing left out, nothing said', async () => {
    const { kept } = await startFromOrchestrator({});
    expect(kept).not.toMatch(/\[Tars\] Left out/);
  });
});
