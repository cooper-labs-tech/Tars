import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createLoadEngine, loadPreamble, type LoadEngineDeps, type LoadRunPlan } from '../../../electron/services/load-engine';
import type { LoadTask } from '../../../electron/services/load-pool';
import type { StepResult } from '../../../electron/services/load-steps';

/**
 * The load window's engine (trace feature C3, part 2, 27/11): the approved run's arrivals at their time, each admitted
 * or blocked, a worktree and a fresh session of a load agent per admitted arrival, its end, and its cleanup.
 *
 * How it fails, written before the code:
 *  E1. An arrival starts before its time or not at it; one that cannot start waits and starts later (queued), or is
 *      not recorded; its reason is not the frames' (`max_concurrent`: the run's open sessions at max_concurrent;
 *      `no_harness`: no load agent of its project free and running a harness the task and the grant accept;
 *      `busy_cap`: the busy cap's seam refuses).
 *  E2. The worktree: not at the task's base_commit, not on `load/<run>/<task>-<n>`, outside the project's
 *      `.worktrees`, made before the private state names it (a crash in between leaves one nothing knows of), or left
 *      behind with its branch after the session ends.
 *  E3. The session: not the load agent's own, not in the worktree, a resumed conversation instead of a fresh one,
 *      without the preamble (no push, no pull request, no deploy, no migration, no production) or the task's prompt;
 *      the agent not handed back (its worktree kept) after.
 *  E4. The end: the session's turn ends (the agent rests after running) and nothing ends it, or its cap passes and it
 *      runs on (it must be stopped, `at_cap`); a stop of the run leaves sessions running or worktrees behind.
 *  E5. A run that is no longer running (stopped, ended) still starts arrivals.
 *  E6. After a crash or a quit: worktrees the private state names are not removed, or one the run's log names (any
 *      agent can write it) is; a run without a stop runs on, when Tars cannot know what its sessions did ("Tars
 *      restarted during the window", its reason `restarted`: the back office's own code for it, part 4).
 *  E7. A worktree path the guard refuses still reaches git.
 *  E8. (Found by the E2E's first runs, written before its fix.) Two arrivals due at once (the agents' creation took
 *      longer than their gap) are both admitted past max_concurrent, or take one agent, the second's admission running
 *      while the first waits on git: an admitted arrival must hold its place and its agent before anything awaits.
 *  E9. (The Audit's Infos on #685 at d43af8072, written before their code.) The log under ~/.tars, which any agent
 *      can write, decides something or is what the card shows: an edited log admits an arrival past max_concurrent,
 *      ends a session, or changes the progress. The engine holds the progress itself (its arrivals and the agents
 *      that run them), kept privately for after a restart, where the session a restart cut reads `stopped`.
 *  E10. (The no-memory rule, written before its code.) The agent's preparation for the session (its worktree set, its
 *      TMPDIR emptied: load-handlers.ts) fails, and the session starts anyway on what an earlier one left, or the
 *      arrival stays open for ever, its place held and its worktree kept.
 *  E11. (The Audit's M1 at 51a8a21f8, written before its fix.) A load agent runs where its fleet record says, never
 *      checked against the grant: one whose endpoint was cleared (its CLI then runs on the owner's own account) or
 *      set to another endpoint or model is picked; or one that matched when admitted is launched after its record
 *      moved. Only an agent on the grant's endpoint and model, read from the private grant at admission and again at
 *      launch, runs a task; otherwise the arrival is blocked `no_harness`, or ends in error before any session.
 *  E12. (The Audit's Info at 51a8a21f8, written before its fix.) Cleanup follows a link planted in place of a
 *      worktree: `git worktree remove --force` on a path that is now a link to another worktree of the repository
 *      removes that one. A link is removed as a link, never handed to git.
 * Part 3 (setup, test, tags, stops), written before the code:
 *  E13. The setup: its lines run out of order, outside the worktree, after the session started, without the heavy-run
 *      slot, or past their 10-minute cap; a line that fails or reaches its cap lets the task go on (a session starts),
 *      runs the lines after it, keeps the slot, or leaves its worktree; the record does not say which line and why.
 *  E14. `heavy_slot`: a task with setup lines whose slot is not free when it arrives waits for it (queued), or makes a
 *      worktree first; a task without setup lines asks for the slot when it arrives.
 *  E15. The test: it runs before the session ends, without the slot, or past the task's cap without its tree killed;
 *      the time it waited for the slot is counted in the session's; a slot not free within the cap is a failure, or
 *      stops the window (the next arrival does not start); passed, failed, at its cap, not run (none, heavy_slot, a
 *      stop) are not told apart; the diff stat counts the setup's files, or what the test wrote.
 *      (QA's gate at 2b1d60d1e, a case added after the code, which already met it, and shown to bite on QA's mutant
 *      that gives the lease back only when the wait was not stopped.) A stop while the test waits for the slot, the
 *      slot granting its lease once the stop came, keeps that lease: the machine's heavy-run slot stays held, for
 *      every project's runs, until Tars quits.
 *  E16. The trace: the session's trace is not tagged `load:<run>` with its task, arrival, split, train_ok, diff stat
 *      and test result, or the tags are written before the test ended.
 *  E17. The disk floor: under it the window goes on, or stops without its reason, or leaves a session, a setup or a
 *      test running, or a worktree behind.
 *  E18. The window's end by time stops a running session (it keeps its cap) or its test, or starts an arrival after it.
 *  E19. (The Audit's I-1 on #697, carried into #705, written before the code.) The arrival's home, which its steps and
 *      session take as HOME instead of the owner's (load-session.ts): not made before its setup, or made inside its
 *      worktree (its files would count as the session's), or not fresh (an earlier arrival's left in it); not handed
 *      to each step; a link the session puts in its place followed by the test after it, or by the cleanup; left
 *      behind when its worktree goes, after a restart too.
 * A window's end (the orchestrator's decision of 01/12, API.md § 9.5 "When a window ends" and the Audit's #715 I-3,
 * written before the code):
 *  E21. The window cannot tell whether its run still has anything under way (a setup, a session, a test), so it posts
 *      its end while one runs, or never.
 *  E22. Something of a window runs past its bound, `endsAt` + 12 minutes + 3 times the longest `time_cap_min` of its
 *      tasks (the setup's 10 minutes and the work before its clock, then the session, the test's wait for the slot and
 *      the test, each within that cap): a step that outlives its own cap (a sleep, a step that ignores its kill) must
 *      be stopped there, and nothing before it.
 *  E27. (The Audit's I-1 on #737, decided: refuse; written before the code.) A codex load task whose worktree holds a
 *      `.codex/config.toml` (load-session.ts projectConfigLeft) starts a session, with or without `instruction_files`:
 *      it must end in error before its setup, the file named, no step and no session; and one the setup wrote there is
 *      found at launch the same way.
 *  E25. (The sandbox plan's C2, § 4, written before the code: Tars's own git on a load worktree.) Tars's git follows
 *      the `.git` the session can rewrite (it is in the worktree), so:
 *      - its `git add -A` stages the setup's files in the worktree's own index, so the session's `git status` shows
 *        them staged as if they were its own (it must use a throwaway index of Tars's, and name the git dir it
 *        recorded at `worktree add` and the work tree);
 *      - a `.git` rewritten to `gitdir: <project>/.git` has Tars stage a file the session planted in the main
 *        checkout's index (a write out, measured);
 *      - a `.git` made a repository whose `core.worktree` is a folder the session cannot read has Tars copy that
 *        folder's file into a blob the session can read (a read out, measured);
 *      - its admin folder's `commondir` or `gitdir` rewritten is followed;
 *      - a tampered worktree is diffed or tested at all, its end not saying it was tampered, or is left on disk
 *        because git refuses to remove it.
 *  E24. (The outside project's request of 01/12, written before the code.) A task with `instruction_files: false` has
 *      its agent prepared with its instruction files on, or a session starts while a file the option cannot switch off
 *      is there (load-session.ts instructionFilesLeft: the owner's codex AGENTS.md, a repository's .qwen/rules): found
 *      before the setup, a step still runs; written during the setup, the session still starts; or the arrival's end
 *      does not name the file. A task without the option is checked at all, or prepared with them off. (QA's gate at
 *      b854cada5, after the code, which already met it:) or a lookup that fails lets the session start (fails open).
 *  E23. (The outside project's request of 01/12, written before the code: no text written by Claude in what it trains
 *      on.) A task's own `preamble` is not what its session is sent first: Tars's own is, or the two are joined, or an
 *      empty one still sends Tars's. With a preamble: it, a blank line, the prompt, byte for byte; with an empty one:
 *      the prompt alone; with none: Tars's own, as before.
 *  E20. (#715's contract, API.md § 5, and the Audit's L1 on #705, written before the code.) A load window's session goes
 *      up as the owner's own traffic: its trace is not marked, when its session starts, with the proposal's id and the
 *      task's (`trigger: "load"`, `loadProposalId`, `loadTaskId` in its upload's `start`).
 *  E26. (The sandbox plan's C4, written before the code.) An arrival reaches the network around Tars's egress proxy, or
 *      through one that lets another task's hosts through: none is started for it with its own task's `network` list
 *      (an empty one for a task with none), its port is not given to each of its steps and to its session's agent
 *      (prepare), or it is left open once the arrival ended (its test included), or ended before its session. A proxy
 *      that does not start lets the arrival run without one: it must end in error, nothing run.
 *  E28. (The sandbox plan's C1 and gap 3 on #733, written before the code.) The sandbox of an arrival's steps and
 *      session reads its project's `.git` from what the worktree's `.git` says, which the session or a setup line can
 *      rewrite: each step and the agent's preparation must name the admin folder and the common dir Tars recorded at
 *      `worktree add`, and the arrival's branch, whatever the worktree's `.git` says later.
 *  E29. (The sandbox plan's C5, written before the code.) A step its sandbox refuses (no sandbox on this machine) is
 *      read as a step that ran, or leaves its arrival open: a setup line refused ends the arrival in error, saying it
 *      could not start in its sandbox, and no session starts; a test refused is not run (`no_sandbox`).
 *  E30. (The arrival's gate, services/load-gate.ts, written before the code.) An arrival's session reaches Tars around
 *      its gate: none is started for the arrival's own agent, its port is not given to the agent (prepare), or it is
 *      left open once the arrival ended. A gate that does not start lets the session run without one: the arrival
 *      must end in error, nothing run. Its steps hold no token and get no gate.
 */

