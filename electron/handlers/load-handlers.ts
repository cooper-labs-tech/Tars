import { app, ipcMain, Notification, powerMonitor, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { execFile, spawn } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import { API_PORT, DATA_DIR, ENDPOINT_PROXY_PORT, privatePath } from '../constants';
import { setLoadSandboxResolver } from '../core/load-sandbox-env';
import { arrivalOf, sandboxedCommand, testOpenOf, toolchainReads, LoadSandboxRefused, type ArrivalGit, type LoadArrival as SandboxArrival } from '../services/load-sandbox';
import { getProvider } from '../providers';
import { getHooksPath } from '../utils/hooks-path';
import type { AgentProvider, AgentStatus, AppSettings } from '../types';
import { broadcastToAllWindows } from '../utils/broadcast';
import { createAgent } from '../core/agent-create';
import { launchAgent } from '../core/agent-launch';
import { stopAgent } from '../core/agent-stop';
import { agentStatusEmitter, emitAgentStatus } from '../services/agent-events';
import { createLoadEngine, type LoadEngineDeps, type LoadLease, type LoadSlotAsk } from '../services/load-engine';
import { runStep, stepEnv } from '../services/load-steps';
import { startEgressProxy } from '../services/egress-proxy';
import { startLoadGate } from '../services/load-gate';
import { agentForToken, isTerminalToken } from '../core/agent-tokens';
import { instructionFilesLeft, loadHomeOf, loadStartPlaces, projectConfigLeft } from '../services/load-session';
import { askSlot, giveSlotBack, slotTicketOf } from '../services/heavy-slot-runtime';
import type { SlotAsk } from '../services/heavy-slot';
import { diskFreeGb } from '../services/health/machine';
import { endpointsOf } from '../services/inference-endpoints';
import { updateRun } from '../services/load-run-record';
import { safeGit, safeGitSync } from '../utils/safe-git';
import { buildFullPath } from '../utils/path-builder';
import { endpointTokenAgent, liveTraceOf, traceSettingsOf, traceStore, traceUploader } from '../services/traces-runtime';
import { agentTmpEnv, emptyAgentTmp, shortIdOf, TMP_ROOT } from '../services/agent-tmp';
import { createLoadWindow, type LoadWindow, type LoadWindowDeps } from '../services/load-window';
import { gitConfigIncludes, gitCredentialKeys } from '../services/load-git-credentials';
import { checkGrant, readGrants, writeGrant, LOAD_GRANTS_FILE } from '../services/load-grants';
import { readStanding } from '../services/load-standing';
import { createProposalFeed } from '../services/load-proposal-feed';
import { agentsHoldingKeys, onKeyHolderStarted } from '../core/key-holders';

/**
 * The load windows' IPC (trace feature C3; part 4, the owner's decision of 01/12), and the only way into the owner's
 * standing approval and grants.
 *
 * `load:approve` (the standing approval), `load:withdraw`, `load:stop` and `load:grant` are handled here alone, and each
 * is refused unless it comes from Tars's main window: the owner's click. No API route, MCP tool, agent token or message
 * reaches them, and nothing else in the main process holds the window's runtime (load-approval-boundary.test.ts proves
 * both). The window reads the approval with `load:approval` and the windows with `load:windows`, is told of a change on
 * `load:changed`, and of a window's start on `load:windowStarted`. The proposals come from the back office, read by
 * Tars with its install (load-proposal-feed.ts), never sent to it.
 */

export interface LoadHandlerDeps {
  getAppSettings(): AppSettings;
  agents: Map<string, AgentStatus>;
  getMainWindow(): BrowserWindow | null;
  /** Tars's projects (review-handlers.ts knownProjects). */
  projects(): string[];
  /** Writes the fleet to disk (agents.json): a load agent's worktree is set and cleared through it. */
  saveAgents?(): void;
  /** Tests only: where the pools, runs, grants, approvals, the standing approval, the refusals, the feed's and the engine's state live, and the clock. */
  dirs?: { pools: string; runs: string; grants: string; approved: string; standing?: string; refused?: string; feed?: string; state?: string };
  now?: () => number;
}

/** gh, read-only: an E2E's stand-in under DOROTHY_E2E in a build that is not packaged, else gh where a shell finds it. */
function ghCommand(): string {
  const asked = process.env.DOROTHY_E2E_GH;
  return process.env.DOROTHY_E2E === '1' && !app.isPackaged && asked && path.isAbsolute(asked) ? asked : 'gh';
}

function gh(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(ghCommand(), args, { timeout: 20_000, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, PATH: buildFullPath() } },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

const POLL_MS = 5000;

/**
 * A minute of the load window's clocks: a session's time cap, the setup's 10 minutes, a test's cap and the disk check.
 * 60 000 ms; under DOROTHY_E2E only, in a build that is not packaged, DOROTHY_E2E_LOAD_MINUTE_MS (200 at least): the
 * pool's caps are whole minutes from 10 to 120, which no E2E can wait.
 */
function loadMinuteMs(): number {
  const asked = process.env.DOROTHY_E2E_LOAD_MINUTE_MS;
  if (process.env.DOROTHY_E2E !== '1' || app.isPackaged || !asked || !/^\d{1,9}$/.test(asked)) return 60_000;
  return Math.max(200, Number(asked));
}

/**
 * A lease's own process: the heavy-run slot holds a lease by a process, never one of Tars's own (its rule, for the
 * agents' runs), so each of the load window's leases gets a shell of its own that waits on its standard input. It
 * ends when the lease is given back, and by itself when Tars is gone (its input closes).
 */
function leaseHolder(): { pid: number; end(): void } | undefined {
  const child = process.platform === 'win32'
    ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'set /p x='], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
    : spawn('/bin/sh', ['-c', 'read -r _'], { stdio: ['pipe', 'ignore', 'ignore'] });
  child.on('error', () => { /* no holder: the slot is not asked */ });
  if (!child.pid) return undefined;
  return {
    pid: child.pid,
    end: () => {
      try { child.stdin?.end(); } catch { /* gone */ }
      const t = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 1000);
      t.unref?.();
    },
  };
}

