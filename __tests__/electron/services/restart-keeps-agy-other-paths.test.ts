import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';

/**
 * The paths into an agy agent that are not a restart, pinned before the code that keeps a restarted agy's
 * conversation (TEAM-CHECKLIST line 8; the list in __tests__/electron/core/restart-keeps-agy-conversation.test.ts, and
 * the Audit's second reading of it, reports/audit-871-restart-list.md). Both are green today, and must stay so: the
 * code gives `sameSession` to restartNow alone, never by changing the provider's fork rule, which these reach too.
 *
 * How they can fail, once the code exists:
 * P1. (R9) send_message's `restart` mode on an agy agent continues its conversation (`--conversation`), or asks for
 *     the same session: it opens a new conversation for every CLI, claude included, its contract ("the agent stopped
 *     and started again with the message").
 * P2. (N5b) A stopped agy orchestrator sent to through Main, chat 1, continues its stopped conversation under its own
 *     tombstoned id (every post of it refused), or asks for the same session. Today it is relaunched on its tombstone
 *     as a named resume, a fork, so agy starts a new conversation: the tombstone kept, its posts heard.
 */

const spawned = vi.hoisted(() => [] as Array<{ file: string; args: string[]; writes: string[] }>);
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock('node-pty', () => ({
  spawn: vi.fn((file: string, args: string[]) => {
    const record = { file, args: [...(args ?? [])], writes: [] as string[] };
    spawned.push(record);
    return {
      pid: 9000 + spawned.length, process: 'agy',
      write: vi.fn((d: string) => { record.writes.push(String(d)); }),
      kill: vi.fn(), resize: vi.fn(), onData: vi.fn(() => ({ dispose() {} })), onExit: vi.fn(() => ({ dispose() {} })),
    };
  }),
}));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.7' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn); } },
}));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../electron/services/memory-hub', () => ({ needsPromptInjection: () => false, assembleDigest: async () => '', wrapDigestForPrompt: (d: string) => d }));

import { registerAgentRoutes, resetWaitsDigest } from '../../../electron/services/api-routes/agent-routes';
import { agents, wireDialogProbe } from '../../../electron/core/agent-manager';
import { ptyProcesses, resetTerminalInput } from '../../../electron/core/pty-manager';
import { spawnAgentPty } from '../../../electron/core/agent-pty';
import { registerAgentLauncher, resetLaunches, type AgentLaunchOptions } from '../../../electron/core/agent-launch';
import { registerChatHandlers } from '../../../electron/handlers/chat-handlers';
import { sendToChat } from '../../../electron/services/chat-runners';
import { spendResume } from '../../../electron/utils/resume-session';
import { getProvider } from '../../../electron/providers';
/** The hook route's tombstone check (hooks-routes.ts isTombstonedSession, not exported): a post under this id is refused. */
const isTombstonedSession = (agent: AgentStatus, id: string) => agent.lastKilledSessionId === id;
import type { RouteApp, RouteContext, RouteRequest } from '../../../electron/services/api-routes/types';
import type { AgentStatus, AppSettings } from '../../../electron/types';

const CONV = '11111111-2222-4333-8444-555555555555';
const NEW = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-other-paths-'));
const project = path.join(dir, 'project');
fs.mkdirSync(project, { recursive: true });
const agyBin = path.join(dir, 'agy');
fs.writeFileSync(agyBin, '#!/bin/sh\n', { mode: 0o755 });