let dir: string;
let project: string;
let head: string;
let stateFile: string;
/** Whether a git call is `worktree add`, wherever its global options put it (`-c worktree.useRelativePaths=false`). */
const isWorktreeAdd = (args: string[]) => { const at = args.indexOf('worktree'); return at >= 0 && args[at + 1] === 'add'; };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
  cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' },
}).trim();

/** A clock and timers the test runs by hand. */
function clock(start: number) {
  let now = start;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + Math.max(0, ms), fn }); return id; },
    clearTimer: (id: unknown) => { timers.delete(id as number); },
    /** Runs every timer due by `to`, in time order, the clock moving with them. */
    async advance(to: number) {
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= to).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));
      }
      now = to;
      // What a status change started (an end, its cleanup) runs out before the test reads.
      for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
    },
  };
}

const RUN = '20261127-140000-a1b2';
const T0 = Date.parse('2026-11-27T14:00:00Z');
const task = (over: Partial<LoadTask> = {}): LoadTask => ({
  line: 1, task_id: 'fix-retry', project, repo: null, base_commit: head, prompt: 'Fix the retry header.', language: null, setup: [],
  test_cmd: null, time_cap_min: 10, expected_tools: [], harnesses: null, weight: 1, max_runs: 3, split: 'train', train_ok: true, source: null, licence: null,
  ...over,
} as LoadTask);

interface Fakes {
  agents: Array<{ id: string; name: string; projectPath: string; provider: string; status: string; worktreePath?: string; endpointId?: string | null; model?: string | null }>;
  /** The project's grant, as the private file has it: where its load agents run. */
  grant: { endpointId: string | null; model: string | null } | undefined;
  /** The heavy-run slot: free now or not, and how long a wait for it lasts (within its limit) when it is granted. */
  slot: { free: boolean; waitMs?: number };
  leases: { taken: number; released: number };
  steps: Array<{ command: string; cwd: string; capMs: number }>;
  /** The home each step was given (E19). */
  stepHomes: string[];
  /** Each session's trace as marked at its start (E20). */
  starts: Array<{ traceId: string; proposalId: string; taskId: string }>;
  /** Each egress proxy started, with its list, its port, and whether it was closed (E26); the port each step got. */
  egress: Array<{ allow: string[]; port: number; closed: boolean }>;
  stepPorts: Array<number | undefined>;
  /** Each gate started, for which agent, its port, and whether it was closed (E30). */
  gates: Array<{ agentId: string; port: number; closed: boolean }>;
  /** What happened in what order (E26). */
  events: string[];
  /** How each step ends (a setup line or a test_cmd), and what it does in its folder. */
  step: (o: { command: string; cwd: string; capMs: number; signal: AbortSignal }) => Promise<StepResult>;
  disk: number | null;
  tags: Array<{ traceId: string; load: Record<string, unknown> }>;
  launches: Array<{ agentId: string; prompt: string; resume: unknown; cwd?: string }>;
  stops: string[];
  log: Array<Record<string, unknown>>;
  running: boolean;
  cap: { ok: boolean; reason?: string };
  listeners: Array<(id: string) => void>;
}
let f: Fakes;
let c: ReturnType<typeof clock>;

function plan(tasks: LoadTask[], planned: Array<{ n: number; taskId: string; offsetMs: number }>, maxConcurrent = 2): LoadRunPlan {
  return {
    runId: RUN, proposalId: 'prop-1', endsAt: T0 + 60 * 60_000, window: { max_concurrent: maxConcurrent }, tasks,
    planned: planned.map(p => ({ n: p.n, taskId: p.taskId, plannedAt: T0 + p.offsetMs })),
  };
}

function deps(p: LoadRunPlan, over: Partial<LoadEngineDeps> = {}): LoadEngineDeps {
  return {
    now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, stateFile,
    plan: (runId) => (runId === RUN ? p : undefined),
    isRunning: () => f.running,
    endRun: (_runId, stop) => { f.running = false; f.log.push({ stop }); },
    grantHarnesses: () => ['codex', 'qwen-code'],
    grantTarget: () => f.grant,
    loadAgents: () => f.agents,
    busyCap: () => f.cap,
    // Tars's git as safe-git runs it: the environment a call adds (a throwaway GIT_INDEX_FILE) goes with it (E25).
    git: async (cwd, args, o) => execFileSync('git', args, {
      cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', ...(o?.env ?? {}) },
    }).trim(),
    prepare: (agentId, worktreePath) => { f.agents.find(a => a.id === agentId)!.worktreePath = worktreePath; },
    release: (agentId) => { delete f.agents.find(a => a.id === agentId)!.worktreePath; },
    configLeft: () => [],
    launch: async (agentId, prompt, resumeSessionId) => {
      const a = f.agents.find(x => x.id === agentId)!;
      f.launches.push({ agentId, prompt, resume: resumeSessionId, cwd: a.worktreePath });
      return { ok: true };
    },
    stopSession: async (agentId) => { f.stops.push(agentId); f.agents.find(a => a.id === agentId)!.status = 'stopped'; },
    statusOf: (agentId) => f.agents.find(a => a.id === agentId)?.status,
    onStatus: (fn) => { f.listeners.push(fn); return () => {}; },
    logArrival: (_runId, a) => { f.log.push({ ...a }); },
    minuteMs: 60_000,
    slot: {
      takeNow: async () => (f.slot.free ? lease() : undefined),
      takeWithin: async (_ask, ms, signal) => {
        if (signal.aborted) return { waitedMs: 0 };
        return f.slot.free ? { lease: lease(), waitedMs: f.slot.waitMs ?? 0 } : { waitedMs: ms };
      },
    },
    runStep: async (o) => {
      f.steps.push({ command: o.command, cwd: o.cwd, capMs: o.capMs }); f.stepHomes.push((o as { home?: string }).home ?? 'none');
      f.stepPorts.push((o as { egressPort?: number }).egressPort); f.events.push(`step ${o.command}`);
      return f.step(o);
    },
    startEgress: async (allow: string[]) => {
      const e = { allow, port: 41000 + f.egress.length, closed: false };
      f.egress.push(e);
      f.events.push(`egress ${e.port} open`);
      return { port: e.port, close: () => { e.closed = true; f.events.push(`egress ${e.port} closed`); } };
    },
    startGate: async (agentId: string) => {
      const g = { agentId, port: 42000 + f.gates.length, closed: false };
      f.gates.push(g);
      return { port: g.port, close: () => { g.closed = true; } };
    },
    freeDiskGb: () => f.disk,
    diskFloorGb: () => 15,
    traceOf: (agentId) => `tr-${agentId}`,
    tagTrace: (traceId, load) => { f.tags.push({ traceId, load }); },
    markLoadStart: (traceId: string, mark: { proposalId: string; taskId: string }) => { f.starts.push({ traceId, ...mark }); },
    ...over,
  };
}
const lease = () => { f.leases.taken++; let back = false; return { release: () => { if (!back) { back = true; f.leases.released++; } } }; };
const ok = (exitCode = 0): StepResult => ({ exitCode, atCap: false, aborted: false, durationMs: 5 });
const setStatus = (id: string, status: string) => { f.agents.find(a => a.id === id)!.status = status; for (const l of f.listeners) l(id); };
const worktrees = () => git(project, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9)).filter(p => p !== fs.realpathSync(project) && p !== project);
const branches = () => git(project, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/load').split('\n').filter(Boolean);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-engine-'));
  project = path.join(dir, 'atlas');
  fs.mkdirSync(project);
  git(project, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'README.md'), 'first\n');
  git(project, 'add', 'README.md');
  git(project, 'commit', '-q', '-m', 'first');
  head = git(project, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(project, 'README.md'), 'second\n');
  git(project, 'commit', '-q', '-am', 'second');
  stateFile = path.join(dir, 'private', 'load-run-state.json');
  c = clock(T0);
  f = {
    agents: [
      { id: 'a1', name: 'Load 1', projectPath: project, provider: 'codex', status: 'idle', endpointId: 'ep-0a0b0c', model: 'open-coder-1' },
      { id: 'a2', name: 'Load 2', projectPath: project, provider: 'qwen-code', status: 'idle', endpointId: 'ep-0a0b0c', model: 'open-coder-1' },
    ],
    grant: { endpointId: 'ep-0a0b0c', model: 'open-coder-1' },
    slot: { free: true }, leases: { taken: 0, released: 0 }, steps: [], stepHomes: [], starts: [], egress: [], stepPorts: [], gates: [], events: [], step: async () => ok(), disk: 200, tags: [],
    launches: [], stops: [], log: [], running: true, cap: { ok: true }, listeners: [],
  };
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('arrivals', () => {
  it('E1 and E5: each at its time; blocked ones recorded with the frames\' reason and dropped, never started later', async () => {
    const p = plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 1000 }, { n: 3, taskId: 'fix-retry', offsetMs: 2000 }], 1);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.launches).toHaveLength(1);
    await c.advance(T0 + 1000);
    expect(f.log.find(x => x.n === 2)).toMatchObject({ blocked: 'max_concurrent', actualAt: T0 + 1000 });
    // The first ends; the blocked one is never started after.
    setStatus('a1', 'running');
    setStatus('a1', 'waiting');
    await c.advance(T0 + 1500);
    expect(f.launches).toHaveLength(1);
    // No free agent with a harness the task takes: no_harness. A busy cap refusing: busy_cap.
    f.cap = { ok: false, reason: 'the project is at its busy cap' };
    await c.advance(T0 + 2000);
    expect(f.log.find(x => x.n === 3)).toMatchObject({ blocked: 'busy_cap', blockedDetail: 'the project is at its busy cap' });
    // A stopped run starts nothing more, whatever else would let it (found by the mutation bench: the busy cap still
    // refusing here hid the check).
    f.cap = { ok: true };
    f.running = false;
    const e2 = createLoadEngine(deps(plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 3000 }])));
    e2.start(RUN);
    await c.advance(T0 + 4000);
    expect(f.launches).toHaveLength(1);
  });

  it('E1: no load agent of the project running a harness the task and the grant accept is no_harness', async () => {
    const p = plan([task({ harnesses: ['pi'] }), task({ line: 2, task_id: 'two', harnesses: ['codex'] })],
      [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'two', offsetMs: 10 }, { n: 3, taskId: 'two', offsetMs: 20 }], 3);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0 + 30);
    expect(f.log.find(x => x.n === 1)).toMatchObject({ blocked: 'no_harness' });
    expect(f.log.find(x => x.n === 2)).toMatchObject({ agentId: 'a1', harness: 'codex' });
    // a1 is busy, a2 runs qwen-code, which the task does not take.
    expect(f.log.find(x => x.n === 3)).toMatchObject({ blocked: 'no_harness' });
  });
});

