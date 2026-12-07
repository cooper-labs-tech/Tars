import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  DEFAULT_WINDOW, parseTasksJsonl, planArrivals,
  type LoadHarness, type LoadSplit, type LoadTask, type LoadWindowParams, type RefusedLine,
} from './load-pool';
import { approvedEndpoint, type LoadGrant } from './load-grants';
import type { LoadRunPlan } from './load-engine';
import { writeSecretFileSync } from '../utils/secret-file';
import { checkLimits, LOAD_BOUNDS, readStanding, writeStanding, type LoadLimits, type StandingApproval } from './load-standing';
import { checkProposal, type AcceptAnswer, type LoadRefusalCode } from './load-proposals';
import {
  createRun, loadReportOf, newRunId, readRun, readSnapshot, updateRun, windowBoundAt,
  LOAD_BLOCK_REASONS, type LoadArrival, type LoadBlockReason, type LoadReport, type LoadRunRecord, type LoadSetupResult, type LoadStopReason, type LoadTestResult,
} from './load-run-record';

export type { LoadSetupResult, LoadTestResult };

/**
 * The load window (trace feature C3, 27/11): Tars proposes a window from the newest pool under
 * `~/.tars/load-pools`, the owner approves it with a click in the window, and the run starts from a snapshot of the
 * pool as approved.
 *
 * - **The proposal** reads the pool once, validates every line (load-pool.ts), and checks each project: the owner's
 *   grant (load-grants.ts), opted into traces, a git work tree, its repository public as gh says unless the owner
 *   allowed it by name, and each task's repository among its remotes, its base_commit already in it (nothing is ever
 *   fetched), and a load agent of its project running a harness it accepts. A project that fails is refused whole,
 *   with its reason; a task that fails alone is refused as its line. The load agents are planned: the project's
 *   existing ones first, then one per granted harness, at most max_concurrent a project, named Load N.
 * - **The approval** carries what the card showed: the pool's sha256 and the proposal's id. When the file changed, or
 *   the checks would now give another proposal, it is refused as stale and the card is shown again (the Audit's I-1).
 *   The owner's window values are checked. The bytes approved become the run's snapshot; nothing reads the live file
 *   after it.
 * - **Only the owner's click approves**: approve and grant are reached through the window's IPC alone
 *   (handlers/load-handlers.ts), never an API route, an MCP tool, a token or a message (load-approval-boundary.test.ts).
 * - One window at a time. "Not now" sets a pool aside until its file changes; a pool already run, unchanged, is not
 *   proposed again.
 */

export interface LoadWindowDeps {
  poolsDir: string;
  runsDir: string;
  /**
   * The approvals, in the private folder (`~/.tars-private/load-approved.json`): each approved run's id, pool, snapshot
   * sha256, window and time. A run counts only when it is there: a run record under ~/.tars, which any agent can
   * write, is a record, never an approval.
   */
  approvedFile: string;
  /** Tars's projects: the Projects view lists them, and a pool's project must be one. */
  projects(): string[];
  grants(): LoadGrant[];
  /** The projects opted into traces (traces.projects). */
  tracedProjects(): string[];
  endpoints(): Array<{ id: string; name: string; baseUrl: string; approved?: boolean; approvedBaseUrl?: string; models?: string[] }>;
  /** The fleet's load agents (`load: true`). */
  loadAgents(): Array<{ id: string; name: string; projectPath: string; provider: string; endpointId?: string; model?: string }>;
  /** git in a folder, through safe-git: its output, or a throw. */
  git(cwd: string, args: string[]): Promise<string>;
  /**
   * The keys of a project's git config that hold a credential a load session could read (load-git-credentials.ts, the
   * sandbox plan's I-6): never their values. Throws when the config cannot be read.
   */
  gitCredentials(project: string): Promise<string[]>;
  /** gh, read-only: its output, or a throw. */
  gh(args: string[]): Promise<string>;
  now(): number;
  /** Tells the window the state changed (load:changed). */
  emit(): void;
  /** The engine's start of a window's run (the scheduler): the load agents its pool planned made where missing. */
  startRun?(run: LoadRunRecord, agents: LoadPoolView['agents']): void;
  /** The engine's stop of a run (its sessions stopped where they are). */
  stopRun?(runId: string): void;
  /** The engine still has something of the run under way: a setup, a session or a test (load-engine.ts busy). */
  busy?(runId: string): boolean;
  /** A run's progress as the engine holds it (load-engine.ts): what the windows show, never the run's log. */
  progress?(runId: string): { arrivals: LoadArrival[]; agents: LoadRunRecord['agents'] } | undefined;
  /** Part 4: the owner's standing approval, in the private folder (`~/.tars-private/load-standing.json`). */
  standingFile?: string;
  /** Part 4: the proposals refused, with their codes, in the private folder (`~/.tars-private/load-refused.json`). */
  refusedFile?: string;
  /** Part 4: the free disk and the floor (the heavy runs'), as a proposal is checked. */
  freeDiskGb?(): number | null;
  diskFloorGb?(): number;
  /** Part 4: this Tars's install at the back office (trace-upload.ts), whose proposals it reads; none when it registered nowhere. */
  installId?(): string | undefined;
  /** Part 4: a proposal's window ended, and why: the back office is told (load-proposal-feed.ts). */
  ended?(proposalId: string, reason: LoadStopReason): void;
  /** Part 4: the owner is told a window started, with a way to stop it (load-handlers.ts: a notification, load:windowStarted). */
  notify?(w: { runId: string; proposalId: string; tasks: number; projects: string[]; endsAt: number }): void;
  /**
   * The names of the agents holding a key of Tars's settings whose terminal runs (core/key-holders.ts): no window
   * starts while one does (the owner's decision of 07/12).
   */
  keyHolders?(): string[];
  /** The proposals the feed holds (load-proposal-feed.ts held): a proposal's wait is shown while it is held. */
  heldProposals?(): string[];
  /** A minute of the load clocks (60 000; a test build's DOROTHY_E2E_LOAD_MINUTE_MS): a waiting proposal's next check. */
  minuteMs?: number;
}

/** Why a window waits, in Tars's words: the agents holding a key that run, five named at most, then how many more. */
export function keyWaitLine(names: string[]): string {
  const shown = names.slice(0, 5);
  const more = names.length - shown.length;
  const listed = more > 0 ? `${shown.join(', ')} and ${more} more`
    : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown.join('');
  const one = names.length === 1;
  return `${listed} ${one ? 'holds' : 'hold'} a provider key and ${one ? 'is' : 'are'} running. The window starts once no agent holding a key runs.`;
}

export type Visibility = 'public' | 'allowed_by_name' | 'refused';

/**
 * Where a project stands for load windows, decided once (checkProject) for the Projects view, the switch and the
 * proposal, in this order: one of Tars's projects, traced, a git work tree, no credential in its git config, an
 * endpoint and a model chosen, a harness chosen, a public repository or allowed by name, the switch on.
 */