/**
 * The heavy-run slot for the load window (services/heavy-slot-runtime.ts), each lease held by a process of its own
 * (leaseHolder) and given back by the engine: a setup's now or never (the slot's next pass, two seconds at most), a
 * test's within its cap (asked every second, given back at the cap or a stop). A slot that is not running grants
 * nothing.
 */
function loadSlot(): LoadEngineDeps['slot'] {
  const askOf = (a: LoadSlotAsk, pid: number): SlotAsk => ({
    agentId: a.agentId, agentName: a.agentName, projectPath: a.projectPath, pid, terminalPid: pid, priority: 'normal', label: a.label, orchestrator: false,
  });
  const lease = (id: string, agentId: string, holder: { end(): void }): LoadLease => {
    let back = false;
    return { release: () => { if (!back) { back = true; giveSlotBack(id, agentId); holder.end(); } } };
  };
  /** Asks, then reads its ticket until granted, `until` passes, or the signal: a lease, or nothing and the ask given back. */
  async function take(a: LoadSlotAsk, until: number, signal?: AbortSignal): Promise<LoadLease | undefined> {
    const holder = leaseHolder();
    if (!holder) return undefined;
    let id: string;
    try { id = (await askSlot(askOf(a, holder.pid))).id; } catch { holder.end(); return undefined; }
    for (;;) {
      const t = slotTicketOf(id, a.agentId);
      if (t?.state === 'granted') return lease(id, a.agentId, holder);
      if (!t || signal?.aborted || Date.now() >= until) { giveSlotBack(id, a.agentId); holder.end(); return undefined; }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, Math.max(0, Math.min(250, until - Date.now())));
        function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
        signal?.addEventListener('abort', done, { once: true });
      });
    }
  }
  return {
    takeNow: a => take(a, Date.now() + 2000),
    takeWithin: async (a, ms, signal) => {
      const started = Date.now();
      const got = await take(a, started + ms, signal);
      return { ...(got ? { lease: got } : {}), waitedMs: Date.now() - started };
    },
  };
}

/** The registered window's way to tell it the state, for the watch main.ts starts. */
let tellWindow: (() => void) | undefined;
/** The registered engine's recovery, for the watch main.ts starts. */
let recoverLoad: (() => Promise<void>) | undefined;
/** The registered feed's pass, for the watch main.ts starts. */
let readProposals: (() => void) | undefined;

/**
 * Reads the state every 5 s and tells the window when it changed (a pool written, a window's end), after the engine's
 * recovery of what a quit or a crash left (load-engine.ts recover); and reads the back office's proposals once a
 * minute (load-proposal-feed.ts). Started by main.ts with the app's other watches, never by the registration, so a
 * test that registers the handlers runs no timer, recovers nothing and asks no back office.
 */
