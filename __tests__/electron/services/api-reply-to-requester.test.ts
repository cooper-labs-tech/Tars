import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import * as http from 'node:http';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * send_message to "requester" reaches the agent that sent the task, across projects too (2.0.7).
 *
 * Kotsna's orchestrator reported it on 2026-12-08: the orchestrator of another project
 * (Tars-Orchestrator) handed Kotsna-Orchestrator a task, with allowCrossProject; its
 * answer, sent to "requester", went into its own terminal. The task had recorded its
 * sender (`requestedBy`, core/task-requests.ts), and core/reply-target.ts then followed
 * that link only inside the caller's project: an asker of another project was dropped,
 * and the word fell back to the caller's own project's orchestrator, itself.
 *
 * The real API server, its real routes and the real token registry: each agent calls
 * with the token Tars mints for its process, and each terminal records what is typed in.
 *
 * How it fails, written before the fix (2026-12-09):
 * 1. A task handed across projects, answered to "requester" over /dispatch, reaches
 *    the answering orchestrator itself (Kotsna's report), not the agent that sent it.
 * 2. The same over /message.
 * 3. The answer to the agent that sent the task is refused by the cross-project guard
 *    (403) because the answer passes no allowCrossProject: the sender opened the
 *    exchange, and Tars, not the model, chose where the answer goes.
 * 4. An orchestrator whose current task came from the user or from Tars (no agent
 *    asked) writes to "requester" and the message is typed into its own terminal: it
 *    must be refused, saying there is no agent to send it to, and nothing typed.
 * 5. Over-correction: a worker with no requester no longer reaches its project's
 *    orchestrator; or a worker handed a task across projects reaches the sender when
 *    it writes to "orchestrator", which names its own project's.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-requester-'));
let port = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: picked } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(picked));
    });
  });
}

vi.mock('../../../electron/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/constants')>();
  return {
    ...actual,
    get API_PORT() { return port; },
    DATA_DIR: tmp,
    dataPath: (...segments: string[]) => path.join(tmp, ...segments),
    AGENTS_FILE: path.join(tmp, 'agents.json'),
    APP_SETTINGS_FILE: path.join(tmp, 'app-settings.json'),
    KANBAN_FILE: path.join(tmp, 'kanban-tasks.json'),
    TELEGRAM_DOWNLOADS_DIR: path.join(tmp, 'telegram-downloads'),
    VAULT_DIR: path.join(tmp, 'vault'),
    VAULT_DB_FILE: path.join(tmp, 'vault.db'),
    API_TOKEN_FILE: path.join(tmp, 'api-token'),
    BUS_FILE: path.join(tmp, 'bus.json'),
  };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

import * as pty from 'node-pty';
import type { AgentStatus } from '../../../electron/types';

// The launch these touch is darwin and linux's; on a Windows host they read it as linux.
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
  if (process.platform === 'win32') Object.defineProperty(process, 'platform', { ...hostPlatform, value: 'linux' });
});
afterAll(() => { Object.defineProperty(process, 'platform', hostPlatform); });

let api: typeof import('../../../electron/services/api-server');
let agents: typeof import('../../../electron/core/agent-manager')['agents'];
let ptyProcesses: typeof import('../../../electron/core/pty-manager')['ptyProcesses'];
let spawnAgentPty: typeof import('../../../electron/core/agent-pty')['spawnAgentPty'];
let tokens: typeof import('../../../electron/core/agent-tokens');

const ALPHA = '/projects/alpha';
const BETA = '/projects/beta';

/** A terminal with a live claude in front that records what is typed into it, opened as every agent terminal is. */
function liveTerminal(agent: AgentStatus): { text: () => string } {
  const written: string[] = [];
  agent.ptyId = `pty-${agent.id}`;
  agent.ptyCwd = agent.projectPath;
  const terminal = { write: (d: string) => { written.push(d); }, process: '2.1.280', onExit: () => ({ dispose() {} }) };
  vi.mocked(pty.spawn).mockReturnValueOnce(terminal as never);
  spawnAgentPty({ binaryName: 'claude', shell: '/bin/bash', args: ['-l'], cwd: agent.projectPath, cols: 80, rows: 24, env: {} });
  ptyProcesses.set(agent.ptyId, terminal as never);
  // At its prompt, free: a task is typed in, not held behind work.
  agent.status = 'idle';
  return { text: () => written.join('') };
}

function put(id: string, projectPath: string, role: 'orchestrator' | 'worker'): AgentStatus {
  const agent = {
    id, name: id, status: 'idle', provider: 'claude', projectPath, role, skills: [], output: [],
    lastActivity: new Date().toISOString(),
  } as AgentStatus;
  agents.set(id, agent);
  return agent;
}

function call(pathname: string, token: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data ? JSON.parse(data) : {} }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// The first import compiles the API server's module graph: as in api-who-may-drive-an-agent.test.ts, 120 s.
beforeAll(async () => {
  port = await freePort();
  api = await import('../../../electron/services/api-server');
  ({ agents } = await import('../../../electron/core/agent-manager'));
  ({ ptyProcesses } = await import('../../../electron/core/pty-manager'));
  ({ spawnAgentPty } = await import('../../../electron/core/agent-pty'));
  tokens = await import('../../../electron/core/agent-tokens');
  api.startApiServer(
    null, { notificationsEnabled: false } as never, () => null, null, null,
    () => {}, () => {}, async () => 'pty', () => ({ notificationsEnabled: false } as never),
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`never listened: ${api.getApiServerState().phase}`)), 5000);
    const check = () => {
      if (api.getApiServerState().phase !== 'listening') return;
      clearTimeout(timer);
      api.apiServerEmitter.off('state', check);
      resolve();
    };
    api.apiServerEmitter.on('state', check);
    check();
  });
}, 120_000);

