/**
 * A restart of an agent on the Antigravity CLI keeps its conversation (TEAM-CHECKLIST line 8, the orchestrator's
 * decision of 11/12: the owner wants agy "100% fonctionnel dans une team d'agents", and restart is a team function).
 *
 * Why it does not today: a restart (agent:restart, the Dashboard's, a changed setting; the API's restart mode)
 * kills the terminal, makes its session the tombstone, and continues the conversation under a new id
 * (`--resume <id> --fork-session` for claude, `codex fork`). agy has no fork (1.5.27, measured: `--conversation <id>`
 * continues under the same id), so its provider starts a new conversation and the agent loses its context.
 * Continued under the same id, every post of the restarted session would carry the tombstone and be dropped.
 *
 * What tells the two terminals apart once the id is the same: the token. A new terminal's token replaces the old
 * one when it is spawned (core/agent-tokens.ts mintAgentToken), and the hook routes take the terminal's token alone
 * (isTerminalToken). So the tombstone of a session continued under its own id is lifted once the new terminal
 * exists, and not before, as the wake does (core/agent-asleep.ts wakeFromSleep).
 *
 * How it can fail, written before the code:
 * R1. The tombstone stays on the id continued: every post of the restarted session (PreInvocation, Stop; agy sends
 *     no SessionStart on a resume) is dropped as stale, and the agent's status and tasks never move again.
 * R2. The tombstone is lifted too early, before the new terminal exists (so before its token replaced the old):
 *     a post still in flight from the old CLI (its Stop, cut by the kill) is taken as the new session's.
 * R3. After the resume a post of the old terminal is taken: it carries the same id, and only its token, dead once
 *     the new one is minted, may refuse it.
 * R4. The resume starts while the old agy still runs: two agy write into one conversation (its database and its
 *     transcript). The launch waits for the old terminal to exit, bounded, and the old tree is ended whole.
 * R5. Two restarts close together: the second starts during the first's launch, or lifts a tombstone laid for
 *     another session; it must be refused while the first runs, and the conversation continued once.
 * R6. A restart during a turn: the cut turn is counted completed by the old terminal's Stop, or the task in flight
 *     stays open for good; it ends as for claude, its requester told.
 * R7. A restart with no transcript (a conversation never begun, or deleted): `--conversation` on an unknown id. A new
 *     conversation is started instead, and the old id's tombstone stays.
 * R8. claude, codex and Qwen Code change: they keep their fork and their tombstone, nothing else moves for them.
 * R9. The API's restart mode and the Dashboard's restart differ: both keep agy's conversation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'node:os';

const h = vi.hoisted(() => ({ launches: [] as { agentId: string; options: unknown }[] }));

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() }, BrowserWindow: vi.fn(), Notification: vi.fn() }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../electron/core/agent-pty', () => ({ cliRunningIn: () => true }));
vi.mock('../../../electron/core/agent-launch', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  CLI_BOOT_MS: 0,
  dialogOpen: () => false,
  noteCliLaunched: () => {},
  cliLaunchedAt: () => undefined,
  launchAgent: async (agentId: string, _prompt: string, options: unknown) => {
    h.launches.push({ agentId, options });
    return { success: true };
  },
}));

import { restartAgent, resetAgentRestarts } from '../../../electron/core/agent-restart';
import { noteSameSessionResume, liftSameSessionTombstone, resetSameSession } from '../../../electron/core/same-session';
import { mintAgentToken, isTerminalToken } from '../../../electron/core/agent-tokens';
import { agents } from '../../../electron/core/agent-manager';
import { ptyProcesses } from '../../../electron/core/pty-manager';
import type { AgentStatus } from '../../../electron/types';

const CONV = '11111111-2222-4333-8444-555555555555';
const OTHER = '66666666-7777-4888-9999-aaaaaaaaaaaa';

/** A terminal whose exit the test decides: `exit()` fires what node-pty's onExit would. */
function terminal() {
  const exits: Array<(e: { exitCode?: number }) => void> = [];
  return {
    pid: 4242, killed: 0,
    kill() { this.killed += 1; },
    write: () => {},
    onExit(cb: (e: { exitCode?: number }) => void) { exits.push(cb); return { dispose: () => {} }; },
    exit() { for (const cb of exits) cb({ exitCode: 0 }); },
  };
}

