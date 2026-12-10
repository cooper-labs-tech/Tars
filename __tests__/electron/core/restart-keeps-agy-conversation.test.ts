/**
 * A restart of an agent on the Antigravity CLI keeps its conversation (TEAM-CHECKLIST line 8, the orchestrator's
 * decision of 11/12: the owner wants agy "100% fonctionnel dans une team d'agents", and restart is a team function).
 * Revised after the Audit's reading of the first list (the project's reports/audit-871-restart-list.md, 11/12),
 * before any code.
 *
 * Why it does not today: a restart kills the terminal, makes its session the tombstone, and continues the
 * conversation under a new id (`--resume <id> --fork-session` for claude, `codex fork`). agy has no fork (1.5.27,
 * measured: `--conversation <id>` continues under the same id), so its provider starts a new conversation and the
 * agent loses its context. Continued under the same id, every post of the restarted session would carry the
 * tombstone and be dropped.
 *
 * The principle: the token, not the id, tells the two terminals apart. A new terminal's token replaces the old one
 * at its spawn (core/agent-tokens.ts mintAgentToken), an ended terminal's dies with it (revokeTerminalToken), and the
 * hook routes take the terminal's token alone (isTerminalToken; SECURITY.md, "a terminal replaced by a restart ...
 * takes its token with it"). The wake already lifts the tombstone of a conversation resumed under its own id
 * (core/agent-asleep.ts wakeFromSleep). It widens nothing: posting for an agent still takes that agent's own token.
 *
 * The Audit's five conditions, which the code must keep:
 * C1. The tombstone is lifted only once the old terminal's token is dead (replaced by the new terminal's, or revoked
 *     at the old one's exit). Never on a timer, never because killPty() returned.
 * C2. After every wait inside a hook route (the process table, fromAnotherCli and the registration), the token the
 *     post presented is checked again.
 * C3. One lift rule, shared by the restart and the wake (core/same-session.ts), never a second beside it.
 * C4. Only for a CLI with no fork (agy), only for a restart (restartNow: the Dashboard's and the Chat page's Restart,
 *     a changed setting). A stop keeps its tombstone; claude, codex and Qwen Code keep their fork.
 * C5. The contract written in the same PR: CLAUDE.md's session rule, the head of hooks-routes.ts, SECURITY.md's token
 *     paragraph.
 *
 * How it can fail, written before the code (R: the first list, revised; N: the Audit's additions):
 * R1. The tombstone stays on the id continued: every post of the restarted session (PreInvocation, Stop; agy sends
 *     no SessionStart on a resume) is dropped as stale, and the agent's status and tasks never move again.
 * R2. The tombstone is lifted while the old terminal's token still lives: a post in flight from the old CLI (its
 *     Stop, cut by the kill) is taken as the new session's. Asserted on the token's state, not on a delay (C1).
 * R3. After the resume, a post with the old terminal's token is taken. The token rule that exists refuses it (401):
 *     a regression test tied to the lift, no mechanism of its own (api-who-may-drive-an-agent.test.ts).
 * R4. The resume starts while the old agy still runs: two agy write one conversation (its database and its
 *     transcript). The launch waits for the old terminal's exit, bounded, then ends the old tree whole.
 * R5. A second restart during the first is refused, and the conversation is continued once: it exists
 *     (restartAgent refuses while one runs), one regression test. Its meeting with R4's wait is N4.
 * R6. A restart during a turn: the cut task ends as it does for claude. Pinned first on claude, measured at
 *     70d082a23b: the task stays open through the restart and is counted completed at the new session's first rest.
 * R7. A restart with no transcript (a conversation never begun, or deleted): no `--conversation` on an unknown id; a
 *     new conversation, and the old id's tombstone stays.
 * R8. claude, codex and Qwen Code change: they keep their fork and their tombstone, nothing else moves for them.
 * R9. (revised) The restarts that promise to continue the conversation keep agy's: restartNow (the Dashboard, the
 *     Chat page, the settings). send_message's `restart` is not one: it opens a new conversation for every CLI,
 *     claude included, its contract ("the agent stopped and started again with the message"), and stays so for agy:
 *     a pin, green today (restart-keeps-agy-other-paths.test.ts).
 * N1. The resumed conversation sends no SessionStart, and its adoption at the first turn resets nothing a
 *     registration resets (sessionPtyId, sessionRegisteredAt, restPending): sessionPtyId still names the old terminal,
 *     and agent-watch never binds a message held for the new one (restart-keeps-agy-hooks.test.ts).
 * N2. A post authenticated with the old token before the rotation, waiting on the process table, finished after the
 *     lift: taken as the new session's (C2; restart-keeps-agy-hooks.test.ts).
 * N3. Tars quits or crashes between the kill and the relaunch, or during R4's wait: the next run resumes the
 *     conversation once (its first start), not also by a restart left half done; and no old agy is left writing it.
 * N4. A stop, a removal, a sleep pass, or update_agent's change of CLI during R4's wait: the stop keeps the
 *     tombstone and nothing is launched; the sleep pass leaves a restarting agent awake; a change of CLI wins (a new
 *     conversation, or the new CLI's own fork). And (the Audit's second reading) the sleep pass refuses a restarting
 *     agent whose old terminal is still ending: never put to sleep then.
 * N5. A third path, a chat's runner (relaunched on the tombstone, chat-runners.ts; restartRunnersOf). Out of reach
 *     for agy today for chats 2 and up: they run only under an orchestrator on the claude binary (offClaudeRefusal,
 *     runsChats), so no such runner is ever agy. If chats open to other CLIs, the runner's relaunch takes the same
 *     lift (C3).
 * N5b. (the Audit's second reading) Main, chat 1, is the exception: its agent is the project's orchestrator, which can
 *     be agy. A stopped agy orchestrator sent to through Main is relaunched on its tombstone as a named resume, which
 *     is a fork, so agy starts a new conversation: its tombstone kept, its posts heard. A start after a stop (C4): it
 *     stays so, never sameSession, whatever the code changes in the provider's fork rule. A pin, green today
 *     (restart-keeps-agy-other-paths.test.ts).
 * N6. agy measured before the stand-in is written, in a signed-in session (BAC-662, the owner's install):
 *     a. whether `--conversation <id>` with another `--model` or mode applies the new values (a settings restart's
 *        reason to exist);
 *     b. whether agy refuses or locks a second process on the same conversation (R4's premise);
 *     c. whether `step_index` goes on or starts again at 0 in the resumed process (a restart at 0 would make two
 *        replies share the cost key `conversation:step`, antigravity.ts, and one hide the other).
 *     The E2E on the VM (red on #871, the mutants "lift removed" and "lift before the old token is dead") waits for
 *     them: its stand-in's `--conversation` must behave as measured.
 * N7. Windows: R4's "the old tree has ended" has no process table there; the terminal's exit is the signal. Ending
 *     the whole tree on each platform is a parity case of its own (the E2E, after N6). The unit test spies on every
 *     reader of the process table (`ps` through child_process, /proc) and asserts none is called on win32.
 * N8. M2 of #871 as an explicit sequence: Restart with no message, nothing for 30 minutes, sleep, a message wakes it,
 *     its posts heard. #871 keeps it awake (agent-sleep.test.ts case 26); once the restart keeps X through C3, the
 *     agent may sleep on X and wake heard. Unit pieces here; the sequence itself is the E2E's, after N6.
 * N9. After the lift, an agent of another project, or of the same one, posting for this agent with its own token:
 *     refused, 403. A regression test (api-who-may-drive-an-agent.test.ts).
 *
 * With the code, not before it (the Audit's second reading, §3 item 5 and §4):
 * - a wiring test: a restart through a stubbed spawn that mints a token, then the tombstone lifted; and its mutant,
 *   "the lift call removed", red. The same-session tests call the lift themselves, and the restart tests stub the
 *   launch: without it, code that never calls the lift would pass them all;
 * - the unit mutants "lift removed" (R1, C1) and "lift before the old token is dead" (R2, C1, R5, R7, N3);
 * - one mutant of its own for each of N4's stop, removal and change of CLI (each ignored during R4's wait): today
 *   they are red by R4's reason, nothing waiting, which proves nothing of the case;
 * - this file stubs core/agent-pty with cliRunningIn alone: if the restart comes to use another of its exports, a
 *   vitest mock error is red for the wrong reason, and the stub grows with the code.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const h = vi.hoisted(() => ({ launches: [] as { agentId: string; options: unknown }[], tableReads: [] as string[] }));

// N7: every way Tars reads the process table (`ps` through child_process, and /proc), recorded, then done as before.
vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>();
  const seen = (cmd: unknown) => { if (cmd === 'ps' || (typeof cmd === 'string' && cmd.endsWith('/ps'))) h.tableReads.push(`ps (${String(cmd)})`); };
  return {
    ...real,
    execFile: ((cmd: string, ...rest: unknown[]) => { seen(cmd); return (real.execFile as (...a: unknown[]) => unknown)(cmd, ...rest); }) as typeof real.execFile,
    execFileSync: ((cmd: string, ...rest: unknown[]) => { seen(cmd); return (real.execFileSync as (...a: unknown[]) => unknown)(cmd, ...rest); }) as typeof real.execFileSync,
    spawn: ((cmd: string, ...rest: unknown[]) => { seen(cmd); return (real.spawn as (...a: unknown[]) => unknown)(cmd, ...rest); }) as typeof real.spawn,
  };
});
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>();
  const seen = (p: unknown) => { if (typeof p === 'string' && p.startsWith('/proc/')) h.tableReads.push(p); };
  return {
    ...real,
    readFileSync: ((p: unknown, ...rest: unknown[]) => { seen(p); return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest); }) as typeof real.readFileSync,
    readdirSync: ((p: unknown, ...rest: unknown[]) => { seen(p); return (real.readdirSync as (...a: unknown[]) => unknown)(p, ...rest); }) as typeof real.readdirSync,
    readlinkSync: ((p: unknown, ...rest: unknown[]) => { seen(p); return (real.readlinkSync as (...a: unknown[]) => unknown)(p, ...rest); }) as typeof real.readlinkSync,
  };
});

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

/**
 * core/same-session.ts, the one lift rule (C3), which does not exist before the code: loaded at run time, so each
 * test that needs it is red on its own, while the regression tests and the claude pin run.
 */
