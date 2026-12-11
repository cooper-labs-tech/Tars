import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'node:os';

/**
 * Nothing is typed into an agy terminal during a turn, whatever path types it (the Audit's L6 on #871 at
 * 70d082a23b). agy's permission and trust dialogs are drawn for a signed-in account only, so they are not measured,
 * and dialogOnScreen (core/terminal-mirror.ts) does not know them: an Enter typed while one is drawn could answer it
 * for the user. #871 held /dispatch and /message (typedOnlyAtRest, agent-routes.ts); five other paths call the
 * terminals' writer with no wait. The rule now lives in the writer (pty-manager.ts pump, beside the dialog check), so
 * it covers every path, the owner's own words included. Each case below types what one path types, with that path's
 * own origin, through the real writer and the probes agent-manager wires at launch (wireDialogProbe).
 *
 * How it fails, written before the code (2026-12-11):
 * W1. The waits digest (agent-routes.ts, createWaitsDigest's tell) is typed into an agy sender in a turn.
 * W2. The owner's answer to ask_user (user-questions.ts) is typed into an agy orchestrator in a turn.
 * W3. A Slack or Discord message to an agent (bot-core.ts, the channel's task) is typed into an agy turn.
 * W4. The same to an orchestrator (bot-core.ts, the channel's prompt to the project's orchestrator).
 * W5. The owner's lessons note (main.ts, registerLessonsHandlers' typeNote) is typed into an agy turn.
 * W6. The note after a crash (restart-recovery.ts typeNote) is typed into a resumed agy session in a turn.
 * W7. Held for the turn, it never goes in once agy rests.
 * W8. An agy at rest has it held all the same: a task whose turn came would wait for the rest it opens.
 * W9. Once a message went in and its turn began, the next waits for that turn's end: two are never typed back to back
 *     into one agy turn.
 * W10. claude changes: the same writes into a claude turn still go in (Claude Code queues them; its dialogs are seen).
 *
 * Added after the Audit's gate of #881 at a8d17ffc0d (reports/audit-881.md), before the code:
 * W11. (M1) A stop during the wait clears the agent's terminal and leaves `running` at once, then ends the terminal
 *      seconds later: in that window the held message is typed into the agy being ended, and its sender is told it
 *      was written (ask_user's question stays `answered`, never reopened). The same for a restart, whose new terminal
 *      takes the agent while the old one ends. It must wait for the old terminal's exit, then be dropped, once.
 * W12. (L1) A Slack or Discord message held for an agy orchestrator's turn is answered `typed` with no reason, as if it
 *      went in: the reason is the turn's end (heldBy 'turn').
 */

type FakePty = { pid: number; process: string; write: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn>; onExit: ReturnType<typeof vi.fn> };
const spawned = vi.hoisted(() => [] as FakePty[]);
vi.mock('node-pty', () => ({
  spawn: vi.fn((file: string): FakePty => {
    const t: FakePty = { pid: 8000 + spawned.length, process: file, write: vi.fn(), kill: vi.fn(), resize: vi.fn(), onData: vi.fn(), onExit: vi.fn() };
    spawned.push(t);
    return t;
  }),
}));
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd() }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));

import { agents, wireDialogProbe } from '../../../electron/core/agent-manager';
import { ptyProcesses, resetTerminalInput, terminalExited, writeProgrammaticInput, type WriteOrigin } from '../../../electron/core/pty-manager';
import { forwardToOrchestrator, type BotFleet } from '../../../electron/services/bot-core';
import type { AppSettings } from '../../../electron/types';
import { spawnAgentPty } from '../../../electron/core/agent-pty';
import type { AgentStatus } from '../../../electron/types';