afterAll(() => {
  api.stopApiServer();
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  vi.mocked(pty.spawn).mockClear();
  agents.clear();
  ptyProcesses.clear();
});

/** Alpha's orchestrator hands Beta's orchestrator a task across projects, through the real route. */
async function crossProjectTask() {
  const sender = put('alpha-lead', ALPHA, 'orchestrator');
  const receiver = put('beta-lead', BETA, 'orchestrator');
  const senderTerminal = liveTerminal(sender);
  const receiverTerminal = liveTerminal(receiver);
  const senderToken = tokens.mintAgentToken(sender.id);
  const receiverToken = tokens.mintAgentToken(receiver.id);
  const handed = await call(`/api/agents/${receiver.id}/dispatch`, senderToken, {
    message: 'audit the export route and tell me', intent: 'task', allowCrossProject: true,
  });
  expect(handed.status, JSON.stringify(handed.body)).toBe(200);
  expect(receiverTerminal.text()).toContain('audit the export route and tell me');
  // The precondition, asserted: the task recorded its sender.
  expect(receiver.requestedBy?.agentId, 'the task did not record who sent it').toBe(sender.id);
  return { sender, receiver, senderTerminal, receiverTerminal, receiverToken };
}

describe('the answer to a task handed over from another project', () => {
  it('1. over /dispatch, "requester" reaches the agent that sent the task, without allowCrossProject (1, 3)', async () => {
    const { sender, receiver, senderTerminal, receiverTerminal, receiverToken } = await crossProjectTask();
    const before = receiverTerminal.text();

    const { status, body } = await call('/api/agents/requester/dispatch', receiverToken, { message: 'the export route is clean' });

    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.deliveredTo, JSON.stringify(body)).toMatchObject({ id: sender.id, how: 'requester' });
    expect(senderTerminal.text()).toContain('the export route is clean');
    expect(receiverTerminal.text(), `${receiver.id} was sent its own answer`).toBe(before);
  });

  it('2. over /message, the same (2, 3)', async () => {
    const { sender, senderTerminal, receiverTerminal, receiverToken } = await crossProjectTask();
    const before = receiverTerminal.text();

    const { status, body } = await call('/api/agents/requester/message', receiverToken, { message: 'two findings, both fixed' });

    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.deliveredTo, JSON.stringify(body)).toMatchObject({ id: sender.id, how: 'requester' });
    expect(senderTerminal.text()).toContain('two findings, both fixed');
    expect(receiverTerminal.text()).toBe(before);
  });
});

describe('a task that came from the user or from Tars', () => {
  it('4. an orchestrator with no agent as its requester is told there is nobody to send it to, and nothing is typed', async () => {
    const lead = put('beta-lead', BETA, 'orchestrator');
    const terminal = liveTerminal(lead);
    const token = tokens.mintAgentToken(lead.id);

    for (const route of ['dispatch', 'message']) {
      const { status, body } = await call(`/api/agents/requester/${route}`, token, { message: 'done' });
      expect(status, `${route}: ${JSON.stringify(body)}`).toBe(409);
      expect(body.code, route).toBe('no_requester');
      expect(String(body.error), route).toMatch(/the user or from Tars/);
    }
    expect(terminal.text(), 'its answer was typed into its own terminal').toBe('');
  });
});

describe('what stays as it was (5)', () => {
  it("a worker with no requester reaches its project's orchestrator", async () => {
    const lead = put('beta-lead', BETA, 'orchestrator');
    const worker = put('beta-worker', BETA, 'worker');
    const leadTerminal = liveTerminal(lead);
    liveTerminal(worker);

    const { status, body } = await call('/api/agents/requester/message', tokens.mintAgentToken(worker.id), { message: 'blocked on the schema' });

    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.deliveredTo).toMatchObject({ id: lead.id, how: 'orchestrator' });
    expect(leadTerminal.text()).toContain('blocked on the schema');
  });

  it('a worker handed a task across projects: "requester" is the sender, "orchestrator" its own project\'s', async () => {
    const sender = put('alpha-lead', ALPHA, 'orchestrator');
    const lead = put('beta-lead', BETA, 'orchestrator');
    const worker = put('beta-worker', BETA, 'worker');
    const senderTerminal = liveTerminal(sender);
    const leadTerminal = liveTerminal(lead);
    liveTerminal(worker);
    worker.requestedBy = { agentId: sender.id, ptyId: worker.ptyId! };
    const token = tokens.mintAgentToken(worker.id);

    const toRequester = await call('/api/agents/requester/message', token, { message: 'for the sender' });
    expect(toRequester.status, JSON.stringify(toRequester.body)).toBe(200);
    expect(toRequester.body.deliveredTo).toMatchObject({ id: sender.id, how: 'requester' });
    expect(senderTerminal.text()).toContain('for the sender');

    const toOrchestrator = await call('/api/agents/orchestrator/message', token, { message: 'for my lead' });
    expect(toOrchestrator.status, JSON.stringify(toOrchestrator.body)).toBe(200);
    expect(toOrchestrator.body.deliveredTo).toMatchObject({ id: lead.id, how: 'orchestrator' });
    expect(leadTerminal.text()).toContain('for my lead');
    expect(senderTerminal.text()).not.toContain('for my lead');
  });
});