export function startLoadWatch(): () => void {
  void recoverLoad?.().catch(err => console.error(`[load] the recovery at start failed: ${(err as Error).message}`));
  const timer = setInterval(() => tellWindow?.(), POLL_MS);
  timer.unref?.();
  readProposals?.();
  const feedTimer = setInterval(() => readProposals?.(), loadMinuteMs());
  feedTimer.unref?.();
  // On waking from a sleep, at once: the windows read (a window past its bound is stopped there, on the wall clock:
  // the engine's timers run on a clock that stopped with the machine, and fire late by the sleep's length), then the
  // feed, which posts its stop. The 5 s watch would do the same at its next tick.
  const onResume = () => { tellWindow?.(); readProposals?.(); };
  powerMonitor.on('resume', onResume);
  return () => { clearInterval(timer); clearInterval(feedTimer); powerMonitor.removeListener('resume', onResume); };
}

/**
 * The folders a test build opens to every arrival's sandbox, read and written: an E2E spec's fake CLI, its logs and
 * its probes (DOROTHY_E2E_LOAD_SANDBOX_OPEN, under DOROTHY_E2E). Never a packaged build's.
 */
function testOpen(): string[] {
  return testOpenOf({ packaged: app.isPackaged, e2e: process.env.DOROTHY_E2E, value: process.env.DOROTHY_E2E_LOAD_SANDBOX_OPEN, ownerHome: os.homedir() });
}

/** git, synchronous, for the includes of a config (load-git-credentials.ts): through safe-git, no program of the repository's. */
const gitSyncIn = (cwd: string) => (args: string[]) => safeGitSync(cwd, args, { encoding: 'utf8', timeout: 10_000 });

/**
 * An arrival as its sandbox reads it (services/load-sandbox.ts): its worktree and home, the agent's own temporary
 * folder, its git as Tars recorded it with the files its config includes, its toolchain (its PATH, its CLI, the hooks
 * its CLI runs, the files its CLI is told to read), its egress proxy's port, and for its session its gate's.
 */
function arrivalFor(o: { worktree: string; agentId: string; git: ArrivalGit; egressPort: number; gatePort?: number; pathVar: string; binaries: string[]; files?: string[] }): SandboxArrival {
  const includes = gitConfigIncludes([path.join(o.git.commonDir, 'config'), path.join(o.git.adminDir, 'config.worktree')], gitSyncIn(o.git.commonDir));
  const reads = [
    ...toolchainReads({ path: o.pathVar, binaries: o.binaries, ownerHome: os.homedir(), project: path.dirname(o.git.commonDir) }),
    getHooksPath(), ...(o.files ?? []),
  ];
  return arrivalOf({
    worktree: o.worktree, home: loadHomeOf(o.worktree), tmp: path.join(TMP_ROOT, shortIdOf(o.agentId)), git: o.git, includes, reads,
    ports: { egress: o.egressPort, ...(o.gatePort === undefined ? {} : { gate: o.gatePort }) }, open: testOpen(),
  });
}

