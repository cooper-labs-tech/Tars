import '../../setup/throwaway-home';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import type { IPty } from 'node-pty';
import type { AgentStatus, AppSettings } from '../../../electron/types';
import type { WireRecord } from '../../../electron/services/trace-store';
import { DATA_DIR } from '../../../electron/constants';

/**
 * Words typed in an agent's pane, in a traced session (the Audit's M1 on #687 at d903c473e, 01/12, measured on a real
 * Qwen Code 0.25.2: "Say the word ALPHA.", /clear, "Say the word BETA.", all typed in the pane). Written before the fix.
 * How it can fail:
 *
 * C21. Words typed in the pane and sent are never noted (only what Tars types is, writeProgrammaticInput). After /clear,
 *      the new task's request breaks the history; with no one known to have typed it, it stays in the old turn,
 *      marked as a compaction, and the session is one turn short. The back-office receives both.
 * C22. A line the draft model cannot vouch for (the caret moved, a click inside it) is noted anyway: a real compaction
 *      that happens to follow it would be called a new turn.
 *
 * The chain is the real one: the pane's keys through writeHumanInput, the runtime's note, the store's turn rule. Only
 * what would leave the process is stood in for: the endpoint proxy, git, the machine's probes, the terminal itself.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: () => {} }));
vi.mock('../../../electron/services/endpoint-proxy', async (orig) => ({
  ...(await orig<typeof import('../../../electron/services/endpoint-proxy')>()),
  startEndpointProxy: () => {},
  stopEndpointProxy: () => {},
}));
vi.mock('../../../electron/utils/safe-git', () => ({ safeGit: () => Promise.reject(new Error('no git in this test')) }));
vi.mock('../../../electron/services/session-environment', async (orig) => {
  const m = await orig<typeof import('../../../electron/services/session-environment')>();
  return {
    ...m,
    nodeEnvironmentIo: (v?: () => string) => ({
      ...m.nodeEnvironmentIo(v),
      run: () => Promise.reject(new Error('no process in this test')),
      readFile: () => Promise.reject(new Error('no file in this test')),
    }),
  };
});

import { rememberTerminalOwner, resetTerminalInput, writeHumanInput } from '../../../electron/core/pty-manager';
import { liveTraceOf, openEndpointSession, startTracesRuntime, stopTracesRuntime, traceStore } from '../../../electron/services/traces-runtime';

const project = path.join(DATA_DIR, '..', 'work', 'project-q');
const ENDPOINT = {
  id: 'ep-0a0b0d', name: 'Local', baseUrl: 'http://127.0.0.1:9/v1', allowTraces: true, models: ['open-coder'],
  approved: true, approvedBaseUrl: 'http://127.0.0.1:9/v1', holdMaxSeconds: 120,
};
// One agent per test: a traced session stays open in the runtime between tests, and liveTraceOf would find the last
// test's (the runtime is module state).
let agent: AgentStatus;
let agents = 0;
let settings: AppSettings;
let pty: IPty;

const SYS = { role: 'system', content: 'You are Qwen Code, an interactive CLI agent.' };
const TOOLS = [{ type: 'function', function: { name: 'run_shell_command', parameters: { type: 'object' } } }];
const REMINDER = '<system-reminder>Today is a day of the week.</system-reminder>';
const user = (text: string) => ({ role: 'user', content: `${REMINDER}\n${text}` });
const answer = (text: string) => ({ role: 'assistant', content: text });

/** One chat request of the traced session, as Qwen Code sends it: the system, its tools, then the history. */
function rec(traceId: string, at: number, history: unknown[], promptTokens: number, reply: string): WireRecord {
  return {
    traceId, agentId: agent.id, surface: 'openai_chat', startedAt: at, firstByteAt: at + 10, endedAt: at + 100, status: 200,
    contentType: 'application/json', attempts: 1, heldMs: 0,
    requestBody: Buffer.from(JSON.stringify({ model: 'open-coder', stream: false, messages: [SYS, ...history], tools: TOOLS })),
    responseBody: Buffer.from(JSON.stringify({ model: 'open-coder', choices: [{ index: 0, message: answer(reply), finish_reason: 'stop' }], usage: { prompt_tokens: promptTokens, completion_tokens: 3 } })),
  };
}