function agentOn(provider: string, status: AgentStatus['status'] = 'idle') {
  const pty = terminal();
  const agent = {
    id: `a-${Math.random().toString(16).slice(2, 8)}`, name: 'Worker', status, provider, projectPath: '/p',
    skills: [], output: [], lastActivity: '', ptyId: `pty-${Math.random()}`, currentSessionId: CONV, resumableSessionId: CONV,
  } as unknown as AgentStatus;
  ptyProcesses.set(agent.ptyId!, pty as never);
  agents.set(agent.id, agent);
  return { agent, pty };
}

beforeEach(() => {
  resetAgentRestarts();
  resetSameSession();
  h.launches.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a restart of an agy agent', () => {
  it('R1, R9. continues the same conversation under its own id, not as a fork', async () => {
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    pty.exit();
    await done;
    expect(h.launches).toEqual([{ agentId: agent.id, options: { resumeSessionId: CONV, sameSession: true } }]);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('R4. launches only once the old terminal has exited', async () => {
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(pty.killed).toBeGreaterThan(0);
    expect(h.launches).toEqual([]);
    pty.exit();
    await done;
    expect(h.launches).toHaveLength(1);
  });

  it('R4. does not wait for good on an old terminal that never exits', async () => {
    vi.useFakeTimers();
    const { agent } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
    expect(h.launches).toHaveLength(1);
  });

  it('R5. a second restart during the first is refused, and the conversation is continued once', async () => {
    const { agent, pty } = agentOn('antigravity');
    const first = restartAgent(agent.id);
    const second = await restartAgent(agent.id);
    expect(second.success).toBe(false);
    pty.exit();
    await first;
    expect(h.launches).toHaveLength(1);
  });
});

describe('the tombstone of a session continued under its own id', () => {
  function restarted(): AgentStatus {
    return { id: 'ag', provider: 'antigravity', lastKilledSessionId: CONV, resumableSessionId: CONV } as unknown as AgentStatus;
  }

  it('R1. is lifted once the new terminal exists, for the session the restart continued', () => {
    const agent = restarted();
    noteSameSessionResume(agent.id, CONV);
    liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBeUndefined();
  });

  it('R2. stays when no restart continued that session under its id', () => {
    const agent = restarted();
    liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('R5. stays when the restart noted another session', () => {
    const agent = restarted();
    noteSameSessionResume(agent.id, OTHER);
    liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('R7. stays when the launch began a new conversation (no transcript to continue)', () => {
    const agent = { ...restarted(), resumableSessionId: OTHER } as AgentStatus;
    noteSameSessionResume(agent.id, CONV);
    liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('R5. is spent once: a later launch lifts nothing', () => {
    const agent = restarted();
    noteSameSessionResume(agent.id, CONV);
    liftSameSessionTombstone(agent);
    agent.lastKilledSessionId = CONV;
    liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('R3. the old terminal\'s token is dead once the new terminal\'s is minted', () => {
    const old = mintAgentToken('ag-token');
    const fresh = mintAgentToken('ag-token');
    expect(isTerminalToken(old)).toBe(false);
    expect(isTerminalToken(fresh)).toBe(true);
  });
});

describe('the CLIs that fork (R8)', () => {
  it('claude: continued as a fork at once, its tombstone kept', async () => {
    const { agent } = agentOn('claude');
    await restartAgent(agent.id);
    expect(h.launches).toEqual([{ agentId: agent.id, options: { resumeSessionId: CONV } }]);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('codex: the same', async () => {
    const { agent } = agentOn('codex');
    await restartAgent(agent.id);
    expect(h.launches).toEqual([{ agentId: agent.id, options: { resumeSessionId: CONV } }]);
  });
});

describe('a restart during a turn (R6)', () => {
  it.todo('ends the task in flight as a restart, its requester told, and the old Stop does not complete it');
});