export const LOAD_PROJECT_STATES = [
  'allowed', 'allowed_by_name', 'off', 'private', 'unknown', 'no_harness', 'no_endpoint', 'git_credentials', 'no_repo', 'traces_off', 'unknown_project',
] as const;
export type LoadProjectState = typeof LOAD_PROJECT_STATES[number];

/** A project's repository as gh says: never asked for a project allowed by name, with traces off or no work tree. */
export type RepoVisibility = 'public' | 'private' | 'unknown' | 'none' | 'not_asked';

/** A project as the Projects view of #672's frames shows it. */
export interface LoadProjectView {
  path: string;
  name: string;
  /** Its GitHub repository, `owner/name`, from its remotes (origin first); null when none is on GitHub. */
  repo: string | null;
  visibility: RepoVisibility;
  traced: boolean;
  /** Its settings as kept, the switch included; null when never set. */
  grant: LoadGrant | null;
  /** Whether a load window may run its tasks now. */
  allowed: boolean;
  state: LoadProjectState;
  /** The line under the project, as the frames word it. */
  reason: string;
  agents: Array<{ id: string; name: string; harness: string; endpointName?: string; model?: string; inWindow: boolean }>;
}

export interface LoadProjectsView {
  projects: LoadProjectView[];
  /** The endpoints a grant may name: approved, at their approved address, with their models. */
  endpoints: Array<{ id: string; name: string; models: string[] }>;
}

/**
 * A pool as a window would run it, decided now: what the owner reads before approving it (`pool`), and what a window
 * the back office proposes takes its tasks and load agents from. Its window is the proposal's, never the pool's.
 */
export interface LoadPoolView {
  pool: string;
  dir: string;
  writtenAt: number;
  sha256: string;
  /** Lines with a task in the file, valid or not. */
  total: number;
  runnable: number;
  counts: { train: number; heldout: number; eval: number; tasks: number };
  /** Each project of the pool, decided as the Projects view decides it (`state`, and `reason` when refused). */
  projects: Array<{ path: string; name: string; repo: string | null; visibility: Visibility; state: LoadProjectState; reason?: string; tasks: number }>;
  /** The tasks that will run, in file order, with every setup line and test command as they will run. */
  /** Each runnable task as it will run: its setup and test, and `network`, the hosts its arrival's egress proxy lets through. */
  tasks: Array<{ n: number; line: number; taskId: string; project: string; split: LoadSplit; capMin: number; setup: string[]; testCmd: string | null; harnesses: LoadHarness[] | null; network: string[] }>;
  refused: RefusedLine[];
  endpoints: Array<{ id: string; name: string; baseUrl: string }>;
  harnesses: LoadHarness[];
  /** The load agents a window of `maxConcurrent` sessions would run: the project's own first, then one per harness. */
  agents: Array<{ name: string; project: string; harness: LoadHarness; existing: boolean; agentId?: string }>;
}

export interface LoadRunView {
  runId: string;
  /** The back office's proposal it runs (part 4). */
  proposalId?: string;
  pool: string;
  snapshotSha256: string;
  approvedAt: number;
  endsAt: number;
  window: LoadWindowParams;
  tasks: number;
  planned: number;
  started: number;
  runningNow: number;
  finishedCount: number;
  blocked: Record<LoadBlockReason, number>;
  blockedArrivals: Array<{ n: number; at: number; taskId: string; project: string; reason: LoadBlockReason; detail?: string }>;
  /** The load agents, each with the task it runs now and what it does: its setup, its session, its test (part 3). */
  agents: Array<{ agentId: string; name: string; project: string; harness: LoadHarness; taskId?: string; split?: LoadSplit; capMin?: number; startedAt?: number; phase?: LoadArrival['phase'] }>;
  /** Each finished task: how it ended and why, its setup, its session's own time, its diff stat and its test (part 3). */
  finished: Array<{
    n: number; taskId: string; project: string; split: LoadSplit; end?: LoadArrival['end']; startedAt?: number; endedAt?: number;
    endDetail?: string; setup?: LoadSetupResult; sessionMs?: number; diffStat?: LoadArrival['diffStat']; test?: LoadTestResult;
  }>;
  stop?: LoadRunRecord['stop'];
}

/** Part 4: a proposal of the back office refused, with its code, kept privately for the window. */
export interface LoadRefusal { proposalId: string; at: number; code: LoadRefusalCode; detail: string }


/** Part 4: the standing approval as it stands, each project checked again, and the pools the owner may approve. */
export interface LoadApprovalView {
  approval?: {
    projects: Array<{ path: string; name: string; state: string; reason?: string }>;
    limits: LoadLimits; pool: { name: string; sha256: string }; approvedAt: number; withdrawnAt?: number;
    /** The pool's bytes are no longer the approved ones: every proposal is refused until a new approval. */
    poolChanged: boolean;
  };
  pools: Array<{ name: string; sha256: string; tasks: number; writtenAt: number }>;
  /** The hard bounds of the limits. */
  bounds: LoadLimits;
}

/** Part 4: the windows the back office's proposals started, and those refused. */
export interface LoadWindowsView {
  running: LoadRunView[];
  /** The last ten ended, newest first. */
  ended: LoadRunView[];
  /** The last twenty refused, newest first. */
  refused: LoadRefusal[];
  /**
   * The proposals held while an agent holding a key runs, since their first check that found one, and why in a line
   * naming the agents the last check found.
   */
  waiting: Array<{ proposalId: string; since: number; detail: string }>;
  today: { windows: number; max: number };
}

const POOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GH_TTL_MS = 10 * 60_000;
const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

interface PoolFile { name: string; dir: string; bytes: Buffer; sha256: string; writtenAt: number }

/** The GitHub repository of a git remote URL, as `owner/name` (github-watch.ts githubRepoOf), lower-cased. */
function githubRepo(url: string): string | undefined {
  const m = url.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : undefined;
}

/** A regular file, never a link: a pool is read from where it is, or not at all. */
function regularFile(p: string): fs.Stats | undefined {
  try {
    const st = fs.lstatSync(p);
    return st.isFile() ? st : undefined;
  } catch {
    return undefined;
  }
}