type SameSession = {
  noteSameSessionResume(agentId: string, sessionId: string, oldToken: string | undefined): void;
  liftSameSessionTombstone(agent: AgentStatus): void;
  resetSameSession(): void;
};
const SAME_SESSION = '../../../electron/core/same-session';
let same: SameSession | undefined;
beforeAll(async () => {
  try {
    same = await import(/* @vite-ignore */ SAME_SESSION) as SameSession;
  } catch {
    same = undefined;
  }
});
function S(): SameSession {
  if (!same) throw new Error('core/same-session.ts does not exist yet: the lift rule (C3) is to be written');
  return same;
}
import { mintAgentToken, revokeTerminalToken, isTerminalToken } from '../../../electron/core/agent-tokens';
import { fallAsleep, wakeFromSleep } from '../../../electron/core/agent-asleep';
import { stopAgent } from '../../../electron/core/agent-stop';
import { checkSleep, factsOf, sleepRefusal } from '../../../electron/services/agent-sleep';
import { agents } from '../../../electron/core/agent-manager';
import { ptyProcesses } from '../../../electron/core/pty-manager';
import { noteTurn, liveTaskLedger } from '../../../electron/services/task-ledger';
import { startTaskWatch, stopTaskWatch } from '../../../electron/services/task-watch';
import { emitAgentStatus } from '../../../electron/services/agent-events';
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
  // The terminal's token, as spawnAgentPty mints it.
  const token = mintAgentToken(agent.id);
  return { agent, pty, token };
}