describe('two arrivals due at once', () => {
  it('E8: the first holds its place and its agent before it awaits anything; the second is blocked, max_concurrent', async () => {
    const p = plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 0 }], 1);
    const due: Array<() => void> = [];
    const e = createLoadEngine(deps(p, { setTimer: (fn) => { due.push(fn); return due.length; } }));
    e.start(RUN);
    // Both fire in one go, as overdue timers do, nothing awaited between them.
    for (const fn of due) fn();
    await c.advance(T0);
    expect(f.launches).toHaveLength(1);
    expect(f.log.find(x => x.n === 2)).toMatchObject({ blocked: 'max_concurrent' });
  });
});

describe('a session', () => {
  it('E2 to E4: a worktree at base_commit on its branch, named privately first; a fresh session with the preamble; cleaned at its end', async () => {
    const p = plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    let stateWhenGitRan: unknown;
    const e = createLoadEngine(deps(p, {
      git: async (cwd, args) => {
        if (isWorktreeAdd(args)) stateWhenGitRan = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        return git(cwd, ...args);
      },
    }));
    e.start(RUN);
    await c.advance(T0);
    const where = path.join(project, '.worktrees', 'load', RUN, 'fix-retry-1');
    expect(worktrees().map(w => fs.realpathSync(w))).toEqual([fs.realpathSync(where)]);
    expect(git(where, 'rev-parse', 'HEAD')).toBe(head);
    expect(branches()).toEqual([`load/${RUN}/fix-retry-1`]);
    expect(stateWhenGitRan).toMatchObject({ worktrees: [{ runId: RUN, n: 1, project, path: where, branch: `load/${RUN}/fix-retry-1`, agentId: 'a1' }] });
    expect(f.launches).toEqual([{ agentId: 'a1', prompt: expect.stringContaining('Fix the retry header.'), resume: null, cwd: where }]);
    expect(f.launches[0].prompt).toMatch(/no push/i);
    expect(f.launches[0].prompt).toMatch(/production/i);
    // Its turn ends: done, the session stopped, the agent handed back, the worktree and its branch gone, nothing named.
    setStatus('a1', 'running');
    setStatus('a1', 'waiting');
    await c.advance(T0 + 10);
    expect(f.log.find(x => x.n === 1 && x.end)).toMatchObject({ end: 'done', endedAt: T0 });
    expect(f.stops).toEqual(['a1']);
    expect(f.agents[0].worktreePath).toBeUndefined();
    expect(worktrees()).toEqual([]);
    expect(branches()).toEqual([]);
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).worktrees).toEqual([]);
  });

  it('E4: at its cap it is stopped, at_cap; a stop of the run ends every open session, stopped, and cleans', async () => {
    const p = plan([task({ time_cap_min: 10 })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 60_000 }]);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0 + 60_000);
    setStatus('a1', 'running');
    await c.advance(T0 + 10 * 60_000);
    expect(f.log.find(x => x.n === 1 && x.end)).toMatchObject({ end: 'at_cap' });
    expect(f.stops).toContain('a1');
    expect(f.log.find(x => x.n === 2)).toMatchObject({ agentId: 'a2' });
    await e.stop(RUN);
    expect(f.log.find(x => x.n === 2 && x.end)).toMatchObject({ end: 'stopped' });
    expect(f.stops).toContain('a2');
    expect(worktrees()).toEqual([]);
    expect(branches()).toEqual([]);
  });

  it('E7: a worktree the guard refuses never reaches git; the arrival ends in error', async () => {
    const calls: string[][] = [];
    const p = plan([task({ project: path.join(dir, 'gone') })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.agents[0].projectPath = path.join(dir, 'gone');
    const e = createLoadEngine(deps(p, { git: async (cwd, args) => { calls.push(args); return git(cwd, ...args); } }));
    e.start(RUN);
    await c.advance(T0);
    expect(f.log.find(x => x.n === 1)).toMatchObject({ end: 'error' });
    expect(calls.filter(a => a.includes('worktree'))).toEqual([]);
    expect(f.launches).toEqual([]);
  });

  it('E10: a preparation that fails starts no session; the arrival ends in error, its worktree removed, its place freed', async () => {
    const p = plan([task()], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 60_000 }]);
    let fails = true;
    const e = createLoadEngine(deps(p, { prepare: (agentId, worktreePath) => {
      if (fails) throw new Error('the TMPDIR could not be emptied');
      f.agents.find(a => a.id === agentId)!.worktreePath = worktreePath;
    } }));
    e.start(RUN);
    await c.advance(T0);
    expect(f.launches).toEqual([]);
    // Each write of the arrival is logged: its last says how it ended.
    await vi.waitFor(() => expect(f.log.filter(x => x.n === 1).at(-1)).toMatchObject({ end: 'error' }));
    expect(fs.existsSync(path.join(project, '.worktrees', 'load', RUN, 'fix-retry-1'))).toBe(false);
    // Its place is free: the next arrival starts.
    fails = false;
    await c.advance(T0 + 60_000);
    await vi.waitFor(() => expect(f.launches).toHaveLength(1));
  });

  it('E11: a load agent off the grant\'s endpoint or model is never picked; with none on it, no_harness', async () => {
    const p = plan([task()], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    // Its endpoint cleared (update_agent with endpointId null, or agents.json edited): its CLI would run on the owner's account.
    f.agents[0].endpointId = null;
    // Moved to another model of the endpoint.
    f.agents[1].model = 'another-model';
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.launches).toEqual([]);
    expect(f.log.find(x => x.n === 1)).toMatchObject({ blocked: 'no_harness' });
    expect(worktrees()).toEqual([]);
  });

  it('E11: the one on the grant\'s endpoint and model runs the task; none runs without a grant', async () => {
    f.agents[0].endpointId = 'ep-ffffff';
    const p = plan([task()], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 60_000 }]);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.launches.map(l => l.agentId)).toEqual(['a2']);
    setStatus('a2', 'running');
    setStatus('a2', 'idle');
    await c.advance(T0 + 1000);
    // The grant withdrawn: no agent runs where the owner allowed nothing.
    f.grant = undefined;
    await c.advance(T0 + 60_000);
    expect(f.launches.map(l => l.agentId)).toEqual(['a2']);
    expect(f.log.filter(x => x.n === 2).at(-1)).toMatchObject({ blocked: 'no_harness' });
  });

  it('E11: an agent whose record moves after its admission is never launched; the arrival ends in error and is cleaned', async () => {
    const p = plan([task()], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p, {
      git: async (cwd, args) => {
        const out = git(cwd, ...args);
        // While git makes the worktree, the record moves (agents.json, or the window's own edit).
        if (isWorktreeAdd(args)) { f.agents[0].endpointId = null; f.agents[1].endpointId = null; }
        return out;
      },
    }));
    e.start(RUN);
    await c.advance(T0);
    expect(f.launches).toEqual([]);
    await vi.waitFor(() => expect(f.log.filter(x => x.n === 1).at(-1)).toMatchObject({ end: 'error' }));
    expect(worktrees()).toEqual([]);
    expect(branches()).toEqual([]);
  });

  it('E12: a link planted in place of the worktree is removed as a link; the worktree it points at stays', async () => {
    const p = plan([task()], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    const where = path.join(project, '.worktrees', 'load', RUN, 'fix-retry-1');
    expect(fs.existsSync(where)).toBe(true);
    // Another worktree of the repository, the owner's.
    const keep = path.join(dir, 'keep');
    git(project, 'worktree', 'add', '-q', '-b', 'keep-branch', keep);
    fs.writeFileSync(path.join(keep, 'work.txt'), 'the owner\'s work\n');
    // The session moves its worktree away and puts a link to that one in its place.
    fs.renameSync(where, `${where}-moved`);
    fs.symlinkSync(keep, where);
    setStatus('a1', 'running');
    setStatus('a1', 'idle');
    await c.advance(T0 + 1000);
    await vi.waitFor(() => expect(f.log.filter(x => x.n === 1).at(-1)).toMatchObject({ end: 'done' }));
    expect(fs.readFileSync(path.join(keep, 'work.txt'), 'utf8')).toBe('the owner\'s work\n');
    expect(worktrees().map(w => fs.realpathSync(w))).toContain(fs.realpathSync(keep));
    expect(fs.existsSync(where)).toBe(false);
    expect(branches()).toEqual([]);
  });
});