function withCli(id: string, provider: 'antigravity' | 'claude', status: AgentStatus['status'], role: 'worker' | 'orchestrator' = 'worker') {
  const terminal = spawnAgentPty({ binaryName: provider === 'claude' ? 'claude' : 'agy', shell: '/bin/bash', args: ['-l'], runsCommand: false, cwd: os.tmpdir(), cols: 120, rows: 30, env: { CLAUDE_AGENT_ID: id } }) as unknown as FakePty;
  terminal.process = provider === 'claude' ? '2.1.300' : 'agy';
  ptyProcesses.set(`pty-${id}`, terminal as never);
  const agent = {
    id, name: id.toUpperCase(), role, status, provider, projectPath: os.tmpdir(), skills: [], output: [], lastActivity: new Date().toISOString(),
    ptyId: `pty-${id}`, ptyCwd: os.tmpdir(), currentSessionId: `sess-${id}`, permissionMode: 'auto',
  } as unknown as AgentStatus;
  agents.set(id, agent);
  return { agent, terminal };
}
const typedInto = (t: FakePty) => t.write.mock.calls.map(c => String(c[0])).join('');
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** What each path types, with its own origin (the file and line it is typed from). */
const PATHS: Array<{ case: string; text: string; origin: (agentId: string) => WriteOrigin; role?: 'orchestrator' }> = [
  { case: 'W1, the waits digest (agent-routes.ts)', text: 'DIGEST-W1 what you sent still waits',
    origin: (agentId) => ({ agentId, from: 'Tars', sender: { kind: 'tars' } }) },
  { case: 'W2, the owner\'s answer to ask_user (user-questions.ts)', text: 'Answer to the question you asked: ANSWER-W2 yes', role: 'orchestrator',
    origin: (agentId) => ({ agentId, from: 'the user via Telegram', sender: { kind: 'user', via: 'Telegram' }, onHeld: () => {}, onDropped: () => {} }) },
  { case: 'W3, a Slack message to an agent (bot-core.ts)', text: 'SLACK-W3 look at the build',
    origin: (agentId) => ({ agentId, from: 'Slack', sender: { kind: 'channel', channel: 'Slack' } }) },
  { case: 'W4, a Discord message to the orchestrator (bot-core.ts)', text: 'DISCORD-W4 status please', role: 'orchestrator',
    origin: (agentId) => ({ agentId, from: 'Discord', sender: { kind: 'channel', channel: 'Discord' }, onHeld: () => {} }) },
  { case: 'W5, the owner\'s lessons note (main.ts)', text: 'LESSON-W5 a lesson was refused',
    origin: (agentId) => ({ agentId, from: 'Tars', sender: { kind: 'tars' }, note: true }) },
  { case: 'W6, the note after a crash (restart-recovery.ts)', text: 'RECOVERY-W6 Tars restarted',
    origin: (agentId) => ({ agentId, from: 'Tars', sender: { kind: 'tars' }, onWritten: () => {}, onDropped: () => {} }) },
];

beforeEach(() => {
  vi.useFakeTimers();
  agents.clear(); ptyProcesses.clear(); spawned.length = 0;
  wireDialogProbe();
});

afterEach(() => {
  for (const t of spawned) resetTerminalInput(t as never);
  vi.useRealTimers();
});

describe('every path that types into an agy terminal waits for the turn\'s end', () => {
  it.each(PATHS)('$case', async (p) => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'running', p.role);
    const outcome = writeProgrammaticInput(terminal as never, p.text, true, p.origin(agent.id));
    await later(3000);
    expect(outcome).toBe('held');
    expect(typedInto(terminal), 'typed into the turn, where a dialog Tars cannot see may be drawn').not.toContain(p.text.slice(0, 8));
    // W7: in once agy rests.
    agent.status = 'idle';
    await later(3000);
    expect(typedInto(terminal)).toContain(p.text.slice(0, 8));
  });
});