/** agy's transcript of CONV, which resolveResumeSessionId checks before any resume. */
function transcriptOf(id: string): () => void {
  const dir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', id);
  fs.mkdirSync(path.join(dir, '.system_generated', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.system_generated', 'logs', 'transcript.jsonl'), '{}\n');
  return () => fs.rmSync(dir, { recursive: true, force: true });
}

let removeTranscript: () => void = () => {};
beforeEach(() => {
  resetAgentRestarts();
  same?.resetSameSession();
  h.launches.length = 0;
  removeTranscript = transcriptOf(CONV);
});

afterEach(() => {
  vi.useRealTimers();
  removeTranscript();
});

describe('a restart of an agy agent (restartNow)', () => {
  it('R1, R9. continues the same conversation under its own id, not as a fork, once its old terminal has exited', async () => {
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    pty.exit();
    await done;
    expect(h.launches).toEqual([{ agentId: agent.id, options: { resumeSessionId: CONV, sameSession: true } }]);
    expect(agent.lastKilledSessionId, 'the tombstone stays until the new terminal\'s token is minted (C1)').toBe(CONV);
  });

  it('R4. launches nothing while the old terminal runs', async () => {
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(pty.killed).toBeGreaterThan(0);
    expect(h.launches).toEqual([]);
    pty.exit();
    await done;
    expect(h.launches).toHaveLength(1);
  });

  it('R4. does not wait for good on an old terminal that never exits: its tree is ended harder, then it launches', async () => {
    vi.useFakeTimers();
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.launches).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
    expect(pty.killed, 'ended again, harder, before the launch').toBeGreaterThan(1);
    expect(h.launches).toHaveLength(1);
  });

  it('R5. a second restart during the first is refused, and the conversation is continued once (regression)', async () => {
    const { agent, pty } = agentOn('antigravity');
    const first = restartAgent(agent.id);
    const second = await restartAgent(agent.id);
    expect(second.success).toBe(false);
    pty.exit();
    await first;
    expect(h.launches).toHaveLength(1);
  });

  it('R7. with no transcript, no same session is asked for, and the tombstone stays (regression: so today)', async () => {
    removeTranscript();
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    pty.exit();
    await done;
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0].options).not.toMatchObject({ sameSession: true });
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('N7. on Windows, the old terminal\'s exit is the signal: no process table is read', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      const { agent, pty } = agentOn('antigravity');
      h.tableReads.length = 0;
      const done = restartAgent(agent.id);
      await new Promise((r) => setTimeout(r, 20));
      expect(h.launches).toEqual([]);
      pty.exit();
      await done;
      expect(h.launches).toEqual([{ agentId: agent.id, options: { resumeSessionId: CONV, sameSession: true } }]);
      // The Audit's second reading, §3 item 4: what tells this case from the macOS one.
      expect(h.tableReads, 'a process table read on Windows, where there is none').toEqual([]);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

describe('what happens during R4\'s wait (N4)', () => {
  it('a stop: nothing is launched once the old terminal exits, and the tombstone stays', async () => {
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    await new Promise((r) => setTimeout(r, 20));
    await stopAgent(agent, { by: 'the owner', reason: 'stopped during a restart' }, { save: () => {}, announce: () => {} });
    pty.exit();
    await done;
    expect(h.launches).toEqual([]);
    expect(agent.lastKilledSessionId).toBe(CONV);
    expect(agent.status).toBe('stopped');
  });

  it('a removal: nothing is launched', async () => {
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    await new Promise((r) => setTimeout(r, 20));
    agents.delete(agent.id);
    pty.exit();
    await done;
    expect(h.launches).toEqual([]);
  });

  it('a sleep pass: a restarting agent, its old terminal still ending, is refused and never put to sleep then', async () => {
    const { agent, pty } = agentOn('antigravity');
    // At rest for hours, its conversation on disk: everything else would let it sleep.
    const long = new Date(Date.now() - 3 * 3_600_000).toISOString();
    Object.assign(agent, { statusSince: long, lastTurnStartedAt: long, workHandedAt: long });
    const done = restartAgent(agent.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(sleepRefusal(factsOf(agent, [], Date.now()))).not.toBeNull();
    await checkSleep(Date.now(), { procs: async () => [] });
    expect(agent.status).not.toBe('asleep');
    pty.exit();
    await done;
    expect(agent.status).not.toBe('asleep');
  });

  it('a change of CLI wins: the new CLI\'s own fork, never agy\'s same session', async () => {
    const { agent, pty } = agentOn('antigravity');
    const done = restartAgent(agent.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.launches, 'launched before the old terminal exited').toEqual([]);
    agent.provider = 'claude';
    pty.exit();
    await done;
    expect(h.launches).toHaveLength(1);
    expect(h.launches[0].options).not.toMatchObject({ sameSession: true });
  });
});

describe('the lift of a tombstone on a session continued under its own id (C1, C3)', () => {
  function restarted(): AgentStatus {
    const agent = { id: `ag-${Math.random().toString(16).slice(2, 8)}`, provider: 'antigravity', lastKilledSessionId: CONV, resumableSessionId: CONV } as unknown as AgentStatus;
    agents.set(agent.id, agent);
    return agent;
  }

  it('R1. is lifted once the new terminal\'s token replaced the old one', () => {
    const agent = restarted();
    const old = mintAgentToken(agent.id);
    S().noteSameSessionResume(agent.id, CONV, old);
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBeUndefined();
  });

  it('R2, C1. stays while the old terminal\'s token lives, whatever the time', () => {
    vi.useFakeTimers();
    const agent = restarted();
    const old = mintAgentToken(agent.id);
    S().noteSameSessionResume(agent.id, CONV, old);
    vi.advanceTimersByTime(10 * 60_000);
    S().liftSameSessionTombstone(agent);
    expect(isTerminalToken(old)).toBe(true);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('C1. is lifted once the old terminal\'s token was revoked at its exit', () => {
    const agent = restarted();
    const old = mintAgentToken(agent.id);
    S().noteSameSessionResume(agent.id, CONV, old);
    revokeTerminalToken(agent.id, old);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBeUndefined();
  });

  it('R2. stays when no restart continued that session under its id', () => {
    const agent = restarted();
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('R5. stays when the restart noted another session', () => {
    const agent = restarted();
    const old = mintAgentToken(agent.id);
    S().noteSameSessionResume(agent.id, OTHER, old);
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('R7. stays when the launch began a new conversation (no transcript to continue)', () => {
    const agent = { ...restarted(), resumableSessionId: OTHER } as AgentStatus;
    const old = mintAgentToken(agent.id);
    S().noteSameSessionResume(agent.id, CONV, old);
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('R5. is spent once: a later launch lifts nothing', () => {
    const agent = restarted();
    const old = mintAgentToken(agent.id);
    S().noteSameSessionResume(agent.id, CONV, old);
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    agent.lastKilledSessionId = CONV;
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it('C3. the wake lifts by the same rule: not while the terminal it slept in still holds a live token', () => {
    const agent = { ...restarted(), status: 'idle', currentSessionId: CONV, lastKilledSessionId: undefined } as unknown as AgentStatus;
    agents.set(agent.id, agent);
    const slept = mintAgentToken(agent.id);
    fallAsleep(agent, undefined, Date.now());
    wakeFromSleep(agent);
    expect(isTerminalToken(slept)).toBe(true);
    expect(agent.lastKilledSessionId, 'lifted while the slept-in terminal\'s token lives').toBe(CONV);
    // Its terminal ended, then the new one minted: lifted.
    revokeTerminalToken(agent.id, slept);
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBeUndefined();
  });

  it('N3. a note is in memory only: in a new run of Tars nothing is lifted by a restart left half done', () => {
    const agent = restarted();
    const old = mintAgentToken(agent.id);
    S().noteSameSessionResume(agent.id, CONV, old);
    S().resetSameSession();
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });

  it.todo('N3. after a crash, an old agy still writing the conversation is ended before the first start resumes it (waits N6 b: does agy lock a second process?)');
});

describe('the CLIs that fork keep their fork and their tombstone (R8, C4)', () => {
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

  it('qwen-code: the same', async () => {
    const { agent } = agentOn('qwen-code');
    await restartAgent(agent.id);
    expect(h.launches).toEqual([{ agentId: agent.id, options: { resumeSessionId: CONV } }]);
  });

  it('a stop keeps its tombstone for every CLI, agy included', async () => {
    const { agent, token } = agentOn('antigravity', 'running');
    await stopAgent(agent, { by: 'the owner', reason: 'stopped' }, { save: () => {}, announce: () => {} });
    revokeTerminalToken(agent.id, token);
    mintAgentToken(agent.id);
    S().liftSameSessionTombstone(agent);
    expect(agent.lastKilledSessionId).toBe(CONV);
  });
});

describe('a restart during a turn (R6): as for claude, pinned on claude first', () => {
  let ledgerDir = '';
  beforeEach(() => {
    ledgerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-r6-'));
    startTaskWatch(path.join(ledgerDir, 'l.jsonl'), path.join(ledgerDir, 't.jsonl'), path.join(ledgerDir, 'r.jsonl'));
  });
  afterEach(() => {
    stopTaskWatch();
    fs.rmSync(ledgerDir, { recursive: true, force: true });
  });

  async function cutTurn(provider: string) {
    const { agent, pty } = agentOn(provider, 'running');
    emitAgentStatus(agent.id);
    const id = noteTurn(agent, { sessionId: CONV, text: 'TASK-R6 review it' })!;
    const done = restartAgent(agent.id);
    pty.exit();
    await done;
    const afterRestart = liveTaskLedger()!.task(id)!.outcome;
    // The new session's first rest.
    agent.status = 'idle';
    emitAgentStatus(agent.id);
    await new Promise((r) => setTimeout(r, 50));
    return { afterRestart, afterRest: liveTaskLedger()!.task(id)!.outcome };
  }

  it('claude (the pin, measured at 70d082a23b): the cut task stays open through the restart, completed at the new session\'s first rest', async () => {
    expect(await cutTurn('claude')).toEqual({ afterRestart: 'running', afterRest: 'completed' });
  });

  it('agy: the same', async () => {
    expect(await cutTurn('antigravity')).toEqual({ afterRestart: 'running', afterRest: 'completed' });
  });
});

describe('waiting for the measurements of a signed-in agy (N6, BAC-662)', () => {
  it.todo('N6 a. --conversation with another --model or mode applies them: else a settings restart cannot keep the conversation');
  it.todo('N6 b. a second agy on the same conversation is refused or locked: R4\'s premise, and N3\'s crash case');
  it.todo('N6 c. step_index after a resume: goes on, or the cost key conversation:step is made unique another way');
  it.todo('N7, N8. the E2E on the VM: Restart, sleep, wake, posts heard, the old tree ended on each platform; red on #871, the mutants "lift removed" and "lift before the old token is dead" killed');
  it.todo('N5. if chats open to CLIs other than claude, a runner relaunched on its tombstone takes the same lift');
  it.todo('with the code: a restart through a stubbed spawn that mints a token, then the tombstone lifted; its mutant "the lift call removed" red');
  it.todo('with the code: N4\'s stop, removal and change of CLI each red under its own mutant (ignored during R4\'s wait)');
});