describe('after a crash or a quit', () => {
  it('E6: the worktrees the private state names are removed, never one the log names; a run without a stop ends in error', async () => {
    const p = plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(worktrees()).toHaveLength(1);
    // Another worktree, planted in a run.json as a forged log would name it: never removed.
    const other = path.join(project, '.worktrees', 'keep-me');
    git(project, 'worktree', 'add', '-q', '-b', 'keep-me', other, head);
    fs.mkdirSync(path.join(dir, 'runs', RUN), { recursive: true });
    fs.writeFileSync(path.join(dir, 'runs', RUN, 'run.json'), JSON.stringify({ runId: RUN, worktrees: [{ path: other, branch: 'keep-me', project }] }));
    // A new Tars, its engine starting over: nothing in memory.
    const after = createLoadEngine(deps(p));
    await after.recover([RUN]);
    expect(worktrees().map(w => fs.realpathSync(w))).toEqual([fs.realpathSync(other)]);
    expect(branches()).toEqual([]);
    expect(f.log.find(x => x.stop)).toMatchObject({ stop: { reason: 'restarted', detail: 'Tars restarted during the window' } });
    // The progress, kept privately: the session the restart cut reads stopped.
    expect(after.progress(RUN)?.arrivals).toMatchObject([{ n: 1, agentId: 'a1', end: 'stopped' }]);
  });
});

describe('the log decides nothing', () => {
  it('E9: an edited log admits nothing past max_concurrent, ends no session, and is not the progress the engine holds', async () => {
    const logFile = path.join(dir, 'runs', RUN, 'run.json');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const written: Array<Record<string, unknown>> = [];
    const p = plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 1000 }], 1);
    const e = createLoadEngine(deps(p, { logArrival: (_r, a) => { written.push({ ...a }); fs.writeFileSync(logFile, JSON.stringify({ arrivals: written, agents: [] })); } }));
    e.start(RUN);
    await c.advance(T0);
    // An agent edits the log: the open session ended, and some progress that never was.
    fs.writeFileSync(logFile, JSON.stringify({
      arrivals: [{ n: 1, taskId: 'fix-retry', plannedAt: T0, actualAt: T0, agentId: 'a1', end: 'done', endedAt: T0 }, { n: 9, taskId: 'fix-retry', plannedAt: T0, actualAt: T0, end: 'done' }],
      agents: [],
    }));
    await c.advance(T0 + 1000);
    expect(f.launches).toHaveLength(1);
    const held = e.progress(RUN)!;
    expect(held.arrivals.map(a => [a.n, a.agentId ?? null, a.blocked ?? null, a.end ?? null])).toEqual([[1, 'a1', null, null], [2, null, 'max_concurrent', null]]);
    expect(held.agents).toEqual([{ agentId: 'a1', name: 'Load 1', project, harness: 'codex', created: false }]);
    // The session ends only when it does.
    setStatus('a1', 'running');
    setStatus('a1', 'waiting');
    await c.advance(T0 + 1010);
    expect(e.progress(RUN)!.arrivals.find(a => a.n === 1)).toMatchObject({ end: 'done' });
  });
});

const WHERE = () => path.join(project, '.worktrees', 'load', RUN, 'fix-retry-1');
const last = (n: number) => f.log.filter(x => x.n === n).at(-1) as Record<string, unknown> | undefined;
/** The agent works until `at`, then rests: its turn ends. What it wrote is in its worktree. */
async function sessionEnds(agentId: string, at: number, wrote?: Record<string, string>) {
  await c.advance(at);
  for (const [file, text] of Object.entries(wrote ?? {})) fs.writeFileSync(path.join(WHERE(), file), text);
  setStatus(agentId, 'running');
  setStatus(agentId, 'waiting');
  await c.advance(at);
}