describe('what the wait leaves as it was', () => {
  it('W8. an agy at rest has it typed at once', async () => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'idle');
    const outcome = writeProgrammaticInput(terminal as never, 'REST-W8 go', true, { agentId: agent.id, from: 'Tars', sender: { kind: 'tars' } });
    await later(3000);
    expect(outcome).toBe('written');
    expect(typedInto(terminal)).toContain('REST-W8');
  });

  it('W9. once one went in and its turn began, the next waits for that turn\'s end', async () => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'idle');
    writeProgrammaticInput(terminal as never, 'FIRST-W9 do this', true, { agentId: agent.id, from: 'Tars', sender: { kind: 'tars' } });
    // Its turn begins (agy's PreInvocation hook).
    agent.status = 'running';
    writeProgrammaticInput(terminal as never, 'SECOND-W9 and this', true, { agentId: agent.id, from: 'Slack', sender: { kind: 'channel', channel: 'Slack' } });
    await later(3000);
    expect(typedInto(terminal)).toContain('FIRST-W9');
    expect(typedInto(terminal)).not.toContain('SECOND-W9');
    agent.status = 'idle';
    await later(3000);
    expect(typedInto(terminal)).toContain('SECOND-W9');
  });

  it.each(PATHS)('W10. claude unchanged: $case goes into a claude turn', async (p) => {
    const { agent, terminal } = withCli('cl', 'claude', 'running', p.role);
    writeProgrammaticInput(terminal as never, p.text, true, p.origin(agent.id));
    await later(3000);
    expect(typedInto(terminal)).toContain(p.text.slice(0, 8));
  });
});

describe('a message held for an agy turn, when the agent is stopped or restarted during the wait (W11, the Audit\'s M1)', () => {
  function held(agentId: string, terminal: FakePty, text: string) {
    const told = { written: 0, dropped: 0 };
    writeProgrammaticInput(terminal as never, text, true, {
      agentId, from: 'the user via Telegram', sender: { kind: 'user', via: 'Telegram' },
      onWritten: () => { told.written += 1; }, onDropped: () => { told.dropped += 1; },
    });
    return told;
  }

  it('a stop: nothing is typed into the agy being ended; at its exit the sender is told dropped, once, never written', async () => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'running');
    const told = held(agent.id, terminal, 'STOPPED-W11 use staging');
    await later(1000);
    // stopAgent's first, synchronous step (core/agent-stop.ts): the terminal taken from the agent, `stopped`. Its
    // tree is ended after, which takes seconds (the process table read, then the grace).
    ptyProcesses.delete(agent.ptyId!);
    agent.ptyId = undefined;
    agent.status = 'stopped';
    await later(3000);
    expect(typedInto(terminal), 'typed into the agy being ended').not.toContain('STOPPED-W11');
    expect(told.written).toBe(0);
    terminalExited(terminal as never);
    expect(told).toEqual({ written: 0, dropped: 1 });
  });

  it('a restart: nothing is typed into the old terminal, now another\'s, while the new one runs', async () => {
    const { agent, terminal } = withCli('ag', 'antigravity', 'running');
    const told = held(agent.id, terminal, 'RESTARTED-W11 use staging');
    await later(1000);
    // restartNow: the old terminal taken from the agent, then the new one, at rest before its first turn.
    ptyProcesses.delete(agent.ptyId!);
    const fresh = spawnAgentPty({ binaryName: 'agy', shell: '/bin/bash', args: ['-l'], runsCommand: false, cwd: os.tmpdir(), cols: 120, rows: 30, env: { CLAUDE_AGENT_ID: agent.id } }) as unknown as FakePty;
    fresh.process = 'agy';
    ptyProcesses.set('pty-ag-2', fresh as never);
    agent.ptyId = 'pty-ag-2';
    agent.status = 'idle';
    await later(3000);
    expect(typedInto(terminal)).not.toContain('RESTARTED-W11');
    terminalExited(terminal as never);
    expect(told).toEqual({ written: 0, dropped: 1 });
  });
});

describe('the sender of a message held for an agy turn is told why (W12, the Audit\'s L1)', () => {
  it('Slack or Discord to an agy orchestrator in a turn: typed, held for the turn\'s end', async () => {
    const { agent } = withCli('lead', 'antigravity', 'running', 'orchestrator');
    const fleet: BotFleet = { agents, ptyProcesses: ptyProcesses as never, settings: () => ({}) as AppSettings, saveAgents: () => {}, initAgentPty: async () => 'unused' };
    const replies: unknown[][] = [];
    await forwardToOrchestrator(fleet, agent, 'Discord', {
      message: 'DISCORD-W12 status please', context: '', permissionMode: 'auto', resume: false,
      systemPromptFile: () => undefined, reply: (...args: unknown[]) => { replies.push(args); },
    });
    expect(replies).toEqual([['typed', { heldBy: 'turn' }]]);
  });
});