/** Keys as the pane sends them, one at a time, into the agent's terminal (agent:input). */
const keys = (data: string[]) => { for (const k of data) writeHumanInput(pty, k); };
const typed = (text: string) => [...text, '\r'];

beforeEach(() => {
  fs.mkdirSync(project, { recursive: true });
  agents += 1;
  agent = { id: `a${agents}`, name: 'Coder', provider: 'qwen-code', model: 'open-coder', endpointId: ENDPOINT.id, projectPath: project, traces: true } as unknown as AgentStatus;
  settings = {
    inferenceEndpoints: [ENDPOINT], traces: { projects: [project], pairs: [{ harness: 'qwen-code', models: '*' }] },
  } as unknown as AppSettings;
  startTracesRuntime({
    getSettings: () => settings, setSettings: (s) => { settings = s; }, writeSettings: () => {},
    getAgent: (id) => (id === agent.id ? agent : undefined), emit: () => {},
  });
  pty = { write: () => {} } as unknown as IPty;
  // As the one function that spawns an agent's terminal does (agent-pty.ts).
  rememberTerminalOwner(pty, agent.id);
});
afterEach(() => {
  resetTerminalInput(pty);
  stopTracesRuntime();
});

/** The session's turns, in order, and each request's turn and reset. */
function shape(traceId: string) {
  const s = traceStore().session(traceId)!;
  return {
    turns: s.turns.map(t => t.author),
    requests: s.turns.flatMap(t => t.requests.map(r => ({ turn: t.index, reset: r.contextReset ?? null }))),
  };
}

describe('words typed in the pane, in a traced session', () => {
  it('C21: /clear then a new task typed in the pane opens a turn of its own, of kind new', () => {
    openEndpointSession(agent.id);
    const traceId = liveTraceOf(agent.id)!;
    expect(traceId, 'the session is traced').toBeTruthy();

    keys(typed('Say the word ALPHA.'));
    const t0 = Date.now();
    traceStore().ingest(rec(traceId, t0 + 50, [user('Say the word ALPHA.')], 900, 'ALPHA-DONE'));
    keys(typed('/clear'));
    keys(typed('Say the word BETA.'));
    traceStore().ingest(rec(traceId, Date.now() + 50, [user('Say the word BETA.')], 400, 'BETA-DONE'));

    expect(shape(traceId)).toEqual({
      turns: ['user', 'user'],
      requests: [{ turn: 0, reset: null }, { turn: 1, reset: { kind: 'new', droppedTokens: 500 } }],
    });
  });

  it('C22: a line the draft model cannot vouch for is not noted, so the rewrite stays a compaction', () => {
    openEndpointSession(agent.id);
    const traceId = liveTraceOf(agent.id)!;

    keys(typed('Say the word ALPHA.'));
    traceStore().ingest(rec(traceId, Date.now() + 50, [user('Say the word ALPHA.')], 900, 'ALPHA-DONE'));
    keys(typed('/clear'));
    // A click inside the line before its Enter: the caret may be anywhere, the line is not vouched for.
    keys([...'Say the word BETA.', '\x1b[<0;4;38M', '\x1b[<0;4;38m', '\r']);
    traceStore().ingest(rec(traceId, Date.now() + 50, [user('Say the word BETA.')], 400, 'BETA-DONE'));

    expect(shape(traceId)).toEqual({
      turns: ['user'],
      requests: [{ turn: 0, reset: null }, { turn: 0, reset: { kind: 'compact', droppedTokens: 500 } }],
    });
  });
});