/** agy's transcript of CONV: the conversation is on disk, so nothing but the fork rule keeps it from being resumed. */
function transcript(): () => void {
  const brain = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', CONV);
  fs.mkdirSync(path.join(brain, '.system_generated', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(brain, '.system_generated', 'logs', 'transcript.jsonl'), '{}\n');
  return () => fs.rmSync(brain, { recursive: true, force: true });
}

let removeTranscript = () => {};
beforeEach(() => {
  resetWaitsDigest();
  resetLaunches();
  agents.clear(); ptyProcesses.clear(); spawned.length = 0;
  removeTranscript = transcript();
});
afterEach(() => {
  removeTranscript();
});

describe('P1 (R9). send_message\'s restart on an agy agent opens a new conversation', () => {
  it('no --conversation in the new launch, never the same session, and the stopped session stays a tombstone', async () => {
    const settings = { cliPaths: { antigravity: agyBin } } as unknown as AppSettings;
    const routes = { routes: [] as Array<{ method: string; pattern: string | RegExp; handler: (req: RouteRequest, send: (d: unknown, s?: number) => void, c: RouteContext) => unknown }>,
      add(method: string, pattern: string | RegExp, handler: never) { this.routes.push({ method, pattern, handler }); },
      get(p: string | RegExp, h: never) { this.add('GET', p, h); }, post(p: string | RegExp, h: never) { this.add('POST', p, h); },
      put(p: string | RegExp, h: never) { this.add('PUT', p, h); }, delete(p: string | RegExp, h: never) { this.add('DELETE', p, h); } };
    const ctx = { mainWindow: null, appSettings: settings, getAppSettings: () => settings, getTelegramBot: () => null, getSlackApp: () => null, slackResponseChannel: null, slackResponseThreadTs: null, handleStatusChangeNotificationCallback: vi.fn(), sendNotificationCallback: vi.fn(), initAgentPtyCallback: vi.fn(async () => 'unused'), agentStatusEmitter: new EventEmitter() } as unknown as RouteContext;
    registerAgentRoutes(routes as unknown as RouteApp, ctx);
    wireDialogProbe();
    agents.set('orch', { id: 'orch', name: 'Lead', role: 'orchestrator', status: 'running', provider: 'claude', projectPath: project, skills: [], output: [], lastActivity: '' } as unknown as AgentStatus);
    // An agy worker at work in this run of Tars (its conversation already resumed once: spent).
    const terminal = spawnAgentPty({ binaryName: 'agy', shell: '/bin/bash', args: ['-l'], runsCommand: false, cwd: project, cols: 120, rows: 30, env: { CLAUDE_AGENT_ID: 'ag' } });
    ptyProcesses.set('pty-ag', terminal as never);
    const agent = { id: 'ag', name: 'Gem', role: 'worker', status: 'running', provider: 'antigravity', projectPath: project, skills: [], output: [], lastActivity: '', ptyId: 'pty-ag', ptyCwd: project, currentSessionId: CONV, resumableSessionId: CONV, permissionMode: 'auto' } as unknown as AgentStatus;
    agents.set('ag', agent);
    spendResume('ag');
    const before = spawned.length;

    const route = routes.routes.find(r => r.method === 'POST' && typeof r.pattern !== 'string' && r.pattern.test('/api/agents/ag/dispatch'))!;
    let answer: unknown;
    await route.handler({ method: 'POST', pathname: '/api/agents/ag/dispatch', url: new URL('http://localhost/api/agents/ag/dispatch'),
      body: { message: 'RESTART-P1 begin again', mode: 'restart' }, raw: { headers: {}, on: () => {} }, res: {}, params: { id: 'ag' }, callerAgentId: 'orch' } as unknown as RouteRequest,
    (d) => { answer ??= d; }, ctx);
    await new Promise((r) => setTimeout(r, 1500));

    const launch = spawned.slice(before).map(s => [s.file, ...s.args, ...s.writes].join(' ')).join('\n');
    expect(launch, JSON.stringify(answer)).toContain('agy');
    expect(launch).not.toContain('--conversation');
    expect(agent.lastKilledSessionId).toBe(CONV);
    expect(isTombstonedSession(agent, CONV)).toBe(true);
    // A new conversation's id is no tombstone: its posts are heard.
    expect(isTombstonedSession(agent, NEW)).toBe(false);
  });
});

describe('P2 (N5b). a stopped agy orchestrator sent to through Main, chat 1', () => {
  it('is relaunched as a fork of its tombstone, never the same session: a new conversation, the tombstone kept', async () => {
    const lead = {
      id: 'lead', name: 'Lead', role: 'orchestrator', status: 'stopped', provider: 'antigravity', projectPath: project, skills: [], output: [],
      lastActivity: '2026-12-11T08:00:00.000Z', createdAt: '2026-12-10T08:00:00.000Z', resumableSessionId: CONV, lastKilledSessionId: CONV,
    } as unknown as AgentStatus;
    agents.set('lead', lead);
    const store = registerChatHandlers({ agents, file: path.join(dir, `chats-${Date.now()}.json`) });
    const main = store.list().chats.find(c => c.projectPath === project && c.number === 1);
    expect(main, 'Main, made for the orchestrator').toBeDefined();
    const launched: Array<{ id: string; options?: AgentLaunchOptions }> = [];
    registerAgentLauncher(async (id, _prompt, options) => {
      launched.push({ id, options });
      return { success: true };
    });

    const sent = await sendToChat(main!.id, 'MAIN-P2 where are we?', { sender: { kind: 'user', via: 'window' } as never });

    expect(sent, JSON.stringify(sent)).toMatchObject({ success: true });
    expect(launched.map(l => l.id)).toEqual(['lead']);
    // A named resume of its tombstone: startAgentCli takes it as a fork (ipc-handlers.ts), and agy's provider passes
    // no --conversation on a fork, so agy opens a new conversation.
    expect(launched[0].options?.resumeSessionId).toBe(CONV);
    expect(launched[0].options).not.toMatchObject({ sameSession: true });
    // The command agy is started with on that launch: startAgentCli's fork rule (a named resume is a fork,
    // ipc-handlers.ts), then agy's provider. A provider that continued a fork's id would resume the tombstone here.
    const command = getProvider('antigravity').buildInteractiveCommand({
      agentId: 'lead', resumeSessionId: CONV, forkSession: launched[0].options?.resumeSessionId !== undefined,
      binaryPath: agyBin, prompt: 'MAIN-P2 where are we?', permissionMode: 'auto',
    } as never);
    expect(command).not.toContain('--conversation');
    expect(lead.lastKilledSessionId).toBe(CONV);
    expect(isTombstonedSession(lead, NEW)).toBe(false);
  });
});

afterEach(() => {
  for (const t of ptyProcesses.values()) resetTerminalInput(t as never);
});