export function createLoadWindow(deps: LoadWindowDeps) {
  const ghSeen = new Map<string, { at: number; visibility?: string; error?: string }>();
  /** The proposals held because an agent holding a key ran at their last check: since when, and the agents then. */
  const keyWaits = new Map<string, { since: number; names: string[] }>();

  /** The pools, newest written first: real folders, each with a tasks.jsonl that is a regular file. */
  function pools(): Array<{ name: string; writtenAt: number }> {
    let names: string[];
    try { names = fs.readdirSync(deps.poolsDir); } catch { return []; }
    const out: Array<{ name: string; writtenAt: number }> = [];
    for (const name of names) {
      if (!POOL_NAME.test(name)) continue;
      try { if (!fs.lstatSync(path.join(deps.poolsDir, name)).isDirectory()) continue; } catch { continue; }
      const st = regularFile(path.join(deps.poolsDir, name, 'tasks.jsonl'));
      if (st) out.push({ name, writtenAt: st.mtimeMs });
    }
    return out.sort((a, b) => b.writtenAt - a.writtenAt);
  }

  function readPool(name: string): PoolFile | undefined {
    if (!POOL_NAME.test(name)) return undefined;
    const dir = path.join(deps.poolsDir, name);
    try { if (!fs.lstatSync(dir).isDirectory()) return undefined; } catch { return undefined; }
    const st = regularFile(path.join(dir, 'tasks.jsonl'));
    if (!st) return undefined;
    let bytes: Buffer;
    try { bytes = fs.readFileSync(path.join(dir, 'tasks.jsonl')); } catch { return undefined; }
    return { name, dir, bytes, sha256: sha256(bytes), writtenAt: st.mtimeMs };
  }

  async function visibilityOf(repo: string): Promise<{ visibility?: string; error?: string }> {
    const held = ghSeen.get(repo);
    if (held && deps.now() - held.at < GH_TTL_MS) return held;
    let seen: { at: number; visibility?: string; error?: string };
    try {
      const out = JSON.parse(await deps.gh(['repo', 'view', repo, '--json', 'visibility'])) as { visibility?: unknown };
      seen = { at: deps.now(), visibility: String(out.visibility ?? '').toUpperCase() };
    } catch (err) {
      seen = { at: deps.now(), error: (err as Error).message.split('\n')[0].slice(0, 200) };
    }
    ghSeen.set(repo, seen);
    return seen;
  }

  const ok = (p: Promise<unknown>) => p.then(() => true, () => false);

  /** The load agents a window runs now: those of the run under way's arrivals that have not ended. */
  function agentsInWindow(): Set<string> {
    const run = current();
    return new Set((run?.arrivals ?? []).filter(a => a.actualAt !== undefined && !a.blocked && a.endedAt === undefined && a.agentId).map(a => a.agentId!));
  }

  interface ProjectCheck extends LoadProjectView { remotes: Set<string> }

  /**
   * Where a project stands for load windows: the one decision the Projects view, the switch (settle) and the proposal
   * all take, so they never disagree. `grant` is the project's as kept unless one is given (a change to try).
   */
  async function checkProject(project: string, given?: LoadGrant | null, busy: Set<string> = agentsInWindow()): Promise<ProjectCheck> {
    const name = path.basename(project);
    const grant = given !== undefined ? given : (deps.grants().find(g => g.path === project) ?? null);
    const traced = deps.tracedProjects().includes(project);
    const endpoints = deps.endpoints();
    const agents = deps.loadAgents().filter(a => a.projectPath === project).map(a => ({
      id: a.id, name: a.name, harness: a.provider,
      ...(a.endpointId ? { endpointName: endpoints.find(e => e.id === a.endpointId)?.name ?? a.endpointId } : {}),
      ...(a.model ? { model: a.model } : {}), inWindow: busy.has(a.id),
    }));
    let repo: string | null = null;
    let visibility: RepoVisibility = 'not_asked';
    let remotes = new Set<string>();
    const decide = (state: LoadProjectState, reason: string): ProjectCheck => ({
      path: project, name, repo, visibility, traced, grant, allowed: state === 'allowed' || state === 'allowed_by_name', state, reason, agents, remotes,
    });
    if (!deps.projects().includes(project)) return decide('unknown_project', 'Refused: it is not one of your projects in Tars.');
    if (!traced) return decide('traces_off', `Refused: traces are off for ${name}, and a load window runs only projects that are traced. Opt it in first.`);
    if (!(await ok(deps.git(project, ['rev-parse', '--is-inside-work-tree'])))) {
      return decide('no_repo', `Refused: ${name} is not a git work tree, and a load window starts every task at a commit of its repository.`);
    }
    const listed = (await deps.git(project, ['remote', '-v']).catch(() => '')).split('\n')
      .map(l => l.split(/\s+/)).filter(p => p[1]).map(p => ({ remote: p[0], repo: githubRepo(p[1]) })).filter((r): r is { remote: string; repo: string } => !!r.repo);
    remotes = new Set(listed.map(r => r.repo));
    repo = (listed.find(r => r.remote === 'origin') ?? listed[0])?.repo ?? null;
    // A load session reads the project's .git whole, its config included (I-6): a credential there would be its.
    let credentials: string[];
    try {
      credentials = await deps.gitCredentials(project);
    } catch {
      return decide('git_credentials', `Refused: ${name}'s git config could not be read, so nothing tells it holds no credential a load session could read.`);
    }
    if (credentials.length) {
      const shown = credentials.length > 3 ? `${credentials.slice(0, 3).join(', ')} and ${credentials.length - 3} more` : credentials.join(', ');
      return decide('git_credentials', `Refused: ${name}'s git config holds a credential a load session could read (${shown}). Remove it to let a load window run its tasks.`);
    }
    let ghError: string | undefined;
    // A project allowed by name is never asked of gh.
    if (!grant?.allowedByName) {
      if (!repo) visibility = 'none';
      else {
        const seen = await visibilityOf(repo);
        if (seen.error) { visibility = 'unknown'; ghError = seen.error; } else visibility = seen.visibility === 'PUBLIC' ? 'public' : 'private';
      }
    }
    const endpoint = approvedEndpoint(endpoints, grant?.endpointId);
    if (!grant || !endpoint || !grant.model || (endpoint.models?.length && !endpoint.models.includes(grant.model))) {
      return decide('no_endpoint', 'No endpoint yet: choose the endpoint and the model its load agents use, then allow it.');
    }
    if (!grant.harnesses.length) return decide('no_harness', 'No harness yet: choose the harnesses its load agents run, then allow it.');
    if (!grant.allowedByName) {
      const byName = 'Allow it by name to let a load window run its tasks.';
      if (visibility === 'private') return decide('private', `Not allowed: its repository is private. ${byName}`);
      if (visibility === 'none') return decide('unknown', `Not allowed: ${name} has no repository on GitHub, so Tars cannot tell whether it is public. ${byName}`);
      if (visibility === 'unknown') return decide('unknown', `Not allowed: gh could not tell whether ${repo} is public (${ghError}). ${byName}`);
    }
    const runsOn = `Its load agents run on ${endpoint.name}, ${grant.model}.`;
    if (!grant.enabled) return decide('off', `Off: turn load windows on to let a window run its tasks. ${runsOn}`);
    return grant.allowedByName
      ? decide('allowed_by_name', `Allowed by name: you allowed it here. ${runsOn}`)
      : decide('allowed', `Allowed by you; its repository is public. ${runsOn}`);
  }

  /** The Projects view: every project of Tars's as checkProject decides it, and the endpoints a grant may name. */
  async function projects(): Promise<LoadProjectsView> {
    const busy = agentsInWindow();
    const checked = await Promise.all([...new Set(deps.projects())].map(p => checkProject(p, undefined, busy)));
    return {
      projects: checked.map(({ remotes: _remotes, ...view }) => view),
      endpoints: deps.endpoints().filter(e => approvedEndpoint([e], e.id)).map(e => ({ id: e.id, name: e.name, models: e.models ?? [] })),
    };
  }

  /** A grant as it can be kept: its settings as asked, its switch on only when the project can then run. */
  async function settle(grant: LoadGrant): Promise<LoadGrant> {
    const can = await checkProject(grant.path, { ...grant, enabled: true });
    return { ...grant, enabled: grant.enabled && can.allowed };
  }

  /** One project of the Projects view. */
  async function project(projectPath: string): Promise<LoadProjectView> {
    const { remotes: _remotes, ...view } = await checkProject(projectPath);
    return view;
  }

  /** A pool as a window of `maxConcurrent` sessions would run it, every project and task decided now. */
  async function planPool(pool: PoolFile, maxConcurrent: number): Promise<LoadPoolView> {
    const parsed = parseTasksJsonl(pool.bytes.toString('utf8'));
    const grants = deps.grants();
    const taskRefused: RefusedLine[] = [];
    const refuseTask = (t: LoadTask, reason: string) => taskRefused.push({ file: 'tasks.jsonl', line: t.line, reason });
    const byProject = new Map<string, LoadTask[]>();
    for (const t of parsed.tasks) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);

    const projects: LoadPoolView['projects'] = [];
    const runnable: LoadTask[] = [];
    const busy = agentsInWindow();
    for (const [project, tasks] of byProject) {
      // The project as the Projects view decides it: refused whole, with its state and reason, or run.
      const check = await checkProject(project, undefined, busy);
      const { name } = check;
      if (!check.allowed || !check.grant) {
        projects.push({ path: project, name, repo: check.repo ?? tasks.find(t => t.repo)?.repo ?? null, visibility: 'refused', state: check.state, reason: check.reason, tasks: tasks.length });
        continue;
      }
      const grant = check.grant;
      const kept: LoadTask[] = [];
      for (const t of tasks) {
        if (t.repo !== null && !check.remotes.has(t.repo.toLowerCase())) { refuseTask(t, `repo: ${t.repo} is not a remote of ${name}`); continue; }
        if (t.repo === null && !grant.allowedByName) { refuseTask(t, `repo: none, and ${name} is not allowed by name`); continue; }
        // Another of its remotes, not allowed by name: public too, or the task is left out.
        if (t.repo !== null && !grant.allowedByName && t.repo.toLowerCase() !== check.repo) {
          const seen = await visibilityOf(t.repo.toLowerCase());
          if (seen.error || seen.visibility !== 'PUBLIC') { refuseTask(t, `repo: ${t.repo} is ${seen.error ? `of a visibility gh could not tell (${seen.error})` : 'private'}, and ${name} is not allowed by name`); continue; }
        }
        if (!(await ok(deps.git(project, ['cat-file', '-e', `${t.base_commit}^{commit}`])))) {
          refuseTask(t, `base_commit ${t.base_commit.slice(0, 10)} is not in ${name}: nothing is fetched during a window`);
          continue;
        }
        if (t.harnesses && !t.harnesses.some(h => grant.harnesses.includes(h))) {
          refuseTask(t, `harnesses: no load agent of ${name} runs ${t.harnesses.join(' or ')} (it runs ${grant.harnesses.join(', ')})`);
          continue;
        }
        kept.push(t);
      }
      projects.push({ path: project, name, repo: check.repo, visibility: check.state === 'allowed_by_name' ? 'allowed_by_name' : 'public', state: check.state, tasks: kept.length });
      runnable.push(...kept);
    }
    runnable.sort((a, b) => a.line - b.line);

    // The load agents: the project's own first, then one per granted harness, at most max_concurrent a project.
    const existing = deps.loadAgents();
    const used = new Set(existing.map(a => /^Load (\d+)$/.exec(a.name)?.[1]).filter(Boolean).map(Number));
    const nextName = () => { let n = 1; while (used.has(n)) n++; used.add(n); return `Load ${n}`; };
    const agents: LoadPoolView['agents'] = [];
    const endpoints = new Map<string, { id: string; name: string; baseUrl: string }>();
    for (const project of [...new Set(runnable.map(t => t.project))]) {
      const grant = grants.find(g => g.path === project)!;
      const mine = existing.filter(a => a.projectPath === project && grant.harnesses.includes(a.provider as LoadHarness));
      const planned: LoadPoolView['agents'] = mine.map(a => ({ name: a.name, project, harness: a.provider as LoadHarness, existing: true, agentId: a.id }));
      for (const h of grant.harnesses) if (!planned.some(a => a.harness === h)) planned.push({ name: '', project, harness: h, existing: false });
      for (const a of planned.slice(0, maxConcurrent)) agents.push(a.existing ? a : { ...a, name: nextName() });
      const e = approvedEndpoint(deps.endpoints(), grant.endpointId);
      if (e) endpoints.set(e.id, { id: e.id, name: e.name, baseUrl: e.approvedBaseUrl ?? e.baseUrl });
    }

    const refused = [...parsed.refused, ...taskRefused].sort((a, b) => a.line - b.line);
    const counts = { train: 0, heldout: 0, eval: 0, tasks: runnable.length };
    for (const t of runnable) counts[t.split]++;
    return {
      pool: pool.name, dir: pool.dir, writtenAt: pool.writtenAt, sha256: pool.sha256,
      total: parsed.tasks.length + parsed.refused.filter(r => r.line > 0).length, runnable: runnable.length, counts, projects,
      tasks: runnable.map((t, i) => ({ n: i + 1, line: t.line, taskId: t.task_id, project: t.project, split: t.split, capMin: t.time_cap_min, setup: t.setup, testCmd: t.test_cmd, harnesses: t.harnesses, network: t.network })),
      refused, endpoints: [...endpoints.values()], harnesses: [...new Set(agents.map(a => a.harness))], agents,
    };
  }

  /** A pool as the owner reads it before approving it, or none (no such pool, or not one: a link, a name out of the folder). */
  async function pool(name: unknown, maxConcurrent: unknown = DEFAULT_WINDOW.max_concurrent): Promise<LoadPoolView | undefined> {
    const p = typeof name === 'string' ? readPool(name) : undefined;
    if (!p) return undefined;
    const n = typeof maxConcurrent === 'number' && Number.isInteger(maxConcurrent) && maxConcurrent >= 1 && maxConcurrent <= LOAD_BOUNDS.maxConcurrent ? maxConcurrent : DEFAULT_WINDOW.max_concurrent;
    return planPool(p, n);
  }

  /** The tasks a pool's view lets run, from the pool's bytes: what the run takes. */
  function runnableOf(pool: PoolFile, p: LoadPoolView): LoadTask[] {
    const lines = new Set(p.tasks.map(t => t.line));
    return parseTasksJsonl(pool.bytes.toString('utf8')).tasks.filter(t => lines.has(t.line));
  }

  function runView(r: LoadRunRecord): LoadRunView {
    const task = new Map(r.tasks.map(t => [t.taskId, t]));
    const blocked = Object.fromEntries(LOAD_BLOCK_REASONS.map(k => [k, 0])) as Record<LoadBlockReason, number>;
    for (const a of r.arrivals) if (a.blocked) blocked[a.blocked]++;
    const started = r.arrivals.filter(a => a.actualAt !== undefined && !a.blocked);
    const open = started.filter(a => a.endedAt === undefined);
    return {
      runId: r.runId, ...(r.proposalId ? { proposalId: r.proposalId } : {}), pool: r.pool, snapshotSha256: r.snapshotSha256, approvedAt: r.approvedAt, endsAt: r.endsAt, window: r.window,
      tasks: r.tasks.length, planned: r.planned.length, started: started.length, runningNow: open.length, finishedCount: started.length - open.length,
      blocked,
      blockedArrivals: r.arrivals.filter(a => a.blocked).map(a => ({ n: a.n, at: a.actualAt ?? a.plannedAt, taskId: a.taskId, project: task.get(a.taskId)?.project ?? '', reason: a.blocked!, ...(a.blockedDetail ? { detail: a.blockedDetail } : {}) })),
      agents: r.agents.map((g) => {
        const at = open.find(a => a.agentId === g.agentId);
        const t = at ? task.get(at.taskId) : undefined;
        return {
          agentId: g.agentId, name: g.name, project: g.project, harness: g.harness,
          ...(at && t ? { taskId: t.taskId, split: t.split, capMin: t.time_cap_min, startedAt: at.actualAt, ...(at.phase ? { phase: at.phase } : {}) } : {}),
        };
      }),
      finished: started.filter(a => a.endedAt !== undefined).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)).map(a => ({
        n: a.n, taskId: a.taskId, project: task.get(a.taskId)?.project ?? '', split: task.get(a.taskId)?.split ?? 'train',
        end: a.end, startedAt: a.actualAt, endedAt: a.endedAt,
        ...(a.endDetail ? { endDetail: a.endDetail } : {}), ...(a.setup ? { setup: a.setup } : {}),
        ...(a.sessionMs !== undefined ? { sessionMs: a.sessionMs } : {}), ...(a.diffStat ? { diffStat: a.diffStat } : {}),
        ...(a.test ? { test: a.test } : {}),
      })),
      ...(r.stop ? { stop: r.stop } : {}),
    };
  }

  /**
   * An approval, as kept in the private folder: everything a decision about its run reads (the Audit's M1 at
   * fdd82ca3d). The run's record under ~/.tars/load-runs is a log of it, which any agent can write: read for what the
   * window shows of the run as it goes (its arrivals, its agents), never for whether it runs, what it runs or when.
   */
  interface Approval {
    runId: string; pool: string; snapshotSha256: string; window: LoadWindowParams; approvedAt: number;
    /** The snapshot's lines of the tasks approved: with the window, they give the run's tasks and planned arrivals. */
    lines: number[];
    /** The proposal's refusals, as the owner saw them approving (the Audit's Infos on #685: never the log's). */
    refused?: LoadRunRecord['refused'];
    refusedProjects?: LoadRunRecord['refusedProjects'];
    /** The owner's stop, or the window's end or an error, as Tars recorded it. */
    stop?: LoadRunRecord['stop'];
    /** Part 4: approved by the standing approval, for the back office's proposal of this id. */
    approvedBy?: 'owner' | 'standing';
    proposalId?: string;
  }
  function approvals(): Approval[] {
    try {
      const raw = JSON.parse(fs.readFileSync(deps.approvedFile, 'utf8')) as unknown;
      return Array.isArray(raw) ? raw.filter((a): a is Approval => !!a && typeof a.runId === 'string' && typeof a.snapshotSha256 === 'string' && Array.isArray(a.lines)) : [];
    } catch {
      return [];
    }
  }

  /** A run's stop, kept with its approval (where it is read) and copied into its record (its log). */
  function setStop(runId: string, stop: NonNullable<LoadRunRecord['stop']>): void {
    const all = approvals();
    const a = all.find(x => x.runId === runId);
    if (!a || a.stop) return;
    a.stop = stop;
    writeSecretFileSync(deps.approvedFile, `${JSON.stringify(all, null, 2)}\n`);
    try { updateRun(deps.runsDir, runId, r => ({ ...r, stop })); } catch { /* the log may be gone: the stop holds */ }
    // A proposal's window: the back office is told it ended, and why (load-proposal-feed.ts), once.
    if (a.proposalId) deps.ended?.(a.proposalId, stop.reason);
  }

  /** The back office withdrew a proposal: the window running it, if one does, stops where it is. */
  function proposalWithdrawn(proposalId: string): { stopped: boolean } {
    keyWaits.delete(proposalId);
    const a = approvals().find(x => x.proposalId === proposalId && !x.stop);
    if (!a) return { stopped: false };
    setStop(a.runId, { reason: 'withdrawn', at: deps.now() });
    deps.stopRun?.(a.runId);
    deps.emit();
    return { stopped: true };
  }

  /**
   * The back office refused the window's taken answer (a 422: its start more than 5 minutes out of the proposal's span,
   * a clock off): the window must not run unseen there (the Audit's I-2 on #715). It stops at once, its sessions ended,
   * its stop kept, and the refusal is shown in Tars's own words, never the back office's text.
   */
  function notTaken(proposalId: string): { stopped: boolean } {
    const a = approvals().find(x => x.proposalId === proposalId && !x.stop);
    if (!a) return { stopped: false };
    const at = deps.now();
    setStop(a.runId, { reason: 'error', at, detail: 'the back office refused its start' });
    deps.stopRun?.(a.runId);
    noteRefused({ proposalId, at, code: 'invalid', detail: 'the back office refused the window\'s start: this Mac\'s clock may be more than 5 minutes off' });
    deps.emit();
    return { stopped: true };
  }

  const taskRow = (t: LoadTask): LoadRunRecord['tasks'][number] =>
    ({ taskId: t.task_id, line: t.line, project: t.project, split: t.split, train_ok: t.train_ok, harnesses: t.harnesses, time_cap_min: t.time_cap_min });

  /** A run's tasks and planned arrivals, from its verified snapshot, its approved lines and its approved window. */
  const derivedCache = new Map<string, Pick<LoadRunRecord, 'tasks' | 'planned'>>();
  function derivedOf(a: Approval, snapshot: Buffer): Pick<LoadRunRecord, 'tasks' | 'planned'> {
    const held = derivedCache.get(a.runId);
    if (held) return held;
    const lines = new Set(a.lines);
    const tasks = parseTasksJsonl(snapshot.toString('utf8')).tasks.filter(t => lines.has(t.line));
    const derived = { tasks: tasks.map(taskRow), planned: planArrivals(a.window, tasks).map(p => ({ ...p, plannedAt: a.approvedAt + p.offsetMs })) };
    derivedCache.set(a.runId, derived);
    return derived;
  }

  interface ApprovedRun { run: LoadRunRecord; intact: boolean; log?: LoadRunRecord }

  /**
   * The runs the owner approved, newest first, each as its approval and its snapshot say, its progress as the engine
   * holds it. Its record (the log) is read only to check it against the approval: it adds nothing the card shows.
   * `intact` is false when its snapshot is no longer the bytes approved.
   */
  function approvedRuns(): ApprovedRun[] {
    // Newest first; at the same moment, the one approved later in the file.
    return approvals().map((a, i) => ({ a, i })).sort((x, y) => y.a.approvedAt - x.a.approvedAt || y.i - x.i).map(({ a }) => {
      let log: LoadRunRecord | undefined;
      try { log = readRun(deps.runsDir, a.runId); } catch { log = undefined; }
      const progress = deps.progress?.(a.runId);
      const snapshot = readSnapshot(deps.runsDir, a.runId);
      const intact = !!snapshot && sha256(snapshot) === a.snapshotSha256;
      const derived = intact ? derivedOf(a, snapshot!) : { tasks: [], planned: [] };
      const run: LoadRunRecord = {
        version: 1, runId: a.runId, pool: a.pool, poolDir: log?.poolDir ?? '', writtenAt: log?.writtenAt ?? a.approvedAt, snapshotSha256: a.snapshotSha256,
        approvedAt: a.approvedAt, approvedBy: a.approvedBy ?? 'owner', ...(a.proposalId ? { proposalId: a.proposalId } : {}),
        window: a.window, endsAt: a.approvedAt + a.window.window_min * 60_000,
        // The refusals from the approval, the progress from the engine: the log under ~/.tars shows the card nothing.
        ...derived, refused: a.refused ?? [], refusedProjects: a.refusedProjects ?? [],
        arrivals: progress?.arrivals ?? [], agents: progress?.agents ?? [], worktrees: [],
        ...(a.stop ? { stop: a.stop } : {}),
      };
      return { run, intact, log };
    });
  }

  /**
   * The run under way: one the owner approved and did not stop, its snapshot still the bytes approved, its record
   * still giving the tasks and planned arrivals they make (else it stops, with an error), until its window's end.
   */
  function current(): LoadRunRecord | undefined {
    const now = deps.now();
    for (const { run, intact, log } of approvedRuns()) {
      if (run.stop) continue;
      // The why of "Stopped at <time>: <why>", as the frames word a stop.
      const error = !intact ? 'its snapshot was changed or removed after your approval'
        : !log || JSON.stringify(log.tasks) !== JSON.stringify(run.tasks) || JSON.stringify(log.planned) !== JSON.stringify(run.planned)
          ? 'its run record was changed after your approval'
          : undefined;
      if (error) {
        setStop(run.runId, { reason: 'error', at: now, detail: error });
        deps.stopRun?.(run.runId);
        continue;
      }
      if (now >= run.endsAt) {
        // Its time is over: nothing new starts (isRunning). What started finishes within its caps, and the window's
        // end (`ended`) is posted once the last of it has ended, never while one runs (API.md § 9.5): until then it
        // is still the window, and another proposal is refused `window_running`. At its bound, what still runs is
        // stopped (load-run-record.ts windowBoundAt).
        const left = deps.busy?.(run.runId) ?? false;
        if (left && now < windowBoundAt(run.endsAt, run.tasks.map(t => t.time_cap_min))) return run;
        if (left) {
          deps.stopRun?.(run.runId);
          setStop(run.runId, { reason: 'window_end', at: now, detail: 'what still ran at its bound was stopped' });
          continue;
        }
        setStop(run.runId, { reason: 'window_end', at: now });
        continue;
      }
      return run;
    }
    return undefined;
  }

  /** A window started: its private approval, its record and snapshot, the engine armed. */
  function startWindow(pool: PoolFile, proposal: LoadPoolView, window: LoadWindowParams, tasks: LoadTask[], agents: LoadPoolView['agents'], by: { approvedBy: 'standing'; proposalId: string }): LoadRunRecord {
    const now = deps.now();
    const record: LoadRunRecord = {
      version: 1, runId: newRunId(now), pool: pool.name, poolDir: pool.dir, writtenAt: pool.writtenAt, snapshotSha256: pool.sha256,
      approvedAt: now, approvedBy: by.approvedBy, proposalId: by.proposalId, window, endsAt: now + window.window_min * 60_000,
      tasks: tasks.map(taskRow),
      refused: proposal.refused,
      refusedProjects: proposal.projects.filter(p => p.visibility === 'refused').map(p => ({ path: p.path, reason: p.reason ?? '', tasks: p.tasks })),
      planned: planArrivals(window, tasks).map(a => ({ ...a, plannedAt: now + a.offsetMs })),
      arrivals: [], agents: [], worktrees: [],
    };
    // The approval first, where no agent is handed it, with all a decision about the run reads; then the record (its
    // log) and the snapshot.
    const approval: Approval = {
      runId: record.runId, pool: record.pool, snapshotSha256: record.snapshotSha256, window: record.window, approvedAt: now, lines: tasks.map(t => t.line),
      refused: record.refused, refusedProjects: record.refusedProjects, approvedBy: by.approvedBy, proposalId: by.proposalId,
    };
    writeSecretFileSync(deps.approvedFile, `${JSON.stringify([...approvals(), approval], null, 2)}\n`);
    createRun(deps.runsDir, record, pool.bytes);
    // The engine (load-engine.ts): the load agents the proposal planned made where missing, then the arrivals armed.
    deps.startRun?.(record, agents);
    deps.emit();
    return record;
  }

  // ── Part 4: the owner's standing approval, and the back office's proposals ──────────────────────────────────────

  const DAY_MS = 24 * 60 * 60_000;
  const standingNow = (): StandingApproval | undefined => (deps.standingFile ? readStanding(deps.standingFile) : undefined);
  /** Each project as a standing approval takes it: allowed, its repository public (never one allowed by name). */
  async function standingCheck(project: string, busy?: Set<string>): Promise<{ path: string; name: string; state: string; repo: string | null; allowed: boolean; reason?: string }> {
    const c = await checkProject(project, undefined, busy);
    const allowed = c.allowed && c.state === 'allowed';
    const reason = allowed ? undefined : c.state === 'allowed_by_name' ? 'its repository is not public: a standing approval takes public repositories only' : c.reason;
    return { path: project, name: c.name, state: c.state, repo: c.repo ?? null, allowed, ...(reason ? { reason } : {}) };
  }
  const windowsInLastDay = (now: number) => approvals().filter(x => x.approvedBy === 'standing' && x.approvedAt > now - DAY_MS).length;
  /**
   * The owner's acts, counted: a proposal's decision waits on gh and git (seconds), and one begun before a Stop, a
   * withdrawal or a new approval neither starts its window nor is held after it (the Audit's M1 on #705).
   */
  const ownerActs = { stopped: 0, withdrawn: 0, approved: 0 };
  function actedSince(before: typeof ownerActs): { code: 'withdrawn' | 'stopped'; detail: string } | undefined {
    if (ownerActs.withdrawn !== before.withdrawn) return { code: 'withdrawn', detail: 'the approval was withdrawn while the proposal was checked' };
    if (ownerActs.approved !== before.approved) return { code: 'withdrawn', detail: 'the approval changed while the proposal was checked: propose it again' };
    if (ownerActs.stopped !== before.stopped) return { code: 'stopped', detail: 'the owner stopped the windows while the proposal was checked' };
    return undefined;
  }

  /** The standing approval as it stands now, each project checked again, and the pools the owner may approve. */
  async function standing(): Promise<LoadApprovalView> {
    const poolViews = pools().map(p => readPool(p.name)).filter((p): p is PoolFile => !!p)
      .map(p => ({ name: p.name, sha256: p.sha256, tasks: parseTasksJsonl(p.bytes.toString('utf8')).tasks.length, writtenAt: p.writtenAt }));
    const a = standingNow();
    if (!a) return { pools: poolViews, bounds: LOAD_BOUNDS };
    const busy = agentsInWindow();
    const projectsNow = await Promise.all(a.projects.map(p => standingCheck(p, busy)));
    return {
      approval: {
        projects: projectsNow.map(p => ({ path: p.path, name: p.name, state: p.state, ...(p.reason ? { reason: p.reason } : {}) })),
        limits: a.limits, pool: a.pool, approvedAt: a.approvedAt, ...(a.withdrawnAt !== undefined ? { withdrawnAt: a.withdrawnAt } : {}),
        poolChanged: readPool(a.pool.name)?.sha256 !== a.pool.sha256,
      },
      pools: poolViews, bounds: LOAD_BOUNDS,
    };
  }

  /** The owner's click: the standing approval, set only with every project allowed, the pool as shown, the limits in bounds. */
  async function setStanding(input: { projects?: unknown; limits?: unknown; pool?: unknown; sha256?: unknown }): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!deps.standingFile) return { ok: false, error: 'no standing approval here' };
    const limits = checkLimits(input.limits);
    if (typeof limits === 'string') return { ok: false, error: limits };
    if (!Array.isArray(input.projects) || input.projects.length === 0 || !input.projects.every(p => typeof p === 'string')) return { ok: false, error: 'projects: a list of Tars\'s projects' };
    const asked = [...new Set(input.projects as string[])];
    const known = new Set(deps.projects());
    // What the owner approves is checked as it is now, never from the cache.
    ghSeen.clear();
    for (const p of asked) {
      if (!known.has(p)) return { ok: false, error: `${path.basename(p)} is not one of Tars's projects` };
      const c = await standingCheck(p);
      if (!c.allowed) return { ok: false, error: `${c.name}: ${c.reason ?? c.state}` };
    }
    // The bytes shown, else nothing: a pool changed since it was shown is never approved unseen.
    const pool = typeof input.pool === 'string' ? readPool(input.pool) : undefined;
    if (!pool || typeof input.sha256 !== 'string' || pool.sha256 !== input.sha256) return { ok: false, error: 'the pool changed since it was shown: look at it again' };
    // A task whose id is not of the contract's form: its sessions' uploads would be refused (`loadTaskId`, API.md § 5).
    const badId = parseTasksJsonl(pool.bytes.toString('utf8')).refused.find(r => r.reason.startsWith('task_id:'));
    if (badId) return { ok: false, error: `line ${badId.line}: ${badId.reason}` };
    writeStanding(deps.standingFile, { version: 1, projects: asked, limits, pool: { name: pool.name, sha256: pool.sha256 }, approvedAt: deps.now() });
    ownerActs.approved++;
    deps.emit();
    return { ok: true };
  }

  /** The proposals refused, newest last, in the private folder (the last 50). */
  function refusedList(): LoadRefusal[] {
    if (!deps.refusedFile) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(deps.refusedFile, 'utf8')) as unknown;
      return Array.isArray(raw) ? raw.filter((r): r is LoadRefusal => !!r && typeof r.code === 'string' && typeof r.at === 'number') : [];
    } catch {
      return [];
    }
  }
  function noteRefused(r: LoadRefusal): void {
    if (!deps.refusedFile) return;
    fs.mkdirSync(path.dirname(deps.refusedFile), { recursive: true, mode: 0o700 });
    writeSecretFileSync(deps.refusedFile, `${JSON.stringify([...refusedList(), r].slice(-50), null, 2)}\n`);
  }

  /**
   * A proposal of the back office: checked against the standing approval and the machine (load-proposals.ts), every
   * field, then a window started on the approved pool's tasks of its projects, and the owner told; or refused, its
   * code kept for the window and the back office.
   */
  async function accept(raw: unknown): Promise<AcceptAnswer> {
    const before = { ...ownerActs };
    // Each repository's visibility asked again, never the 10 minutes' cache: a repository made private since is
    // never run (a few gh calls a proposal, at most 20 open at once at the back office).
    ghSeen.clear();
    const a = standingNow();
    const live = a ? readPool(a.pool.name) : undefined;
    const busy = agentsInWindow();
    // Each approved project as it is now, with the endpoint and model its grant runs (the private grants file).
    const grants = deps.grants();
    const projectsNow = a ? await Promise.all(a.projects.map(async p => {
      const c = await standingCheck(p, busy);
      const g = grants.find(x => x.path === p);
      return { path: p, allowed: c.allowed, ...(c.reason ? { reason: c.reason } : {}), endpointId: g?.endpointId ?? null, model: g?.model ?? null };
    })) : [];
    const now = deps.now();
    const refuse = (code: LoadRefusalCode, detail: string, id?: string) => {
      if (id) keyWaits.delete(id);
      noteRefused({ proposalId: id ?? '', at: now, code, detail });
      deps.emit();
      return { ok: false as const, code, detail, ...(id ? { id } : {}) };
    };
    const checked = checkProposal(raw, {
      installId: deps.installId?.(), now,
      standing: a, poolSha256Now: live?.sha256, projects: projectsNow, windowRunning: !!current(), windowsInLastDay: windowsInLastDay(now),
      freeDiskGb: deps.freeDiskGb ? deps.freeDiskGb() : null, diskFloorGb: deps.diskFloorGb ? deps.diskFloorGb() : 15,
    });
    if (checked.ok === false) return refuse(checked.code, checked.detail, checked.id);
    // The owner's Stop, withdrawal or new approval while the projects were checked: neither held nor taken.
    let acted = actedSince(before);
    if (acted) return refuse(acted.code, acted.detail, checked.id);
    // Held until it may start: not refused, and nothing kept.
    if (checked.ok === 'later') {
      keyWaits.delete(checked.id);
      return checked;
    }
    // The pool as it runs now, its load agents at most the proposal's max_concurrent a project.
    const plan = await planPool(live!, checked.window.max_concurrent);
    const tasks = runnableOf(live!, plan).filter(t => checked.projects.includes(t.project));
    if (tasks.length === 0) return refuse('project_not_ready', 'no task of the approved pool can run in these projects', checked.id);
    const agents = plan.agents.filter(x => checked.projects.includes(x.project));
    // Again after the plan's wait; nothing is awaited from here to the window's start.
    acted = actedSince(before);
    if (acted) return refuse(acted.code, acted.detail, checked.id);
    // No window starts while an agent holding a key runs (the owner's decision of 07/12): held, never refused, and
    // checked again a minute on, until none runs or the proposal is too late. After the last wait, so one started
    // while the pool was planned is seen.
    const holding = deps.keyHolders?.() ?? [];
    if (holding.length > 0) {
      const at = deps.now();
      keyWaits.set(checked.id, { since: keyWaits.get(checked.id)?.since ?? at, names: holding });
      console.log(`[load] proposal ${checked.id} waits: ${holding.length} agent${holding.length === 1 ? '' : 's'} holding a key run${holding.length === 1 ? 's' : ''}`);
      deps.emit();
      return { ok: 'later', id: checked.id, at: at + (deps.minuteMs ?? 60_000) };
    }
    keyWaits.delete(checked.id);
    const record = startWindow(live!, plan, checked.window, tasks, agents, { approvedBy: 'standing', proposalId: checked.id });
    deps.notify?.({ runId: record.runId, proposalId: checked.id, tasks: tasks.length, projects: [...new Set(tasks.map(t => path.basename(t.project)))], endsAt: record.endsAt });
    // When the window started, by Tars's clock: the taken answer says it (API.md § 9.5).
    return { ok: true, runId: record.runId, id: checked.id, startedAt: record.approvedAt };
  }

  /**
   * The owner's acts, the stop button or the withdrawal of the approval: every window not stopped ends at once, its
   * stop answered. Never the back office's withdrawal of a proposal (proposalWithdrawn), whose stop goes unanswered.
   */
  function stopAll(reason: 'switch' | 'approval_withdrawn' = 'switch'): { ok: true } {
    ownerActs.stopped++;
    // Every proposal held is refused with it (load-handlers.ts stopEverything): none waits any more.
    keyWaits.clear();
    current();
    const at = deps.now();
    for (const x of approvals().filter(y => !y.stop)) {
      setStop(x.runId, { reason, at });
      deps.stopRun?.(x.runId);
    }
    deps.emit();
    return { ok: true };
  }

  /**
   * An agent holding a key started (core/key-holders.ts, a terminal of its opened with one): the window, if one runs,
   * ends `key_holder` (the owner's decision of 07/12), its sessions stopped and every step in flight killed, as at the
   * disk floor (stopRun, the engine's stop). A window past its time whose sessions still finish is still the window
   * (current), and ends with them. The back office is told `stopped` (load-proposal-feed.ts STOP_CODES).
   */
  function keyHolderStarted(name: string): { ended?: string } {
    const run = current();
    if (!run) return {};
    setStop(run.runId, { reason: 'key_holder', at: deps.now(), detail: `${name} holds a provider key and started.` });
    deps.stopRun?.(run.runId);
    console.log(`[load] ${run.runId} ends: an agent holding a key started`);
    deps.emit();
    return { ended: run.runId };
  }

  /** The owner withdraws the standing approval: every window ends, and nothing runs until a new approval. */
  function withdraw(): { ok: true } {
    ownerActs.withdrawn++;
    stopAll('approval_withdrawn');
    const a = standingNow();
    if (a && deps.standingFile && a.withdrawnAt === undefined) writeStanding(deps.standingFile, { ...a, withdrawnAt: deps.now() });
    deps.emit();
    return { ok: true };
  }

  /** The proposals waiting on agents holding a key, those the feed still holds (else gone with it), oldest first. */
  function waitingNow(): LoadWindowsView['waiting'] {
    const held = deps.heldProposals ? new Set(deps.heldProposals()) : undefined;
    return [...keyWaits].filter(([id]) => !held || held.has(id)).sort((a, b) => a[1].since - b[1].since)
      .map(([proposalId, w]) => ({ proposalId, since: w.since, detail: keyWaitLine(w.names) }));
  }

  /** The windows: the one running, the last ended, the proposals refused, the ones waiting, and the day's count. */
  async function windows(): Promise<LoadWindowsView> {
    const running = current();
    const now = deps.now();
    return {
      running: running ? [runView(running)] : [],
      ended: approvedRuns().map(x => x.run).filter(r => r.stop).slice(0, 10).map(runView),
      refused: refusedList().slice(-20).reverse(),
      waiting: waitingNow(),
      today: { windows: windowsInLastDay(now), max: standingNow()?.limits.maxWindowsPerDay ?? 0 },
    };
  }

  /**
   * What the engine runs (load-engine.ts): the run's window, its approved tasks whole and its planned arrivals, from
   * the private approval and the verified snapshot alone; none for a run not approved or whose snapshot changed.
   */
  function runPlan(runId: string): LoadRunPlan | undefined {
    const a = approvals().find(x => x.runId === runId);
    const snapshot = a ? readSnapshot(deps.runsDir, a.runId) : undefined;
    if (!a || !snapshot || sha256(snapshot) !== a.snapshotSha256) return undefined;
    const lines = new Set(a.lines);
    return {
      runId: a.runId, ...(a.proposalId ? { proposalId: a.proposalId } : {}),
      endsAt: a.approvedAt + a.window.window_min * 60_000, window: { max_concurrent: a.window.max_concurrent },
      tasks: parseTasksJsonl(snapshot.toString('utf8')).tasks.filter(t => lines.has(t.line)),
      planned: derivedOf(a, snapshot).planned.map(p => ({ n: p.n, taskId: p.taskId, plannedAt: p.plannedAt })),
    };
  }

  /** Whether the run is the one under way. */
  const isRunning = (runId: string): boolean => {
    const run = current();
    // Past its time it is still the window while its tasks finish, but nothing new starts.
    return run?.runId === runId && deps.now() < run.endsAt;
  };

  /** The engine ends a run (an error it met), its stop kept with the approval. */
  function endRun(runId: string, stopped: NonNullable<LoadRunRecord['stop']>): void {
    setStop(runId, stopped);
    deps.emit();
  }

  /** The runs approved and not stopped: at a start, those a quit or a crash cut. */
  const unstoppedRunIds = (): string[] => approvals().filter(a => !a.stop).map(a => a.runId);

  /**
   * A proposal's report (API.md § 9.6), counted from its run's record (load-run-record.ts loadReportOf), and whether
   * it is final: nothing of its run still runs (a session still ending after a Stop is not). None for a proposal no
   * window of this install ran, or whose record is gone.
   */
  function reportOf(proposalId: string): { final: boolean; report: LoadReport } | undefined {
    const a = approvals().find(x => x.proposalId === proposalId);
    const run = a ? readRun(deps.runsDir, a.runId) : undefined;
    if (!a || !run) return undefined;
    // The stop as kept with the approval: the record's copy of it may have failed to be written.
    return { final: !(deps.busy?.(a.runId) ?? false), report: loadReportOf({ ...run, ...(a.stop ? { stop: a.stop } : {}) }) };
  }

  return { projects, project, settle, pool, runPlan, isRunning, endRun, unstoppedRunIds, standing, setStanding, accept, stopAll, keyHolderStarted, withdraw, windows, proposalWithdrawn, notTaken, reportOf };
}

export type LoadWindow = ReturnType<typeof createLoadWindow>;