export function registerLoadHandlers(deps: LoadHandlerDeps): { window: LoadWindow; dispose(): void } {
  // A load agent's terminal opens in its arrival's sandbox or not at all (core/load-sandbox-env.ts, asked by
  // spawnAgentPty whoever starts it): its record's worktree, egress port, gate and git, set by prepare. It reaches Tars
  // at its gate (services/load-gate.ts).
  setLoadSandboxResolver((agentId, env) => {
    const a = deps.agents.get(agentId);
    if (!a || a.load !== true) return null;
    const { worktreePath, loadGit, loadEgressPort, loadGatePort } = a;
    if (!worktreePath || !loadGit || loadEgressPort === undefined || loadGatePort === undefined) throw new LoadSandboxRefused(`${a.name ?? a.id}: a load agent's terminal opens for an arrival only`);
    return {
      apiUrl: `http://127.0.0.1:${loadGatePort}`,
      wrap: (file, args) => {
        const binary = a.cliPath || getProvider(a.provider).resolveBinaryPath(deps.getAppSettings());
        // qwen-code's settings, which Tars writes for the agent (services/qwen-code.ts) and names in its environment.
        const files = env.QWEN_CODE_SYSTEM_SETTINGS_PATH ? [env.QWEN_CODE_SYSTEM_SETTINGS_PATH] : [];
        return sandboxedCommand(arrivalFor({ worktree: worktreePath, agentId: a.id, git: loadGit, egressPort: loadEgressPort, gatePort: loadGatePort, pathVar: env.PATH ?? '', binaries: [binary], files }), file, args);
      },
    };
  });
  const dirs = deps.dirs ?? {
    pools: path.join(DATA_DIR, 'load-pools'), runs: path.join(DATA_DIR, 'load-runs'), grants: LOAD_GRANTS_FILE, approved: privatePath('load-approved.json'),
    standing: privatePath('load-standing.json'), refused: privatePath('load-refused.json'), feed: privatePath('load-proposal-feed.json'),
  };
  const standingFile = dirs.standing ?? privatePath('load-standing.json');
  let lastSent = '';
  const send = (state: unknown) => {
    const text = JSON.stringify(state);
    if (text === lastSent) return;
    lastSent = text;
    const win = deps.getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('load:changed', state);
  };
  const tell = () => {
    void Promise.all([window.standing(), window.windows()])
      .then(([approval, windows]) => send({ approval, windows }), err => console.error(`[load] the state not read: ${(err as Error).message}`));
  };
  /** The owner is told a window started: the window's banner (load:windowStarted), and a notification with Stop. */
  let notice: Notification | undefined;
  const notify: LoadWindowDeps['notify'] = (w) => {
    const win = deps.getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('load:windowStarted', w);
    // A test run shows none on the machine running it (as main.ts's own); a packaged build always does.
    if ((process.env.DOROTHY_E2E === '1' && !app.isPackaged) || !Notification.isSupported()) return;
    const until = new Date(w.endsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const n = new Notification({
      title: 'A load window started',
      body: `${w.tasks} task${w.tasks === 1 ? '' : 's'} in ${w.projects.join(', ')}, until ${until}.`,
      // The Stop button where the system shows one (macOS); elsewhere a click opens Tars, whose banner has the stop.
      actions: process.platform === 'darwin' ? [{ type: 'button', text: 'Stop' }] : [],
    });
    n.on('action', () => { stopEverything(); });
    n.on('click', () => {
      const main = deps.getMainWindow();
      if (!main || main.isDestroyed()) return;
      if (main.isMinimized()) main.restore();
      main.focus();
    });
    // Kept, or a collected notification's Stop would reach nothing.
    notice = n;
    notice.show();
  };
  const windowDeps: LoadWindowDeps = {
    poolsDir: dirs.pools, runsDir: dirs.runs, approvedFile: dirs.approved,
    standingFile, refusedFile: dirs.refused ?? privatePath('load-refused.json'),
    // The install the proposals are addressed to, as the trace uploader holds it (read when a proposal is checked).
    installId: () => traceUploader().proposalInstall()?.installId,
    freeDiskGb: () => diskFreeGb(os.homedir()),
    diskFloorGb: () => Number(deps.getAppSettings().heavySlotMinDiskGb ?? 15),
    notify,
    ended: (proposalId, reason) => feed.ended(proposalId, reason),
    projects: deps.projects,
    grants: () => readGrants(dirs.grants),
    tracedProjects: () => traceSettingsOf(deps.getAppSettings()).projects,
    // The endpoints Tars knows, as the rest of Tars reads them (an id of their shape): a grant names one an agent can run on.
    endpoints: () => endpointsOf(deps.getAppSettings()).map(e => ({
      id: e.id, name: e.name, baseUrl: e.baseUrl, approved: e.approved === true, models: e.models ?? [], ...(e.approvedBaseUrl ? { approvedBaseUrl: e.approvedBaseUrl } : {}),
    })),
    loadAgents: () => [...deps.agents.values()].filter(a => a.load === true).map(a => ({
      id: a.id, name: a.name ?? '', projectPath: a.projectPath, provider: String(a.provider ?? ''),
      ...(a.endpointId ? { endpointId: a.endpointId } : {}), ...(a.model ? { model: a.model } : {}),
    })),
    git: (cwd, args) => safeGit(cwd, args, { timeout: 10_000 }).then(r => r.stdout),
    gitCredentials: project => gitCredentialKeys(project, (cwd, args) => safeGit(cwd, args, { timeout: 10_000 }).then(r => r.stdout)),
    gh,
    now: deps.now ?? Date.now,
    emit: tell,
    startRun: (run, planned) => { startEngine(run.runId, planned).catch(err => console.error(`[load] ${run.runId} not started: ${(err as Error).message}`)); },
    // The card's live progress: the engine's own, never the log (the Audit's Infos on #685).
    progress: runId => engine.progress(runId),
    stopRun: (runId) => { void engine.stop(runId); },
    busy: (runId) => engine.busy(runId),
    // The agents holding a key of the settings whose terminal runs (core/key-holders.ts), by name: no window starts
    // beside them, and the window names them.
    keyHolders: () => agentsHoldingKeys().map(id => deps.agents.get(id)?.name || id),
    heldProposals: () => feed.held().map(h => h.proposalId),
    minuteMs: loadMinuteMs(),
  };
  const window = createLoadWindow(windowDeps);
  // A window ends when an agent holding a key starts: told as its terminal opens (core/key-holders.ts), by name.
  onKeyHolderStarted(id => { window.keyHolderStarted(deps.agents.get(id)?.name || id); });
  // The back office's proposals, read with this Tars's install (never pushed to it), each checked by the window.
  const feed = createProposalFeed({
    install: () => traceUploader().proposalInstall(),
    stateFile: dirs.feed ?? privatePath('load-proposal-feed.json'),
    now: deps.now ?? Date.now,
    accept: p => window.accept(p),
    withdrawn: id => window.proposalWithdrawn(id),
    notTaken: id => window.notTaken(id),
    // A window's report (API.md § 9.6), counted from its run's record once nothing of it runs.
    reportOf: id => window.reportOf(id),
  });
  // Every minute (startLoadWatch), once the owner has set a standing approval: before it, load windows are off and no
  // back office is asked. Withdrawn, the answers it made still go, and the feed is no longer read (API.md § 9.5).
  readProposals = () => {
    const standing = readStanding(standingFile);
    if (!standing) return;
    feed.runOnce({ read: standing.withdrawnAt === undefined }).catch(err => console.error(`[load] the proposals' pass failed: ${(err as Error).message}`));
  };
  /** The Stop, from the window or the notification: every window ends, and every proposal held is refused. */
  function stopEverything(): { ok: true } {
    window.stopAll();
    feed.refuseHeld('stopped');
    return { ok: true };
  }

  const save = () => deps.saveAgents?.();
  const announce = (a: AgentStatus) => {
    broadcastToAllWindows('agent:status', { type: 'status', agentId: a.id, status: a.status, timestamp: new Date().toISOString() });
    emitAgentStatus(a.id);
  };
  const engine = createLoadEngine({
    now: deps.now ?? Date.now,
    setTimer: (fn, ms) => setTimeout(fn, Math.max(0, ms)),
    clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
    stateFile: dirs.state ?? privatePath('load-run-state.json'),
    plan: runId => window.runPlan(runId),
    isRunning: runId => window.isRunning(runId),
    endRun: (runId, stopped) => window.endRun(runId, stopped),
    grantHarnesses: project => readGrants(dirs.grants).find(g => g.path === project)?.harnesses ?? [],
    // Where the owner's grant runs the project's load agents, from the private file at each read (the Audit's M1 on #691).
    grantTarget: (project) => {
      const g = readGrants(dirs.grants).find(x => x.path === project);
      return g ? { endpointId: g.endpointId ?? null, model: g.model ?? null } : undefined;
    },
    loadAgents: () => [...deps.agents.values()].filter(a => a.load === true)
      .map(a => ({ id: a.id, name: a.name ?? a.id, projectPath: a.projectPath, provider: String(a.provider ?? ''), status: a.status, endpointId: a.endpointId ?? null, model: a.model ?? null })),
    // The busy cap's seam, shaped like #593's capVerdict (core/project-cap.ts): every arrival allowed until it lands.
    busyCap: () => ({ ok: true }),
    // With what a call adds to git's environment: the engine's throwaway index on a load worktree (the sandbox plan's C2).
    git: (cwd, args, o) => safeGit(cwd, args, { timeout: 60_000, ...(o?.env ? { env: o.env } : {}) }).then(r => r.stdout),
    // Its worktree, and an emptied TMPDIR: nothing an earlier session left there (services/load-session.ts). A TMPDIR
    // that cannot be emptied throws, and the engine starts no session (load-engine.ts).
    prepare: (agentId, worktreePath, o) => {
      const a = deps.agents.get(agentId);
      if (!a) throw new Error('the load agent is gone');
      a.worktreePath = worktreePath;
      // Its task's `instruction_files: false`: read at its launch (ipc-handlers.ts, core/agent-manager.ts).
      if (o.instructionFiles) delete a.loadInstructionFiles; else a.loadInstructionFiles = false;
      // Its arrival's egress proxy: its terminal's network, read at its spawn (core/agent-manager.ts).
      a.loadEgressPort = o.egressPort;
      // Its arrival's gate: where its terminal and its harness reach Tars (core/agent-pty.ts, traces-runtime.ts).
      a.loadGatePort = o.gatePort;
      // Its arrival's git as Tars recorded it: what its terminal's sandbox reads of the project's .git.
      a.loadGit = o.git;
      save();
      emptyAgentTmp(agentId);
    },
    release: (agentId) => {
      const a = deps.agents.get(agentId);
      if (a && (a.worktreePath || a.loadInstructionFiles !== undefined || a.loadEgressPort !== undefined || a.loadGatePort !== undefined || a.loadGit)) {
        delete a.worktreePath; delete a.loadInstructionFiles; delete a.loadEgressPort; delete a.loadGatePort; delete a.loadGit; save();
      }
    },
    // Each arrival's own egress proxy (C4): its task's hosts on 443, nothing else.
    startEgress: (allow) => startEgressProxy({ allow }).then(p => ({ port: p.port, close: () => { void p.close(); } })),
    // Each arrival's own gate: its session's one way to Tars, for its own agent's hooks and endpoint requests alone.
    startGate: (agentId) => startLoadGate({
      agentId, apiPort: API_PORT, endpointPort: ENDPOINT_PROXY_PORT,
      apiTokenAgent: t => (isTerminalToken(t) ? agentForToken(t) : undefined),
      endpointTokenAgent,
    }).then(g => ({ port: g.port, close: () => { void g.close(); } })),
    // What the agent's CLI would load there whatever it is told: its own folders as its terminal will have them.
    instructionFilesLeft: (agentId, worktreePath) => {
      const a = deps.agents.get(agentId);
      if (!a) throw new Error('the load agent is gone');
      const provider = String(a.provider ?? '');
      const places = loadStartPlaces(provider, loadHomeOf(worktreePath));
      return instructionFilesLeft(provider, { ...places, worktree: worktreePath });
    },
    // A project config its CLI would read there, which no session starts on whatever its task says (I-1 on #737).
    configLeft: (agentId, worktreePath) => {
      const a = deps.agents.get(agentId);
      if (!a) throw new Error('the load agent is gone');
      return projectConfigLeft(String(a.provider ?? ''), worktreePath);
    },
    launch: async (agentId, prompt) => {
      const r = await launchAgent(agentId, prompt, { resumeSessionId: null });
      return r.success ? { ok: true } : { ok: false, error: r.error };
    },
    stopSession: async (agentId) => {
      const a = deps.agents.get(agentId);
      if (a) await stopAgent(a, { by: 'Tars', reason: 'its load task ended' }, { save, announce });
    },
    statusOf: agentId => deps.agents.get(agentId)?.status,
    onStatus: (fn) => { agentStatusEmitter.on('fleet-change', fn); return () => { agentStatusEmitter.off('fleet-change', fn); }; },
    logArrival: (runId, arrival) => {
      try {
        updateRun(dirs.runs, runId, r => ({ ...r, arrivals: [...r.arrivals.filter(x => x.n !== arrival.n), arrival].sort((x, y) => x.n - y.n) }));
      } catch (err) {
        console.error(`[load] the log of ${runId} not written: ${(err as Error).message}`);
      }
      tell();
    },
    minuteMs: loadMinuteMs(),
    slot: loadSlot(),
    // A setup line or a test_cmd: Tars's environment, its PATH completed, without its tokens (services/load-steps.ts),
    // its TMPDIR the agent's own folder (emptied at prepare), in its arrival's sandbox (services/load-sandbox.ts): a
    // refusal starts nothing and ends the arrival.
    runStep: ({ home, egressPort, agentId, git, ...o }) => {
      const env: Record<string, string> = { ...stepEnv({ ...process.env, PATH: buildFullPath() }, home, egressPort), TMPDIR: agentTmpEnv(agentId).TMPDIR };
      const wrap = (file: string, args: string[]) => {
        if (egressPort === undefined) throw new LoadSandboxRefused('a step runs behind its arrival\'s egress proxy, and it has none');
        return sandboxedCommand(arrivalFor({ worktree: o.cwd, agentId, git, egressPort, pathVar: env.PATH ?? '', binaries: [] }), file, args);
      };
      return runStep({ ...o, env, wrap });
    },
    freeDiskGb: () => diskFreeGb(os.homedir()),
    // The floor every heavy run of the machine waits behind (services/heavy-slot-runtime.ts): 15 GB unless set.
    diskFloorGb: () => Number(deps.getAppSettings().heavySlotMinDiskGb ?? 15),
    traceOf: agentId => liveTraceOf(agentId),
    tagTrace: (traceId, load) => traceStore().mergeLoadOutcome(traceId, load),
    markLoadStart: (traceId, mark) => traceStore().mergeLoadOutcome(traceId, mark),
  });

  /** An approved run: the load agents its proposal planned made where missing, through the one creation, then armed. */
  async function startEngine(runId: string, planned: Array<{ name: string; project: string; harness: string; existing: boolean }>): Promise<void> {
    for (const p of planned.filter(x => !x.existing)) {
      const grant = readGrants(dirs.grants).find(g => g.path === p.project);
      if (!grant?.endpointId || !grant.model) continue;
      try {
        await createAgent({
          projectPath: p.project, skills: [], name: p.name, provider: p.harness as AgentProvider, model: grant.model, endpointId: grant.endpointId,
          traces: true, load: true, permissionMode: 'bypass', character: 'robot',
        });
      } catch (err) {
        console.error(`[load] ${p.name} of ${p.project} not made: ${(err as Error).message}`);
      }
    }
    engine.start(runId);
  }
  recoverLoad = () => engine.recover(window.unstoppedRunIds());

  /** The owner's click: the main window's own frame, nothing else. */
  const fromWindow = (e: IpcMainInvokeEvent): boolean => {
    const win = deps.getMainWindow();
    // Its top frame too: a subframe shares the window's web contents (the Audit's I-1 at fdd82ca3d).
    return !!win && !win.isDestroyed() && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame;
  };
  const refused = { ok: false as const, error: 'only your click in Tars\'s window does this' };

  ipcMain.handle('load:approval', () => window.standing());
  // A pool as the owner reads it before approving it: its projects, the tasks that would run, the lines refused.
  ipcMain.handle('load:pool', (_e, name: unknown, maxConcurrent: unknown) => window.pool(name, maxConcurrent));
  ipcMain.handle('load:windows', () => window.windows());
  ipcMain.handle('load:approve', (e, input: unknown) => (fromWindow(e) ? window.setStanding((input ?? {}) as Record<string, unknown>) : refused));
  ipcMain.handle('load:withdraw', (e) => {
    if (!fromWindow(e)) return refused;
    window.withdraw();
    feed.refuseHeld('withdrawn');
    return { ok: true };
  });
  ipcMain.handle('load:stop', (e) => (fromWindow(e) ? stopEverything() : refused));
  ipcMain.handle('load:projects', () => window.projects());
  // A project's settings as the Projects view sets them, kept whether its switch is on or off; the switch kept on only
  // when the project can then run. Answered with the project as the view now shows it.
  ipcMain.handle('load:grant', async (e, input: unknown) => {
    if (!fromWindow(e)) return refused;
    const asked = (input ?? {}) as { path?: unknown; remove?: unknown };
    try {
      if (asked.remove === true && typeof asked.path === 'string') {
        writeGrant({ path: asked.path, remove: true }, dirs.grants);
      } else {
        const grant = checkGrant(input, { projects: deps.projects(), endpoints: windowDeps.endpoints() });
        if (typeof grant === 'string') return { ok: false, error: grant };
        writeGrant(await window.settle(grant), dirs.grants);
      }
    } catch (err) {
      return { ok: false, error: `Tars could not save the grant: ${(err as Error).message}` };
    }
    tell();
    return { ok: true, project: await window.project(asked.path as string) };
  });

  tellWindow = tell;
  return {
    window,
    dispose: () => {
      setLoadSandboxResolver(undefined);
      if (tellWindow === tell) tellWindow = undefined;
      readProposals = undefined;
      for (const channel of ['load:approval', 'load:pool', 'load:windows', 'load:approve', 'load:withdraw', 'load:stop', 'load:projects', 'load:grant']) ipcMain.removeHandler(channel);
    },
  };
}