describe('Tars\'s own git on a load worktree (E25, the sandbox plan\'s C2)', () => {
  /** A task with a setup line that writes a file, and a test, run to its session's end with `tamper` done meanwhile. */
  async function run(tamper?: (wt: string) => void) {
    const p = plan([task({ setup: ['make files'], test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.step = async (o) => { if (o.command === 'make files') fs.writeFileSync(path.join(o.cwd, 'setup-ran.txt'), 'x\n'); return ok(); };
    let statusAtLaunch = '';
    const e = createLoadEngine(deps(p, { launch: async (agentId, prompt, resume) => {
      statusAtLaunch = git(WHERE(), 'status', '--porcelain');
      f.launches.push({ agentId, prompt, resume, cwd: f.agents.find(a => a.id === agentId)!.worktreePath });
      return { ok: true };
    } }));
    e.start(RUN);
    await c.advance(T0);
    await c.advance(T0 + 1000);
    tamper?.(WHERE());
    fs.writeFileSync(path.join(WHERE(), 'fix.txt'), 'a\nb\n');
    setStatus('a1', 'running');
    setStatus('a1', 'waiting');
    await c.advance(T0 + 1000);
    await vi.waitFor(() => expect(last(1)?.end).toBeDefined());
    return { statusAtLaunch, end: last(1)! };
  }
  const testRan = () => f.steps.some(s => s.command === 'npm test');

  it('untouched: the setup\'s files are not staged in the session\'s index, and the diff and the test run', async () => {
    const { statusAtLaunch, end } = await run();
    expect(statusAtLaunch.split('\n')).toContain('?? setup-ran.txt');
    expect(end).toMatchObject({ end: 'done', diffStat: { files: 1, insertions: 2, deletions: 0 } });
    expect(testRan()).toBe(true);
  });

  it('a .git pointed at the main checkout: nothing staged there, no diff, no test, the end says tampered, all of it removed', async () => {
    const before = git(project, 'ls-files', '--stage');
    const { end } = await run((wt) => {
      fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(project, '.git')}\n`);
      fs.writeFileSync(path.join(wt, 'planted.txt'), 'planted\n');
    });
    expect(git(project, 'ls-files', '--stage')).toBe(before);
    expect(end).toMatchObject({ end: 'error' });
    expect(String(end.endDetail)).toContain('tampered');
    expect(end.diffStat).toBeUndefined();
    expect(testRan()).toBe(false);
    expect(fs.existsSync(WHERE())).toBe(false);
    expect(branches()).toEqual([]);
  });

  it('a .git made a repository on a folder the session cannot read: no blob of it written, the end says tampered, removed', async () => {
    const denied = path.join(dir, 'denied');
    fs.mkdirSync(denied);
    fs.writeFileSync(path.join(denied, 'secret.txt'), 'the owner\'s own\n');
    const objects = path.join(dir, 'evil-objects');
    const { end } = await run((wt) => {
      fs.rmSync(path.join(wt, '.git'));
      git(wt, 'init', '-q');
      git(wt, 'config', 'core.worktree', denied);
      // Its objects kept outside the worktree, so what Tars's git would have written there outlives the cleanup.
      fs.renameSync(path.join(wt, '.git', 'objects'), objects);
      fs.symlinkSync(objects, path.join(wt, '.git', 'objects'));
    });
    const loose = (fs.readdirSync(objects).filter(d => /^[0-9a-f]{2}$/.test(d)));
    expect(loose).toEqual([]);
    expect(end).toMatchObject({ end: 'error' });
    expect(String(end.endDetail)).toContain('tampered');
    expect(testRan()).toBe(false);
    expect(fs.existsSync(WHERE())).toBe(false);
  });

  it('a .git made a repository on a denied folder between Tars\'s check and its git call: git uses the git dir and work tree recorded, no blob of it written', async () => {
    const denied = path.join(dir, 'denied');
    fs.mkdirSync(denied);
    fs.writeFileSync(path.join(denied, 'secret.txt'), 'the owner\'s own\n');
    const objects = path.join(dir, 'evil-objects');
    const p = plan([task({ setup: ['make files'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.step = async () => ok();
    let raced = false;
    const e = createLoadEngine(deps(p, {
      git: async (cwd, args, o) => {
        // The session's move, in the instant after the check: before the first add Tars runs on the worktree.
        if (!raced && args.includes('add') && fs.existsSync(path.join(WHERE(), '.git'))) {
          raced = true;
          fs.rmSync(path.join(WHERE(), '.git'));
          git(WHERE(), 'init', '-q');
          git(WHERE(), 'config', 'core.worktree', denied);
          fs.renameSync(path.join(WHERE(), '.git', 'objects'), objects);
          fs.symlinkSync(objects, path.join(WHERE(), '.git', 'objects'));
        }
        return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...(o?.env ?? {}) } }).trim();
      },
    }));
    e.start(RUN);
    await c.advance(T0);
    await c.advance(T0 + 1000);
    await vi.waitFor(() => expect(last(1)?.end).toBeDefined());
    expect(raced).toBe(true);
    expect(fs.readdirSync(objects).filter(d => /^[0-9a-f]{2}$/.test(d))).toEqual([]);
    expect(String(last(1)!.endDetail)).toContain('tampered');
  });

  it('its admin folder\'s commondir rewritten: tampered, nothing more run there', async () => {
    const { end } = await run((wt) => {
      const admin = fs.readFileSync(path.join(wt, '.git'), 'utf8').replace(/^gitdir: /, '').trim();
      fs.writeFileSync(path.join(admin, 'commondir'), `${path.join(dir, 'elsewhere')}\n`);
    });
    expect(end).toMatchObject({ end: 'error' });
    expect(String(end.endDetail)).toContain('tampered');
    expect(testRan()).toBe(false);
  });

  // QA at #730's gate: what stayed green under its mutants. G10, the admin folder's gitdir no longer compared; G8, a .git
  // turned into a link of the same bytes; G2, the diff run without the git dir recorded; G15, the index left behind.
  it('its admin folder\'s gitdir rewritten: tampered, nothing more run there', async () => {
    const { end } = await run((wt) => {
      const admin = fs.readFileSync(path.join(wt, '.git'), 'utf8').replace(/^gitdir: /, '').trim();
      fs.writeFileSync(path.join(admin, 'gitdir'), `${path.join(dir, 'elsewhere', '.git')}\n`);
    });
    expect(end).toMatchObject({ end: 'error' });
    expect(String(end.endDetail)).toContain('tampered');
    expect(testRan()).toBe(false);
  });

  it('a .git turned into a link to a file of the same bytes: tampered, nothing more run there', async () => {
    const { end } = await run((wt) => {
      const copy = path.join(dir, 'gitfile-copy');
      fs.copyFileSync(path.join(wt, '.git'), copy);
      fs.rmSync(path.join(wt, '.git'));
      fs.symlinkSync(copy, path.join(wt, '.git'));
    });
    expect(end).toMatchObject({ end: 'error' });
    expect(String(end.endDetail)).toContain('tampered');
    expect(testRan()).toBe(false);
  });

  it('a .git rewritten in the instant before the diff: the diff reads the git dir recorded', async () => {
    const elsewhere = path.join(dir, 'elsewhere-repo');
    fs.mkdirSync(elsewhere);
    git(elsewhere, 'init', '-q');
    const p = plan([task({ setup: ['make files'], test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.step = async (o) => { if (o.command === 'make files') fs.writeFileSync(path.join(o.cwd, 'setup-ran.txt'), 'x\n'); return ok(); };
    let raced = false;
    const e = createLoadEngine(deps(p, {
      git: async (cwd, args, o) => {
        // A process the session left, in the instant after Tars's last check: before the diff of what the session changed.
        if (!raced && args.includes('diff')) {
          raced = true;
          fs.writeFileSync(path.join(WHERE(), '.git'), `gitdir: ${path.join(elsewhere, '.git')}\n`);
        }
        return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...(o?.env ?? {}) } }).trim();
      },
    }));
    e.start(RUN);
    await c.advance(T0);
    await c.advance(T0 + 1000);
    fs.writeFileSync(path.join(WHERE(), 'fix.txt'), 'a\nb\n');
    setStatus('a1', 'running');
    setStatus('a1', 'waiting');
    await c.advance(T0 + 1000);
    await vi.waitFor(() => expect(last(1)?.end).toBeDefined());
    expect(raced).toBe(true);
    expect(last(1)!.diffStat).toEqual({ files: 1, insertions: 2, deletions: 0 });
  });

  it('no throwaway index of Tars\'s is left in the temp folder', async () => {
    const mine = () => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith(`tars-load-index-${process.pid}-`));
    const before = mine();
    await run();
    expect(mine()).toEqual(before);
  });

  // QA at #730's gate, a defect: git 2.48 and later write a worktree's gitfile with a relative path when the project's
  // config says worktree.useRelativePaths (a session can set it, a worktree's `git config` writing the project's own),
  // and gitRecordOf records only an absolute one: every arrival of that project then fails.
  it('a project whose git writes relative worktree paths: the arrival still starts, and its git is recorded', async () => {
    git(project, 'config', 'worktree.useRelativePaths', 'true');
    const { end } = await run();
    expect(end).toMatchObject({ end: 'done', diffStat: { files: 1, insertions: 2, deletions: 0 } });
  });
});

describe('the setup (part 3)', () => {
  it('E13: its lines run in order, in the worktree, under one lease of the slot, before the session, within 10 minutes; its files are no change of the session', async () => {
    const p = plan([task({ setup: ['npm ci', 'npm run build'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    let leasesAtLaunch = -1;
    f.step = async (o) => { if (o.command === 'npm ci') fs.writeFileSync(path.join(o.cwd, 'setup-ran.txt'), 'x\n'); return ok(); };
    const e = createLoadEngine(deps(p, { launch: async (agentId, prompt, resume) => {
      leasesAtLaunch = f.leases.taken - f.leases.released;
      f.launches.push({ agentId, prompt, resume, cwd: f.agents.find(a => a.id === agentId)!.worktreePath });
      return { ok: true };
    } }));
    e.start(RUN);
    await c.advance(T0);
    expect(f.steps.map(s => s.command)).toEqual(['npm ci', 'npm run build']);
    expect(f.steps.every(s => fs.realpathSync(s.cwd) === fs.realpathSync(WHERE()))).toBe(true);
    expect(f.steps[0].capMs).toBeLessThanOrEqual(10 * 60_000);
    expect(f.steps[1].capMs).toBeLessThanOrEqual(10 * 60_000);
    expect(f.leases).toEqual({ taken: 1, released: 1 });
    expect(leasesAtLaunch).toBe(0);
    expect(f.launches).toHaveLength(1);
    await sessionEnds('a1', T0 + 1000, { 'fix.txt': 'a\nb\n' });
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', setup: { result: 'passed', lines: 2 }, diffStat: { files: 1, insertions: 2, deletions: 0 } }));
  });

  it('E13: a line that fails ends the task there: no session, the lines after it not run, the slot back, the worktree gone, the record says which line and why', async () => {
    const p = plan([task({ setup: ['npm ci', 'npm run build', 'npm run seed'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.step = async (o) => ok(o.command === 'npm run build' ? 1 : 0);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'error', setup: { result: 'failed', line: 2, exitCode: 1, lines: 3 } }));
    expect(String(last(1)!.endDetail)).toMatch(/setup line 2 .*exit/);
    expect(f.steps.map(s => s.command)).toEqual(['npm ci', 'npm run build']);
    expect(f.launches).toEqual([]);
    expect(f.leases).toEqual({ taken: 1, released: 1 });
    expect(worktrees()).toEqual([]);
    expect(branches()).toEqual([]);
  });

  it('E13: a line at its cap ends the task the same way, at_cap', async () => {
    const p = plan([task({ setup: ['npm ci'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.step = async () => ({ exitCode: null, atCap: true, aborted: false, durationMs: 600_000 });
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'error', setup: { result: 'at_cap', line: 1 } }));
    expect(String(last(1)!.endDetail)).toMatch(/10-minute cap/);
    expect(f.launches).toEqual([]);
    expect(f.leases).toEqual({ taken: 1, released: 1 });
    expect(worktrees()).toEqual([]);
  });

  it('E14: with setup lines and the slot not free, blocked heavy_slot at once, never queued, no worktree; without setup lines, the slot is not asked for', async () => {
    f.slot.free = false;
    const p = plan([task({ setup: ['npm ci'] }), task({ task_id: 'plain', line: 2 })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'plain', offsetMs: 1000 }]);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(last(1)).toMatchObject({ blocked: 'heavy_slot' });
    expect(worktrees()).toEqual([]);
    expect(f.steps).toEqual([]);
    // Freed later, it starts nothing: dropped, never queued.
    f.slot.free = true;
    await c.advance(T0 + 1000);
    expect(f.steps).toEqual([]);
    expect(f.launches.map(l => l.agentId)).toEqual(['a1']);
    expect(last(2)).toMatchObject({ agentId: 'a1' });
    expect(f.leases.taken).toBe(0);
  });
});

describe('the test (part 3)', () => {
  it('E15: after the session, under the slot, its wait apart from the session\'s time; passed; the diff taken before it', async () => {
    const p = plan([task({ test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.slot.waitMs = 4000;
    f.step = async (o) => { fs.writeFileSync(path.join(o.cwd, 'coverage.txt'), 'x\n'); return ok(0); };
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.steps).toEqual([]);
    await sessionEnds('a1', T0 + 30_000, { 'fix.txt': 'one\n' });
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', test: { result: 'passed', exitCode: 0, slotWaitMs: 4000 }, diffStat: { files: 1, insertions: 1, deletions: 0 } }));
    expect(f.steps).toEqual([{ command: 'npm test', cwd: expect.any(String), capMs: 10 * 60_000 }]);
    expect(last(1)!.sessionMs).toBe(30_000);
    expect(f.leases).toEqual({ taken: 1, released: 1 });
  });

  it('E15: failed, with its exit code; at its cap, failed at_cap', async () => {
    const p = plan([task({ test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 60_000 }], 1);
    f.step = async () => ok(2);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    await sessionEnds('a1', T0 + 1000);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ test: { result: 'failed', exitCode: 2 } }));
    f.step = async () => ({ exitCode: null, atCap: true, aborted: false, durationMs: 600_000 });
    await c.advance(T0 + 60_000);
    await sessionEnds('a1', T0 + 61_000);
    await vi.waitFor(() => expect(last(2)).toMatchObject({ test: { result: 'failed', atCap: true } }));
  });

  it('E15: the slot not free within the cap: not_run heavy_slot, no failure, and the window goes on', async () => {
    const p = plan([task({ test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 60_000 }], 1);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    f.slot.free = false;
    await sessionEnds('a1', T0 + 1000);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', test: { result: 'not_run', reason: 'heavy_slot', slotWaitMs: 10 * 60_000 } }));
    expect(f.steps).toEqual([]);
    expect(f.log.find(x => (x as { stop?: unknown }).stop)).toBeUndefined();
    await c.advance(T0 + 60_000);
    expect(f.launches).toHaveLength(2);
  });

  it('E15: no test_cmd: not_run none; a stop during the test: not_run stopped, the step ended', async () => {
    const p = plan([task(), task({ task_id: 'tested', line: 2, test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'tested', offsetMs: 60_000 }], 1);
    let aborted = false;
    f.step = (o) => new Promise((resolve) => { o.signal.addEventListener('abort', () => { aborted = true; resolve({ exitCode: null, atCap: false, aborted: true, durationMs: 1 }); }); });
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    await sessionEnds('a1', T0 + 1000);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ test: { result: 'not_run', reason: 'none' } }));
    await c.advance(T0 + 60_000);
    await sessionEnds('a1', T0 + 61_000);
    await vi.waitFor(() => expect(f.steps).toHaveLength(1));
    f.running = false;
    await e.stop(RUN);
    await vi.waitFor(() => expect(last(2)).toMatchObject({ test: { result: 'not_run', reason: 'stopped' } }));
    expect(aborted).toBe(true);
    expect(f.leases.taken).toBe(f.leases.released);
    expect(worktrees()).toEqual([]);
  });

  it('E15: a stop while the test waits for the slot, the lease granted after the stop: the lease given back, no step run', async () => {
    const p = plan([task({ test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    let waiting = false;
    const e = createLoadEngine(deps(p, {
      slot: {
        takeNow: async () => lease(),
        takeWithin: (_ask, _ms, signal) => new Promise((resolve) => {
          waiting = true;
          signal.addEventListener('abort', () => resolve({ lease: lease(), waitedMs: 2000 }));
        }),
      },
    }));
    e.start(RUN);
    await c.advance(T0);
    await sessionEnds('a1', T0 + 1000);
    await vi.waitFor(() => expect(waiting).toBe(true));
    f.running = false;
    await e.stop(RUN);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ test: { result: 'not_run', reason: 'stopped' } }));
    expect(f.steps).toEqual([]);
    expect(f.leases).toEqual({ taken: 1, released: 1 });
  });
});

describe('the egress proxy of an arrival (E26)', () => {
  it('E26: started with its task\'s list, its port given to each step and to its agent, closed once its test has run', async () => {
    const prepared: Array<Record<string, unknown>> = [];
    const p = plan([task({ setup: ['npm ci'], test_cmd: 'npm test', network: ['registry.npmjs.org'] } as Partial<LoadTask>)], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p, { prepare: (agentId, worktreePath, o) => { prepared.push(o); f.agents.find(a => a.id === agentId)!.worktreePath = worktreePath; } }));
    e.start(RUN);
    await c.advance(T0);
    expect(f.egress).toEqual([{ allow: ['registry.npmjs.org'], port: 41000, closed: false }]);
    expect(prepared).toEqual([expect.objectContaining({ egressPort: 41000 })]);
    setStatus('a1', 'running');
    setStatus('a1', 'waiting');
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', test: expect.anything() }));
    expect(f.stepPorts).toEqual([41000, 41000]);
    expect(f.events).toEqual(['egress 41000 open', 'step npm ci', 'step npm test', 'egress 41000 closed']);
    await e.stop(RUN);
  });

  it('E26: a task with no list gets a proxy that lets nothing through; one ended before its session closes it; one that does not start runs nothing', async () => {
    const p = plan([task({ setup: ['npm ci'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    // No list: an empty one.
    let e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.egress.map(x => x.allow)).toEqual([[]]);
    await e.stop(RUN);
    expect(f.egress.every(x => x.closed)).toBe(true);
    // Ended before its session (its setup failed): closed.
    f.egress = []; f.events = []; f.running = true; f.launches = [];
    f.step = async () => ok(1);
    e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0 + 10);
    await vi.waitFor(() => expect(f.egress[0]?.closed).toBe(true));
    expect(f.launches).toEqual([]);
    await e.stop(RUN);
    // One that does not start: the arrival ends in error, no step, no session.
    f.egress = []; f.events = []; f.running = true; f.steps = []; f.launches = []; f.log = [];
    f.step = async () => ok();
    e = createLoadEngine(deps(p, { startEgress: async () => { throw new Error('EADDRINUSE'); } }));
    e.start(RUN);
    await c.advance(T0 + 20);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'error' }));
    expect(String(last(1)?.endDetail)).toContain('egress proxy');
    expect(f.steps).toEqual([]);
    expect(f.launches).toEqual([]);
    await e.stop(RUN);
  });
});

describe('the gate of an arrival (E30)', () => {
  it('E30: started for its own agent, its port given to the agent and to no step, closed at its end', async () => {
    const prepared: Array<Record<string, unknown>> = [];
    const p = plan([task({ setup: ['npm ci'], test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p, { prepare: (agentId, worktreePath, o) => { prepared.push(o); f.agents.find(a => a.id === agentId)!.worktreePath = worktreePath; } }));
    e.start(RUN);
    await c.advance(T0);
    expect(f.gates).toEqual([{ agentId: 'a1', port: 42000, closed: false }]);
    expect(prepared).toEqual([expect.objectContaining({ gatePort: 42000 })]);
    setStatus('a1', 'running');
    setStatus('a1', 'waiting');
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', test: expect.anything() }));
    expect(f.gates[0].closed).toBe(true);
    expect(f.stepPorts).toEqual([41000, 41000]);
    await e.stop(RUN);
  });

  it('E30: one that does not start runs nothing, and the arrival ends in error', async () => {
    const p = plan([task({ setup: ['npm ci'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p, { startGate: async () => { throw new Error('EADDRINUSE'); } }));
    e.start(RUN);
    await c.advance(T0 + 20);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'error' }));
    expect(String(last(1)?.endDetail)).toContain('gate');
    expect(f.steps).toEqual([]);
    expect(f.launches).toEqual([]);
    expect(f.egress.every(x => x.closed)).toBe(true);
    await e.stop(RUN);
  });
});

describe('a project config its CLI would read (E27)', () => {
  it('E27: a codex project config in the worktree ends the arrival before its setup, or at launch when the setup wrote it, the file named', async () => {
    let files: string[] = ['.codex/config.toml'];
    const asked: string[][] = [];
    const run = async () => {
      f.launches = []; f.steps = []; f.log = []; f.running = true; asked.length = 0;
      const p = plan([task({ setup: ['echo one'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
      const e = createLoadEngine(deps(p, { configLeft: (agentId, worktreePath) => { asked.push([agentId, worktreePath]); return files; } }));
      e.start(RUN);
      await c.advance(T0 + 1000);
      await e.stop(RUN);
      return f.log.filter(l => l.end !== undefined).at(-1) as Record<string, unknown> | undefined;
    };
    // There from the start, without instruction_files: no step, no session, the file named.
    const refused = await run();
    expect(asked.length).toBeGreaterThan(0);
    expect(f.steps).toEqual([]);
    expect(f.launches).toEqual([]);
    expect(refused?.end).toBe('error');
    expect(String(refused?.endDetail)).toContain('.codex/config.toml');
    // Written by the setup: found at launch, no session.
    files = [];
    f.step = async () => { files = ['.codex/config.toml']; return ok(); };
    const late = await run();
    expect(f.steps.map(s => s.command)).toEqual(['echo one']);
    expect(f.launches).toEqual([]);
    expect(late?.end).toBe('error');
    expect(String(late?.endDetail)).toContain('.codex/config.toml');
    // None: the session starts.
    files = [];
    f.step = async () => ok();
    await run();
    expect(f.launches).toHaveLength(1);
  });
});

describe('the trace and the stops (part 3)', () => {
  it('E24: under instruction_files false, its agent prepared with them off, and no session while a file the option cannot switch off is there', async () => {
    const left: string[][] = [];
    const prepared: Array<{ instructionFiles: boolean }> = [];
    let files: string[] = [];
    let unreadable = false;
    const run = async (over: Partial<LoadTask>) => {
      f.launches = []; f.steps = []; f.log = []; left.length = 0; prepared.length = 0;
      const p = plan([task({ setup: ['echo one'], ...over })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
      const e = createLoadEngine(deps(p, {
        prepare: (agentId, worktreePath, o) => { prepared.push(o); f.agents.find(a => a.id === agentId)!.worktreePath = worktreePath; },
        instructionFilesLeft: (agentId, worktreePath) => {
          left.push([agentId, worktreePath]);
          if (unreadable) throw new Error('EACCES: a folder it cannot read');
          return files;
        },
      }));
      e.start(RUN);
      await c.advance(T0 + 1000);
      await e.stop(RUN);
      return f.log.filter(l => l.end !== undefined).at(-1) as Record<string, unknown> | undefined;
    };
    // None left: prepared with them off, checked before the setup and at launch, the session started.
    files = [];
    await run({ instruction_files: false });
    expect(prepared).toEqual([{ instructionFiles: false, egressPort: expect.any(Number), gatePort: expect.any(Number), git: expect.objectContaining({ branch: `load/${RUN}/fix-retry-1` }) }]);
    expect(left.length).toBe(2);
    expect(f.steps.map(s => s.command)).toEqual(['echo one']);
    expect(f.launches).toHaveLength(1);
    // The owner's codex AGENTS.md there: no step, no session, the file named.
    files = ['$CODEX_HOME/AGENTS.md'];
    const refused = await run({ instruction_files: false });
    expect(f.steps).toEqual([]);
    expect(f.launches).toEqual([]);
    expect(refused?.end).toBe('error');
    expect(String(refused?.endDetail)).toContain('$CODEX_HOME/AGENTS.md');
    // Written during the setup: found at launch, no session.
    files = [];
    f.step = async () => { files = ['.qwen/rules/style.md']; return ok(); };
    const late = await run({ instruction_files: false });
    expect(f.steps.map(s => s.command)).toEqual(['echo one']);
    expect(f.launches).toEqual([]);
    expect(String(late?.endDetail)).toContain('.qwen/rules/style.md');
    // Not looked for (a folder it cannot read): it fails closed, no step and no session, and the end says why.
    files = [];
    f.step = async () => ok();
    unreadable = true;
    const blind = await run({ instruction_files: false });
    unreadable = false;
    expect([f.steps, f.launches]).toEqual([[], []]);
    expect(blind?.end).toBe('error');
    expect(String(blind?.endDetail)).toContain('not looked for');
    // Without the option: never checked, prepared with them on, whatever is there.
    files = ['$CODEX_HOME/AGENTS.md'];
    f.step = async () => ok();
    await run({});
    expect(left).toEqual([]);
    expect(prepared).toEqual([{ instructionFiles: true, egressPort: expect.any(Number), gatePort: expect.any(Number), git: expect.objectContaining({ branch: `load/${RUN}/fix-retry-1` }) }]);
    expect(f.launches).toHaveLength(1);
  });

  it('E23: the first instruction is the task\'s own preamble and its prompt, verbatim; the prompt alone when it is empty; Tars\'s own when it has none', async () => {
    const own = '  Work in this repository only.\n\tKeep it short.  ';
    for (const [over, want] of [
      [{ preamble: own }, `${own}\n\nFix the retry header.`],
      [{ preamble: '' }, 'Fix the retry header.'],
      [{}, `${loadPreamble('atlas')}\n\nFix the retry header.`],
    ] as Array<[Partial<LoadTask>, string]>) {
      f.launches = [];
      const p = plan([task(over)], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
      const e = createLoadEngine(deps(p));
      e.start(RUN);
      await c.advance(T0);
      expect(f.launches.map(l => l.prompt), JSON.stringify(over)).toEqual([want]);
      await e.stop(RUN);
    }
  });

  it('E20: once its session runs, its trace is marked with the proposal\'s id and the task\'s', async () => {
    const p = plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.launches).toHaveLength(1);
    expect(f.starts).toEqual([{ traceId: 'tr-a1', proposalId: 'prop-1', taskId: 'fix-retry' }]);
  });

  it('E16: the session\'s trace is tagged load:<run>, task, arrival, split, train_ok, diff stat and test, once the test ended', async () => {
    const p = plan([task({ test_cmd: 'npm test', split: 'heldout', train_ok: false })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    let tagsWhenTested = -1;
    f.step = async () => { tagsWhenTested = f.tags.length; return ok(0); };
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.log.filter(x => x.n === 1).at(-1)).toMatchObject({ traceId: 'tr-a1' });
    await sessionEnds('a1', T0 + 1000, { 'fix.txt': 'x\n' });
    await vi.waitFor(() => expect(f.tags).toHaveLength(1));
    expect(tagsWhenTested).toBe(0);
    expect(f.tags[0]).toEqual({
      traceId: 'tr-a1',
      load: {
        tag: `load:${RUN}`, runId: RUN, taskId: 'fix-retry', n: 1, split: 'heldout', trainOk: false,
        diffStat: { files: 1, insertions: 1, deletions: 0 }, test: expect.objectContaining({ result: 'passed' }),
      },
    });
  });

  it('E17: under the disk floor the window stops, disk_floor with its reason; its session and a setup in flight stopped; nothing arrives after', async () => {
    const p = plan([task(), task({ task_id: 'built', line: 2, setup: ['npm ci'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'built', offsetMs: 0 }, { n: 3, taskId: 'fix-retry', offsetMs: 5 * 60_000 }], 2);
    let aborted = false;
    f.step = (o) => new Promise((resolve) => { o.signal.addEventListener('abort', () => { aborted = true; resolve({ exitCode: null, atCap: false, aborted: true, durationMs: 1 }); }); });
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.launches.map(l => l.agentId)).toEqual(['a1']);
    expect(f.steps).toHaveLength(1);
    f.disk = 14.2;
    await c.advance(T0 + 60_000);
    const stop = f.log.find(x => (x as { stop?: { reason: string } }).stop) as { stop: { reason: string; detail: string } } | undefined;
    expect(stop?.stop).toMatchObject({ reason: 'disk_floor' });
    expect(stop?.stop.detail).toMatch(/14\.2 GB free, under the 15 GB floor/);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'stopped' }));
    await vi.waitFor(() => expect(last(2)).toMatchObject({ end: 'stopped', setup: { result: 'stopped' } }));
    expect(aborted).toBe(true);
    expect(f.stops).toContain('a1');
    await c.advance(T0 + 5 * 60_000);
    expect(f.launches).toHaveLength(1);
    await vi.waitFor(() => expect(worktrees()).toEqual([]));
    expect(f.leases.taken).toBe(f.leases.released);
  });

  it('E21: the run has something under way while a session runs and while its test runs; nothing once it is cleaned', async () => {
    const p = plan([task({ test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    let release!: () => void;
    let inTest = false;
    f.step = (o) => { inTest = true; return new Promise((resolve) => { release = () => resolve(ok(0)); o.signal.addEventListener('abort', () => resolve({ exitCode: null, atCap: false, aborted: true, durationMs: 0 })); }); };
    const e = createLoadEngine(deps(p));
    expect(e.busy(RUN)).toBe(false);
    e.start(RUN);
    await c.advance(T0);
    expect(e.busy(RUN)).toBe(true);
    await sessionEnds('a1', T0 + 1000);
    await vi.waitFor(() => expect(inTest).toBe(true));
    expect(e.busy(RUN)).toBe(true);
    release();
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', test: { result: 'passed' } }));
    await vi.waitFor(() => expect(e.busy(RUN)).toBe(false));
  });

  it('E22: past its bound, endsAt + 12 minutes + 3 times its longest cap, what still runs is stopped; not a moment before', async () => {
    // Caps of 10 and 25 minutes: the bound is endsAt + (12 + 75) minutes.
    const p = plan([task({ test_cmd: 'npm test' }), task({ task_id: 'longer', line: 2, time_cap_min: 25 })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const bound = p.endsAt + (12 + 3 * 25) * 60_000;
    // A test that ends only when it is killed: it outlived its own cap (a sleep, a step that ignores its kill).
    f.step = (o) => new Promise((resolve) => { o.signal.addEventListener('abort', () => resolve({ exitCode: null, atCap: false, aborted: true, durationMs: 0 })); });
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    await sessionEnds('a1', T0 + 1000);
    // The window's time is over; its last test still runs, past its caps.
    f.running = false;
    await c.advance(bound - 1);
    expect(last(1)).toMatchObject({ end: 'done', phase: 'test' });
    expect(last(1)?.test).toBeUndefined();
    expect(e.busy(RUN)).toBe(true);
    await c.advance(bound);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', test: { result: 'not_run', reason: 'stopped' } }));
    await vi.waitFor(() => expect(e.busy(RUN)).toBe(false));
    expect(worktrees()).toEqual([]);
  });

  it('E18: at the window\'s end by time a running session keeps its cap and its test; nothing arrives after', async () => {
    const p = plan([task({ test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }, { n: 2, taskId: 'fix-retry', offsetMs: 2 * 60_000 }], 2);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    // The window ends: the owner did not stop it, its time did (load-window.ts sets window_end and calls no stop).
    f.running = false;
    await c.advance(T0 + 2 * 60_000);
    expect(f.launches).toHaveLength(1);
    expect(f.stops).toEqual([]);
    await sessionEnds('a1', T0 + 3 * 60_000);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', test: { result: 'passed' } }));
  });
});

describe('the arrival\'s home (the Audit\'s I-1 on #697)', () => {
  const HOME_OF = () => `${WHERE()}.home`;
  const inHome = (h: string) => fs.readdirSync(h, { recursive: true }).map(String).sort();

  it('E19: made fresh beside its worktree before its setup, the HOME of each step; a link put in its place is never followed; it goes with the worktree', async () => {
    const p = plan([task({ setup: ['npm ci'], test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    // Left by an earlier arrival of the same name: never handed on.
    fs.mkdirSync(HOME_OF(), { recursive: true });
    fs.writeFileSync(path.join(HOME_OF(), '.npmrc'), '//registry.example.invalid/:_authToken=left-behind\n');
    const atStep: Record<string, { files: string[]; link: boolean }> = {};
    f.step = async (o) => {
      const h = (o as { home?: string }).home;
      if (h) atStep[o.command] = { files: inHome(h), link: fs.lstatSync(h).isSymbolicLink() };
      if (h && o.command === 'npm ci') fs.writeFileSync(path.join(h, 'from-setup.txt'), 'x\n');
      return ok();
    };
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(f.stepHomes).toEqual([HOME_OF()]);
    expect(atStep['npm ci']).toEqual({ files: ['.config', path.join('.config', 'gh')], link: false });
    // Nothing of the home is in the worktree, nor counted as the session's.
    expect(fs.existsSync(path.join(WHERE(), '.config'))).toBe(false);
    // The session puts a link to the owner's folder in its place.
    const owners = path.join(dir, 'owners-home');
    fs.mkdirSync(owners);
    fs.writeFileSync(path.join(owners, 'keep.txt'), 'the owner\'s\n');
    fs.rmSync(HOME_OF(), { recursive: true });
    fs.symlinkSync(owners, HOME_OF(), 'dir');
    await sessionEnds('a1', T0 + 1000, { 'fix.txt': 'a\n' });
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done', test: { result: 'passed' }, diffStat: { files: 1, insertions: 1, deletions: 0 } }));
    // The test got a real folder of its own, never the link's target; the cleanup removed the link, not the folder.
    expect(f.stepHomes).toEqual([HOME_OF(), HOME_OF()]);
    expect(atStep['npm test']).toMatchObject({ link: false });
    expect(fs.readdirSync(owners)).toEqual(['keep.txt']);
    expect(() => fs.lstatSync(HOME_OF())).toThrow();
    expect(worktrees()).toEqual([]);
  });

  // Added for a mutant that lived (01/12): with a test step, the home is made again before the cleanup, which then never
  // meets the link. Without one, the cleanup does.
  it('E19: a link put in the home\'s place is removed as a link at the cleanup, the folder it points at untouched', async () => {
    const p = plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    const owners = path.join(dir, 'owners-home');
    fs.mkdirSync(owners);
    fs.writeFileSync(path.join(owners, 'keep.txt'), 'the owner\'s\n');
    fs.rmSync(HOME_OF(), { recursive: true });
    fs.symlinkSync(owners, HOME_OF(), 'dir');
    await sessionEnds('a1', T0 + 1000);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'done' }));
    await vi.waitFor(() => expect(worktrees()).toEqual([]));
    expect(() => fs.lstatSync(HOME_OF())).toThrow();
    expect(fs.readdirSync(owners)).toEqual(['keep.txt']);
  });

  it('E19: after a restart, the homes of the worktrees the private state names go with them', async () => {
    const p = plan([task({})], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    const e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0);
    expect(fs.statSync(HOME_OF()).isDirectory()).toBe(true);
    const after = createLoadEngine(deps(p));
    await after.recover([RUN]);
    expect(worktrees()).toEqual([]);
    expect(() => fs.lstatSync(HOME_OF())).toThrow();
  });
});

describe('the sandbox of an arrival (E28, E29)', () => {
  it('E28: its steps and its agent name the git dirs recorded at worktree add, whatever the worktree\'s .git says later', async () => {
    const prepared: Array<Record<string, unknown>> = [];
    const gits: unknown[] = [];
    let recorded: { adminDir: string; commonDir: string } | undefined;
    const p = plan([task({ setup: ['rewrite the gitfile', 'second line'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.step = async (o) => {
      if (o.command === 'rewrite the gitfile') {
        const adminDir = fs.readFileSync(path.join(o.cwd, '.git'), 'utf8').replace(/^gitdir: /, '').trim();
        recorded = { adminDir, commonDir: path.resolve(adminDir, fs.readFileSync(path.join(adminDir, 'commondir'), 'utf8').trim()) };
        fs.writeFileSync(path.join(o.cwd, '.git'), `gitdir: ${path.join(dir, 'elsewhere')}\n`);
      }
      return ok();
    };
    const e = createLoadEngine(deps(p, {
      prepare: (agentId, worktreePath, o) => { prepared.push(o as unknown as Record<string, unknown>); f.agents.find(a => a.id === agentId)!.worktreePath = worktreePath; },
      runStep: async (o) => { gits.push((o as { git?: unknown }).git); f.steps.push({ command: o.command, cwd: o.cwd, capMs: o.capMs }); return f.step(o); },
    }));
    e.start(RUN);
    await c.advance(T0 + 1000);
    expect(f.steps.map(s => s.command)).toEqual(['rewrite the gitfile', 'second line']);
    const want = { ...recorded!, branch: `load/${RUN}/fix-retry-1` };
    expect(gits).toEqual([want, want]);
    expect(prepared.map(o => o.git)).toEqual([want]);
    await e.stop(RUN);
  });

  it('E29: a setup line its sandbox refuses ends the arrival in error, no session; a test refused is not run', async () => {
    const refused = (): StepResult => ({ exitCode: null, atCap: false, aborted: false, durationMs: 0, refused: 'Load windows run in a sandbox, which Tars has on macOS' } as StepResult);
    let p = plan([task({ setup: ['npm ci'] })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    f.step = async () => refused();
    let e = createLoadEngine(deps(p));
    e.start(RUN);
    await c.advance(T0 + 1000);
    await vi.waitFor(() => expect(last(1)).toMatchObject({ end: 'error' }));
    expect(String(last(1)?.endDetail)).toContain('sandbox');
    expect(f.launches).toEqual([]);
    await e.stop(RUN);
    // A test refused: not run, `no_sandbox`.
    f.log = []; f.launches = []; f.running = true;
    p = plan([task({ test_cmd: 'npm test' })], [{ n: 1, taskId: 'fix-retry', offsetMs: 0 }]);
    e = createLoadEngine(deps(p));
    e.start(RUN);
    // The clock is past T0 + 1 s already: the arrival is due at once.
    await c.advance(T0 + 2000);
    setStatus('a1', 'running');
    setStatus('a1', 'waiting');
    await vi.waitFor(() => expect(last(1)).toMatchObject({ test: { result: 'not_run', reason: 'no_sandbox' } }));
    await e.stop(RUN);
  });
});
