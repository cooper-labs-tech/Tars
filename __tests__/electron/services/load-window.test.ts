import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { checkGrant, readGrants, writeGrant, type LoadGrant } from '../../../electron/services/load-grants';
import { createLoadWindow, type LoadWindowDeps } from '../../../electron/services/load-window';
import { readRun, updateRun, type LoadArrival } from '../../../electron/services/load-run-record';
import { planArrivals } from '../../../electron/services/load-pool';
import { seedOf } from '../../../electron/services/load-proposals';
import { hasPosixModes } from '../../setup/platform-limits';

/**
 * The load window's pool, approval and run record (trace feature C3, 27/11), and the owner's grants. Since part 4
 * (01/12) there is no card: the owner approves a pool once, with limits (S1 to S6), and the back office proposes the
 * windows; the card's cases that still hold are kept below, reworded where the card was their way in.
 *
 * How it fails, written before the code:
 *
 * The grants (`~/.tars-private/load-grants.json`, written by the window alone):
 *  G1. A grant is taken for a path that is no Tars project, an endpoint that does not exist or is not approved, a
 *      model the endpoint does not serve, a harness outside the endpoint harnesses (claude above all) or none.
 *  G2. The file is written readable by others, or not in the private folder; a removal leaves the grant.
 *  G3. A file edited by hand with a bad entry stops every grant from being read, or throws.
 *  Added before their code, for the Projects view of #672's frames (94d36a2bb, 27/11):
 *  G4. A project's settings are lost while its switch is off: the endpoint, model and harnesses chosen for a private
 *      project before it is allowed by name, or a harness chosen before any endpoint (a grant with no endpoint yet is
 *      refused); or a model is taken with no endpoint, or a switch that is not true or false.
 *  G5. The switch is held on for a project that cannot run: traces off, no endpoint or model, no harness, a private
 *      repository or one gh cannot tell, not allowed by name (withdrawing the name). It must be kept off, its
 *      settings kept, and the view say why.
 *  V1. The Projects view leaves out a project of Tars's, or does not give, for each: its repository, its visibility
 *      as gh says (gh never asked for a project allowed by name or with traces off), whether it is traced, its
 *      settings as kept, whether it is allowed, its state and the reason line the frames show; the approved endpoints
 *      with their models (an endpoint not approved offered); its load agents with their harness, endpoint, model and
 *      whether a window runs them now.
 *  V2. The view and the pool decide a project differently: one allows what the other refuses, or they give another
 *      state or reason.
 *
 * The pool, as the owner sees it before approving it (`pool`) and as a window runs it:
 *  P1. A symlinked pool or tasks.jsonl, or a name leading out of the pools folder, is read or approved (a path to
 *      anything on the machine).
 *  P2. A project is taken without a grant, not opted into traces, with no repository and not allowed by name, with a
 *      repository its remotes do not name, private and not allowed by name, or whose visibility gh could not tell;
 *      a refused project's tasks are not all left out, or its reason is not said.
 *  P3. A task whose base_commit is not in its project is taken (fetching it is never an answer: no network during a
 *      window), or one whose harnesses no load agent of its project runs.
 *  P4. A refused line of the file is not in the pool's view with its line and reason.
 *  P5. The counts by split, the runnable count, the load agents planned (one per granted harness, the existing ones
 *      reused, at most the window's max_concurrent a project, named Load N) or the setup and test lines are not what
 *      the owner sees; or the pool's own window.json still decides a window (the back office proposes it now).
 *  P11. (The sandbox plan's C4, written before the code.) The hosts a task may reach through its arrival's egress
 *      proxy (its `network`, in the bytes the approval hashes) are not in the pool's view the owner reads before
 *      approving, each task's own.
 *
 * The window (the owner's approval through the window's IPC alone, load-approval-boundary.test.ts; the window from a
 * proposal checked against it):
 *  A1. A project that cannot run now (its traces off) is approved. (The hash shown and the limits: S1.)
 *  A3. The snapshot is not the bytes approved, its sha256 not theirs, or the run reads the live file after approval:
 *      an edit after it changes the run.
 *  A4. The run record lacks the planned arrivals (from the window's seed, the same as planArrivals gives), the window
 *      as proposed, the snapshot's sha256, who approved and which proposal, the runnable tasks with their split and
 *      train_ok, or the refusals; or a second window runs beside it (S2).
 *  A5. The Stop records nothing, or its reason is not the switch.
 *  A6. A run record written by anything but the approval (an agent can write ~/.tars) is taken for a window: it shows
 *      as running, blocks the next approval, or would be run. Only a run the owner approved counts, as kept in the
 *      private folder (its id, its snapshot's sha256 and its window); and a snapshot changed after the approval stops
 *      its run with an error, never runs it.
 *  A7. (The Audit's M1 at fdd82ca3d, written before its fix.) A run's state is read from its record under
 *      ~/.tars/load-runs, which any agent can write: a stop removed from a stopped run's record lifts the owner's stop;
 *      a stop an agent writes there stops the run; a `planned` or `tasks` edited there is what the run follows. The
 *      owner's stop is kept with the approval, in the private folder; the tasks and the planned arrivals come from the
 *      verified snapshot, the approved task lines and the approved window; a record that disagrees with them stops its
 *      run with an error. The record is a log of the run, read for nothing a decision needs.
 *  A8. (The Audit's Infos on #685 at d43af8072, written before their code.) The windows show the record's arrivals and
 *      agents as any agent wrote them (false progress), or its refusals: the running view takes the progress from the
 *      engine (deps.progress) and the refusals from the approval, and an edited record changes nothing it shows.
 *  A9. (Part 3, written before its code.) The windows cannot tell what a running task does (its setup, its session,
 *      its test) or how a finished one went: its setup (passed, failed at a line, at its cap), its session's own time,
 *      its diff stat, its test (passed, failed, at its cap, not run and why, the slot's wait) and why it ended.
 * Part 4, the owner's decision of 01/12 (one standing approval; the back office proposes windows), written before the
 * code:
 *  S1. The standing approval is set with a project that is not allowed (its repository private, no grant), or one the
 *      owner allowed by name (a private repository: a standing approval takes public ones only), a pool
 *      whose bytes are not the ones shown, or limits past the hard bounds or not whole; or it is not kept in the
 *      private folder; or a copy planted under ~/.tars counts as an approval.
 *  S2. A proposal is taken past the approval or the machine (load-proposals.test.ts holds each code), or its refusal
 *      is not kept, with its code, where the window can show it; or one not open yet (before its notBefore) is
 *      refused, or kept as a refusal, instead of held.
 *  S3. A taken proposal does not run the approved pool's tasks of its projects, on the bytes approved, as a run the
 *      standing approval approved (with the proposal's id), or the engine is not armed, or the owner is not told
 *      (with a way to stop it).
 *  S4. The windows of the last 24 hours are not counted from the private approvals, so the day's limit can be
 *      passed.
 *  S5. The stop button leaves a window running, or a stop that the approval's withdrawal makes leaves one running or
 *      the approval standing; after a withdrawal a proposal is taken.
 *  S6. A proposal's window ends (its end, a stop, a withdrawal, an error) and the back office is not told, or told
 *      twice, or without why; the back office's withdrawal of a proposal leaves the window it runs running, or stops
 *      another.
 *  S7. (The Audit's M1 on #705 at 061510027, written before its fix.) A proposal is being decided (its projects'
 *      check asks gh, the pool's plan asks git: seconds) when the owner stops, withdraws or approves anew, and its
 *      window starts after that act, on the approval as it was read; or one not open yet is held after the Stop
 *      refused the held ones. Nothing may start or be held after the act: the proposal is answered `stopped` after a
 *      Stop, `withdrawn` after a withdrawal or a new approval (the approval it was checked against is gone), its
 *      refusal kept; and the approval stays after a Stop, so the next proposal is taken.
 * (#715's contract and the Audit's L1 and I-2 on it, 01/12, written before the code:)
 *  S10. A pool holding a task whose id is not of the contract's form is approved: a load session's upload would name
 *      it (`loadTaskId`) and be refused. It must be refused at approval, the line named.
 *  S11. A taken proposal's answer does not say when its window started (`startedAt`, required with `taken`: the back
 *      office answers 422 without it), or says another moment than the window's own start; or the engine's plan does
 *      not carry the proposal's id, which its sessions' traces are marked with.
 *  S12. The back office refuses Tars's taken answer (a 422: a clock more than 5 minutes off): the window runs on,
 *      unseen there. It must stop at once, its sessions ended and its stop kept, and the refusal be shown, with a
 *      reason of Tars's own words, never the back office's text.
 * A window's end (the orchestrator's decision of 01/12, API.md § 9.5 "When a window ends", written before the code):
 *  S13. At `endsAt` the window's stop (`ended`) is posted while its sessions and tests still run, so the proposer would
 *      close its serving under them; or something new starts after it; or another window is taken while its tasks run.
 *      Its stop must come once its last task has ended (the engine has nothing under way), and not before.
 *  S14. Something of it still runs at its bound, `endsAt` + 12 minutes + 3 times its tasks' longest `time_cap_min`
 *      (after a sleep, a step that outlived its cap): it must be stopped there and the window end, and not before.
 *  S15. (The Audit's I-1 on #705 at 36a914db5, written before its code.) A sleep through the bound: the wall clock
 *      wakes past it while the engine's timer has not fired (its clock stopped with the machine), and the task is
 *      still under way. The window's first read after waking (its 5 s watch, or the wake itself, B9) must stop it and
 *      end the window, on the wall clock alone.
 *  S16. (A window's report, #705's item 7, API.md § 9.6; written before the code.) A proposal's counts are said final
 *      while something of its run still runs (a session ending after a Stop), or not counted from its run record's
 *      arrivals; or a proposal no window ran is given counts.
 *  S17. (The Audit's I-1 on #728, written before the code.) stopAll, the owner's acts (the Stop, the withdrawal of the
 *      approval), takes 'withdrawn' too, the back office's own withdrawal, whose stop is never answered: an owner's act
 *      called with it would go up unanswered. Nothing calls it so today, so the red is the type check, run here on a
 *      snippet with TypeScript's compiler (the tests themselves are not type-checked).
 *  S18. (The sandbox plan's I-6, the Audit's second read; written before the code.) A project whose git config holds a
 *      credential a load session could read (load-git-credentials.ts finds the keys) still shows allowed, holds its
 *      switch, is approved, or has its next proposal taken; or one whose config cannot be read is; or the refusal
 *      names no key, or a value; or the check is made at the approval only, so a credential added since is let through.
 *  S19. (The owner's decision of 07/12, written before the code.) A window starts while an
 *      agent holding a key of Tars's settings runs (its terminal open, core/key-holders.ts). It must wait: the proposal
 *      held, never refused (the back office's list has no code for it, and a refused proposal is lost), and checked
 *      again a minute later, until no such agent runs or its notAfter passes (then `too_late`). It fails if the
 *      window starts anyway, or the proposal is refused, or held with no check a minute on; if an agent holding a key
 *      that starts while the pool is planned (the last wait) lets the window start beside it; if a refusal of the
 *      proposal's own (past the approval, a window running, the disk, too late) is held instead of refused; if the
 *      window does not say why it waits, in Tars's words, naming the agents, or names one holding none; or if that
 *      line stays once the proposal is taken, refused, withdrawn by the back office, after the owner's Stop, or once
 *      the feed no longer holds it.
 *  S20. (The owner's decision of 07/12 for a window's whole length, written before the code.) S19 holds a window's
 *      start only: an agent holding a key that starts while a window runs (woken, started by an orchestrator or a
 *      bot, the owner's click, a restart, or a start still in flight at the check) runs beside it for up to 1440
 *      minutes. A window ends when an agent holding a key starts, as the disk floor ends it: its stop recorded
 *      (`key_holder`, saying which agent), the back office told, its sessions stopped and every step in flight killed
 *      (stopRun, the engine's stop). It fails if the window runs on; if a window past its time whose sessions still
 *      finish (still the window) runs on; if a window already ended is stopped again or its reason rewritten; if
 *      something is stopped or recorded while no window runs; or if the stop does not say why, naming the agent.
 */

let dir: string;
let projects: Record<string, string>;
let grantsFile: string;

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const HEAD = 'c'.repeat(40);
const MISSING = 'd'.repeat(40);
const ENDPOINT = { id: 'ep-1', name: 'Shared host', baseUrl: 'http://127.0.0.1:9/v1', approved: true, approvedBaseUrl: 'http://127.0.0.1:9/v1', models: ['open-coder-1'] };

function line(over: Record<string, unknown>): string {
  return JSON.stringify({
    task_id: 't', project: projects.pub, repo: 'example-org/pub', base_commit: HEAD, prompt: 'Fix it.', setup: ['npm ci'], test_cmd: 'npm test',
    time_cap_min: 30, harnesses: null, weight: 1, max_runs: 2, split: 'train', train_ok: true, ...over,
  });
}

function writePool(name: string, lines: string[], window?: Record<string, unknown>, mtime?: number): string {
  const p = path.join(dir, 'pools', name);
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, 'tasks.jsonl'), `${lines.join('\n')}\n`);
  if (window) fs.writeFileSync(path.join(p, 'window.json'), JSON.stringify(window));
  if (mtime) fs.utimesSync(path.join(p, 'tasks.jsonl'), mtime / 1000, mtime / 1000);
  return p;
}

let grants: LoadGrant[];
let traced: string[];
let loadAgents: Array<{ id: string; name: string; projectPath: string; provider: string; endpointId?: string; model?: string }>;
let ghCalls: string[][];
let now: number;
/** Each project's git remote (none: not a git work tree), and each repository's visibility as gh says (none: gh fails). */
let remotes: Record<string, string>;
let visibilityOf: Record<string, 'PUBLIC' | 'PRIVATE'>;
/** The keys of each project's git config that hold a credential, as load-git-credentials.ts names them (none: none). */
let credentialsOf: Record<string, string[] | 'unreadable'>;

/** A grant: the switch on, the shared endpoint and its model. */
const g = (p: string, harnesses: LoadGrant['harnesses'], allowedByName = false): LoadGrant =>
  ({ path: p, enabled: true, allowedByName, endpointId: 'ep-1', model: 'open-coder-1', harnesses });

const INSTALL_ID = '0b6f4c2e-8f3a-4d7b-9c1e-2a5d6e7f8a9b';
/** The owner's limits for the cases that only need a window to run. */
const ROOMY = { maxRatePerHour: 60, maxConcurrent: 4, maxWindowsPerDay: 10, maxWindowMin: 120 };

function deps(over: Partial<LoadWindowDeps> = {}): LoadWindowDeps {
  return {
    poolsDir: path.join(dir, 'pools'), runsDir: path.join(dir, 'runs'), approvedFile: path.join(dir, 'private', 'load-approved.json'),
    standingFile: path.join(dir, 'private', 'load-standing.json'), refusedFile: path.join(dir, 'private', 'load-refused.json'),
    installId: () => INSTALL_ID, freeDiskGb: () => 120, diskFloorGb: () => 15,
    projects: () => Object.values(projects),
    grants: () => grants, tracedProjects: () => traced, endpoints: () => [ENDPOINT, { ...ENDPOINT, id: 'ep-2', name: 'Not approved', approved: false }],
    loadAgents: () => loadAgents,
    // A git that knows each project's remote and HEAD only.
    git: async (cwd, args) => {
      if (args[0] === 'rev-parse') { if (remotes[cwd]) return 'true\n'; throw new Error('not a git repository'); }
      if (args[0] === 'remote') return `origin\t${remotes[cwd]} (fetch)\norigin\t${remotes[cwd]} (push)\n`;
      if (args[0] === 'cat-file') { if (args[2].startsWith(HEAD)) return ''; throw new Error('missing'); }
      throw new Error(`unexpected git ${args.join(' ')}`);
    },
    gitCredentials: async (p) => {
      const c = credentialsOf[p];
      if (c === 'unreadable') throw new Error('fatal: bad config line 1');
      return c ?? [];
    },
    gh: async (args) => {
      ghCalls.push(args);
      const seen = visibilityOf[args[2]];
      if (seen) return JSON.stringify({ visibility: seen });
      throw new Error('gh: not signed in');
    },
    now: () => now,
    emit: () => {},
    ...over,
  };
}

/** A proposal as the back office's feed gives it, on the grants' endpoint and model, open now. */
function proposalOf(sha256: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    proposalId: 'w-1', install: INSTALL_ID, model: 'open-coder-1', endpointId: 'ep-1', ratePerHour: 30, maxConcurrent: 2, lengthMinutes: 60,
    poolSha256: sha256, notBefore: now - 60_000, notAfter: now + 3_600_000, state: 'proposed', reason: null, ...over,
  };
}

/** The owner approves pool `name` for `approved`, and the back office proposes a window on it: its run. */
async function windowOn(w: ReturnType<typeof createLoadWindow>, name: string, over: Record<string, unknown> = {}, approved = [projects.pub]): Promise<{ runId: string; record: string }> {
  const sha256 = sha(fs.readFileSync(path.join(dir, 'pools', name, 'tasks.jsonl')));
  expect(await w.setStanding({ projects: approved, limits: ROOMY, pool: name, sha256 })).toEqual({ ok: true });
  const r = await w.accept(proposalOf(sha256, { proposalId: `w-${name}`, ...over }));
  expect(r).toMatchObject({ ok: true });
  const runId = (r as { runId: string }).runId;
  return { runId, record: path.join(dir, 'runs', runId, 'run.json') };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-window-'));
  const p = (n: string) => path.join(dir, 'p', n);
  projects = {
    pub: p('pub'), priv: p('priv'), named: p('named'), untraced: p('untraced'), fresh: p('fresh'), off: p('off'), ghfail: p('ghfail'), bare: p('bare'),
  };
  remotes = {
    [projects.pub]: 'https://github.com/example-org/pub.git', [projects.priv]: 'git@github.com:example-org/priv.git',
    [projects.named]: 'https://github.com/example-org/named.git', [projects.fresh]: 'https://github.com/example-org/fresh.git',
    [projects.off]: 'https://github.com/example-org/off.git', [projects.ghfail]: 'https://github.com/example-org/ghfail.git',
    [projects.bare]: 'https://github.com/example-org/bare.git',
  };
  visibilityOf = {
    'example-org/pub': 'PUBLIC', 'example-org/priv': 'PRIVATE', 'example-org/named': 'PRIVATE', 'example-org/fresh': 'PUBLIC',
    'example-org/off': 'PUBLIC', 'example-org/bare': 'PUBLIC',
  };
  credentialsOf = {};
  grantsFile = path.join(dir, 'private', 'load-grants.json');
  grants = [g(projects.pub, ['codex', 'qwen-code']), g(projects.priv, ['codex']), g(projects.named, ['opencode'], true), g(projects.untraced, ['codex'])];
  traced = [projects.pub, projects.priv, projects.named, projects.fresh, projects.off, projects.ghfail, projects.bare];
  loadAgents = [];
  ghCalls = [];
  now = Date.parse('2026-11-27T14:00:00Z');
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('the owner\'s grants', () => {
  const ctx = () => ({ projects: Object.values(projects), endpoints: [ENDPOINT] });
  const good = (): LoadGrant => g(projects.pub, ['codex']);

  it('G1: a grant outside the rules is refused, saying why', () => {
    expect(checkGrant(good(), ctx())).toEqual(good());
    for (const [over, word] of [
      [{ path: '/not/a/project' }, 'project'], [{ endpointId: 'ep-x' }, 'endpoint'], [{ model: 'closed-model' }, 'model'],
      [{ harnesses: ['claude'] }, 'harness'], [{ harnesses: 'codex' }, 'harness'], [{ allowedByName: 'yes' }, 'allowedByName'],
      [{ enabled: 'yes' }, 'enabled'],
    ] as Array<[Partial<LoadGrant>, string]>) {
      expect(checkGrant({ ...good(), ...over } as LoadGrant, ctx()), word).toEqual(expect.stringContaining(word));
    }
    expect(checkGrant(good(), { projects: ctx().projects, endpoints: [{ ...ENDPOINT, approved: false }] })).toEqual(expect.stringContaining('endpoint'));
  });

  it('G4: the settings are kept with the switch off: no endpoint yet, no harness yet; a model needs its endpoint', () => {
    const none = { ...good(), enabled: false, endpointId: null, model: null, harnesses: ['opencode'] } as LoadGrant;
    expect(checkGrant(none, ctx())).toEqual(none);
    expect(checkGrant({ ...good(), enabled: false, harnesses: [] }, ctx())).toMatchObject({ harnesses: [] });
    expect(checkGrant({ ...good(), endpointId: null }, ctx())).toEqual(expect.stringContaining('model'));
    writeGrant(none, grantsFile);
    expect(readGrants(grantsFile)).toEqual([none]);
  });

  it('G2 and G3: written 0600 in the file given, removed whole, and a bad entry skipped without a throw', () => {
    writeGrant(good(), grantsFile);
    writeGrant({ ...good(), path: projects.named, allowedByName: true }, grantsFile);
    expect(readGrants(grantsFile).map(g => g.path).sort()).toEqual([projects.named, projects.pub].sort());
    if (hasPosixModes()) expect(fs.statSync(grantsFile).mode & 0o777).toBe(0o600);
    writeGrant({ path: projects.named, remove: true }, grantsFile);
    expect(readGrants(grantsFile).map(g => g.path)).toEqual([projects.pub]);
    const raw = JSON.parse(fs.readFileSync(grantsFile, 'utf8'));
    raw.projects.push({ path: 7 });
    fs.writeFileSync(grantsFile, JSON.stringify(raw));
    expect(readGrants(grantsFile).map(g => g.path)).toEqual([projects.pub]);
    fs.writeFileSync(grantsFile, 'not json');
    expect(readGrants(grantsFile)).toEqual([]);
    expect(readGrants(path.join(dir, 'none.json'))).toEqual([]);
  });
});

describe('the pool the owner approves', () => {
  it('P1: never read through a link, nor outside the pools folder', async () => {
    const older = writePool('older', [line({ task_id: 'o1' })]);
    // A link to a pool, and a tasks.jsonl that is a link, are never read.
    fs.symlinkSync(older, path.join(dir, 'pools', 'linked'));
    fs.mkdirSync(path.join(dir, 'pools', 'filelink'));
    fs.symlinkSync(path.join(older, 'tasks.jsonl'), path.join(dir, 'pools', 'filelink', 'tasks.jsonl'));
    const w = createLoadWindow(deps());
    expect((await w.standing()).pools.map(p => p.name)).toEqual(['older']);
    for (const name of ['linked', 'filelink', '../pools/older', 'older/..']) {
      expect(await w.pool(name), name).toBeUndefined();
      expect(await w.setStanding({ projects: [projects.pub], limits: ROOMY, pool: name, sha256: sha(fs.readFileSync(path.join(older, 'tasks.jsonl'))) }), name).toMatchObject({ ok: false });
    }
  });

  it('P2 to P5: projects refused whole with their reason, tasks refused alone, what the owner sees before approving', async () => {
    writePool('mixed', [
      line({ task_id: 'pub-1', network: ['registry.npmjs.org'] }),
      line({ task_id: 'pub-2', harnesses: ['qwen-code'], setup: [], test_cmd: null, split: 'eval', train_ok: false }),
      line({ task_id: 'pub-missing', base_commit: MISSING }),
      line({ task_id: 'pub-pi', harnesses: ['pi'] }),
      line({ task_id: 'priv-1', project: projects.priv, repo: 'example-org/priv' }),
      line({ task_id: 'named-1', project: projects.named, repo: 'example-org/named', split: 'heldout', train_ok: false }),
      line({ task_id: 'untraced-1', project: projects.untraced, repo: null }),
      line({ task_id: 'nogrant-1', project: path.join(dir, 'p', 'nogrant'), repo: null }),
      line({ task_id: 'wrong-repo', repo: 'example-org/other' }),
      'not json',
    ]);
    const p = (await createLoadWindow(deps()).pool('mixed'))!;
    expect(p.pool).toBe('mixed');
    expect(p.sha256).toBe(sha(fs.readFileSync(path.join(dir, 'pools', 'mixed', 'tasks.jsonl'))));
    const byName = Object.fromEntries(p.projects.map(x => [x.path, x]));
    expect(byName[projects.pub]).toMatchObject({ visibility: 'public', state: 'allowed', repo: 'example-org/pub', tasks: 2 });
    expect(byName[projects.named]).toMatchObject({ visibility: 'allowed_by_name', state: 'allowed_by_name', tasks: 1 });
    expect(byName[projects.priv]).toMatchObject({ visibility: 'refused', state: 'private', reason: expect.stringContaining('private') });
    expect(byName[projects.untraced]).toMatchObject({ visibility: 'refused', state: 'traces_off', reason: expect.stringContaining('traces') });
    expect(byName[path.join(dir, 'p', 'nogrant')]).toMatchObject({ visibility: 'refused', state: 'unknown_project', reason: expect.stringContaining('not one of your projects') });
    // A named project is never asked of gh.
    expect(ghCalls.map(a => a[2])).not.toContain('example-org/named');
    const reasons = Object.fromEntries(p.refused.map(r => [`${r.file}:${r.line}`, r.reason]));
    expect(reasons['tasks.jsonl:3']).toContain('base_commit');
    expect(reasons['tasks.jsonl:4']).toContain('harness');
    expect(reasons['tasks.jsonl:9']).toContain('example-org/other');
    expect(reasons['tasks.jsonl:10']).toContain('JSON');
    expect(p.runnable).toBe(3);
    expect(p.tasks.map(t => t.taskId)).toEqual(['pub-1', 'pub-2', 'named-1']);
    expect(p.tasks[0]).toMatchObject({ setup: ['npm ci'], testCmd: 'npm test', split: 'train', capMin: 30 });
    expect(p.tasks[1]).toMatchObject({ setup: [], testCmd: null, split: 'eval' });
    // P11: the hosts each task may reach, as the owner reads them before approving (none for a task with none).
    expect(p.tasks.map(t => t.network)).toEqual([['registry.npmjs.org'], [], []]);
    expect(p.counts).toEqual({ train: 1, heldout: 1, eval: 1, tasks: 3 });
    // The window is the back office's to propose, within the approval: a pool's own says nothing.
    expect(p).not.toHaveProperty('window');
    expect(p.agents.map(a => [a.name, a.project, a.harness, a.existing])).toEqual([
      ['Load 1', projects.pub, 'codex', false], ['Load 2', projects.pub, 'qwen-code', false], ['Load 3', projects.named, 'opencode', false],
    ]);
    expect(p.endpoints).toEqual([{ id: 'ep-1', name: 'Shared host', baseUrl: 'http://127.0.0.1:9/v1' }]);
  });

  it('P5: an existing load agent is reused, and a project gets at most the window\'s max_concurrent', async () => {
    loadAgents = [{ id: 'a-7', name: 'Load 7', projectPath: projects.pub, provider: 'qwen-code' }];
    grants[0].harnesses = ['codex', 'qwen-code', 'pi', 'opencode'];
    writePool('one', [line({ task_id: 'pub-1' })]);
    const p = (await createLoadWindow(deps()).pool('one', 2))!;
    expect(p.agents.map(a => [a.name, a.harness, a.existing])).toEqual([['Load 7', 'qwen-code', true], ['Load 1', 'codex', false]]);
    // A window's own: the agents its proposal's maxConcurrent allows, a project.
    const planned: string[][] = [];
    const w = createLoadWindow(deps({ startRun: (_run, agents) => { planned.push(agents.map(a => a.harness)); } }));
    await windowOn(w, 'one', { maxConcurrent: 3 });
    expect(planned).toEqual([['qwen-code', 'codex', 'pi']]);
  });
});

describe('the Projects view', () => {
  it('G5: the switch holds only for a project that can run; its settings are kept either way', async () => {
    const w = createLoadWindow(deps());
    expect(await w.settle(g(projects.pub, ['codex']))).toMatchObject({ enabled: true });
    expect(await w.settle(g(projects.priv, ['codex']))).toEqual({ ...g(projects.priv, ['codex']), enabled: false });
    expect(await w.settle(g(projects.priv, ['codex'], true))).toMatchObject({ enabled: true, allowedByName: true });
    expect(await w.settle(g(projects.untraced, ['codex']))).toMatchObject({ enabled: false });
    expect(await w.settle({ ...g(projects.fresh, ['codex']), endpointId: null, model: null })).toMatchObject({ enabled: false, harnesses: ['codex'] });
    expect(await w.settle(g(projects.bare, []))).toMatchObject({ enabled: false });
    expect(await w.settle(g(projects.ghfail, ['codex']))).toMatchObject({ enabled: false });
  });

  it('V1: every project, with its repository, visibility, settings, state and reason; the endpoints; its load agents', async () => {
    grants = [
      g(projects.pub, ['codex', 'qwen-code']), g(projects.named, ['opencode'], true), { ...g(projects.priv, ['codex', 'qwen-code']), enabled: false },
      g(projects.untraced, ['codex']), { ...g(projects.fresh, ['opencode']), endpointId: null, model: null, enabled: false },
      { ...g(projects.off, ['codex']), enabled: false }, g(projects.ghfail, ['codex']), g(projects.bare, []),
    ];
    loadAgents = [{ id: 'a-1', name: 'Load 1', projectPath: projects.pub, provider: 'codex', endpointId: 'ep-1', model: 'open-coder-1' }];
    // What the engine holds of a run: its arrivals (never the run's log, the Audit's Infos on #685).
    const engine: { holds?: { arrivals: LoadArrival[]; agents: [] } } = {};
    const w = createLoadWindow(deps({ progress: () => engine.holds }));
    const v = await w.projects();
    expect(v.projects.map(x => x.path).sort()).toEqual(Object.values(projects).sort());
    expect(v.endpoints).toEqual([{ id: 'ep-1', name: 'Shared host', models: ['open-coder-1'] }]);
    const by = Object.fromEntries(v.projects.map(x => [x.path, x]));
    expect(by[projects.pub]).toMatchObject({
      name: 'pub', repo: 'example-org/pub', visibility: 'public', traced: true, allowed: true, state: 'allowed',
      reason: expect.stringContaining('Shared host, open-coder-1'), grant: { harnesses: ['codex', 'qwen-code'] },
      agents: [{ id: 'a-1', name: 'Load 1', harness: 'codex', endpointName: 'Shared host', model: 'open-coder-1', inWindow: false }],
    });
    expect(by[projects.named]).toMatchObject({ visibility: 'not_asked', allowed: true, state: 'allowed_by_name', reason: expect.stringContaining('by name') });
    expect(by[projects.priv]).toMatchObject({ visibility: 'private', allowed: false, state: 'private', reason: expect.stringContaining('Allow it by name'), grant: { endpointId: 'ep-1', harnesses: ['codex', 'qwen-code'] } });
    expect(by[projects.untraced]).toMatchObject({ traced: false, visibility: 'not_asked', allowed: false, state: 'traces_off', reason: expect.stringContaining('Opt it in') });
    expect(by[projects.fresh]).toMatchObject({ visibility: 'public', allowed: false, state: 'no_endpoint', grant: { endpointId: null, harnesses: ['opencode'] } });
    expect(by[projects.off]).toMatchObject({ visibility: 'public', allowed: false, state: 'off' });
    expect(by[projects.ghfail]).toMatchObject({ visibility: 'unknown', allowed: false, state: 'unknown', reason: expect.stringContaining('not signed in') });
    expect(by[projects.bare]).toMatchObject({ allowed: false, state: 'no_harness' });
    // gh is never asked for a project allowed by name, nor one with traces off.
    expect(ghCalls.map(a => a[2])).not.toContain('example-org/named');
    // A load agent a window runs now.
    writePool('p', [line({ task_id: 'pub-1' })]);
    const r = await windowOn(w, 'p');
    // Written into the run's log, it puts no agent in a window; held by the engine, it does.
    updateRun(path.join(dir, 'runs'), r.runId, x => ({ ...x, arrivals: [{ n: 1, taskId: 'pub-1', plannedAt: now, actualAt: now, agentId: 'a-1', harness: 'codex' }] }));
    expect((await w.projects()).projects.find(x => x.path === projects.pub)!.agents[0].inWindow).toBe(false);
    expect(r.runId).toBeTruthy();
    engine.holds = { arrivals: [{ n: 1, taskId: 'pub-1', plannedAt: now, actualAt: now, agentId: 'a-1', harness: 'codex' }], agents: [] };
    expect((await w.projects()).projects.find(x => x.path === projects.pub)!.agents[0].inWindow).toBe(true);
  });

  it('V2: the view and the pool decide each project alike', async () => {
    grants = [g(projects.pub, ['codex']), g(projects.priv, ['codex']), { ...g(projects.off, ['codex']), enabled: false }, g(projects.ghfail, ['codex']), g(projects.named, ['opencode'], true)];
    writePool('all', [
      line({ task_id: 'pub-1' }), line({ task_id: 'priv-1', project: projects.priv, repo: 'example-org/priv' }),
      line({ task_id: 'off-1', project: projects.off, repo: 'example-org/off' }), line({ task_id: 'fail-1', project: projects.ghfail, repo: 'example-org/ghfail' }),
      line({ task_id: 'fresh-1', project: projects.fresh, repo: 'example-org/fresh' }), line({ task_id: 'named-1', project: projects.named, repo: 'example-org/named' }),
      line({ task_id: 'untraced-1', project: projects.untraced, repo: null }),
    ]);
    const w = createLoadWindow(deps());
    const view = Object.fromEntries((await w.projects()).projects.map(x => [x.path, x]));
    const proposal = (await w.pool('all'))!;
    for (const p of proposal.projects) {
      expect({ path: p.path, state: p.state, runs: p.visibility !== 'refused' }, p.path).toEqual({ path: p.path, state: view[p.path].state, runs: view[p.path].allowed });
      if (p.visibility === 'refused') expect(p.reason, p.path).toBe(view[p.path].reason);
    }
    expect(proposal.projects.map(p => p.state).sort()).toEqual(['allowed', 'allowed_by_name', 'no_endpoint', 'off', 'private', 'traces_off', 'unknown']);
  });
});

describe('the approval', () => {
  it('A1 to A5: the approved bytes are the run\'s, whatever the file becomes; one window at a time; the Stop', async () => {
    const poolDir = writePool('p', [line({ task_id: 'pub-1' }), line({ task_id: 'pub-2' })]);
    const w = createLoadWindow(deps());
    const approved = fs.readFileSync(path.join(poolDir, 'tasks.jsonl'));
    // A1: a project that cannot run now (its traces off) is never approved.
    traced = [];
    expect(await w.setStanding({ projects: [projects.pub], limits: ROOMY, pool: 'p', sha256: sha(approved) })).toMatchObject({ ok: false, error: expect.stringContaining('pub') });
    traced = [projects.pub];
    const { runId } = await windowOn(w, 'p', { proposalId: 'w-1', ratePerHour: 30, lengthMinutes: 60 });
    expect(runId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
    // A3: the live file changes; the run does not.
    fs.writeFileSync(path.join(poolDir, 'tasks.jsonl'), 'changed\n');
    const run = readRun(path.join(dir, 'runs'), runId)!;
    expect(run.snapshotSha256).toBe(sha(approved));
    expect(fs.readFileSync(path.join(dir, 'runs', runId, 'tasks.snapshot.jsonl'))).toEqual(approved);
    expect(run).toMatchObject({ pool: 'p', approvedBy: 'standing', proposalId: 'w-1', approvedAt: now, window: { seed: seedOf('w-1'), rate_per_hour: 30, window_min: 60 }, endsAt: now + 60 * 60_000 });
    expect(run.tasks.map(t => [t.taskId, t.split, t.train_ok])).toEqual([['pub-1', 'train', true], ['pub-2', 'train', true]]);
    const expected = planArrivals(run.window, (await import('../../../electron/services/load-pool')).parseTasksJsonl(approved.toString()).tasks);
    expect(run.planned).toEqual(expected.map(a => ({ ...a, plannedAt: now + a.offsetMs })));
    // A4: one window at a time; the windows say it runs.
    expect((await w.windows()).running.map(r => r.runId)).toEqual([runId]);
    // A5: the Stop.
    expect(w.stopAll()).toEqual({ ok: true });
    expect(readRun(path.join(dir, 'runs'), runId)!.stop).toMatchObject({ reason: 'switch', at: now });
    expect((await w.windows()).ended[0]).toMatchObject({ runId, stop: { reason: 'switch' } });
  });

  it('A6: a run record nobody approved is no window; a snapshot changed after approval stops its run', async () => {
    writePool('p', [line({ task_id: 'pub-1' })]);
    const w = createLoadWindow(deps());
    // As an agent could write it: a record and a snapshot, with no approval behind them.
    const forged = '20261127-140000-beef';
    fs.mkdirSync(path.join(dir, 'runs', forged), { recursive: true });
    fs.writeFileSync(path.join(dir, 'runs', forged, 'tasks.snapshot.jsonl'), 'x\n');
    fs.writeFileSync(path.join(dir, 'runs', forged, 'run.json'), JSON.stringify({
      version: 1, runId: forged, pool: 'p', poolDir: '', writtenAt: now, snapshotSha256: sha('x\n'), approvedAt: now, approvedBy: 'owner',
      window: { rate_per_hour: 6 }, endsAt: now + 3600_000, tasks: [], refused: [], refusedProjects: [], planned: [], arrivals: [], agents: [], worktrees: [],
    }));
    expect((await w.windows()).running).toEqual([]);
    const { runId } = await windowOn(w, 'p');
    expect((await w.windows()).running.map(r => r.runId)).toEqual([runId]);
    // The snapshot changed under the run: it stops, with an error, and runs no more.
    fs.writeFileSync(path.join(dir, 'runs', runId, 'tasks.snapshot.jsonl'), 'tampered\n');
    expect((await w.windows()).running).toEqual([]);
    expect(readRun(path.join(dir, 'runs'), runId)!.stop).toMatchObject({ reason: 'error', detail: expect.stringContaining('snapshot') });
  });

  /** A window on pool `name`, of two tasks of pub: its run's id and its record's file. */
  async function approved(w: ReturnType<typeof createLoadWindow>, name: string): Promise<{ runId: string; record: string }> {
    writePool(name, [line({ task_id: `${name}-1` }), line({ task_id: `${name}-2` })]);
    return windowOn(w, name);
  }
  const editRecord = (file: string, fn: (r: Record<string, unknown>) => void) => {
    const r = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    fn(r);
    fs.writeFileSync(file, JSON.stringify(r));
  };

  it('A7: a stop an agent writes in the record stops nothing; the owner\'s stop holds when the record loses it', async () => {
    const w = createLoadWindow(deps());
    const { runId, record } = await approved(w, 'p');
    editRecord(record, (r) => { r.stop = { reason: 'switch', at: now }; });
    expect((await w.windows()).running.map(r => r.runId)).toEqual([runId]);
    expect(w.stopAll()).toEqual({ ok: true });
    editRecord(record, (r) => { delete r.stop; });
    const after = await w.windows();
    expect(after.running).toEqual([]);
    expect(after.ended[0]).toMatchObject({ runId, stop: { reason: 'switch', at: now } });
  });

  it('A7: a record whose planned arrivals or tasks were edited stops its run with an error', async () => {
    const w = createLoadWindow(deps());
    const first = await approved(w, 'p');
    editRecord(first.record, (r) => { (r.planned as Array<Record<string, unknown>>)[0].taskId = 'p-2-forged'; });
    expect((await w.windows()).running).toEqual([]);
    expect((await w.windows()).ended[0]).toMatchObject({ runId: first.runId, stop: { reason: 'error', detail: expect.stringContaining('record') } });
    const second = await approved(w, 'q');
    editRecord(second.record, (r) => { (r.tasks as Array<Record<string, unknown>>)[0].split = 'eval'; });
    expect((await w.windows()).running).toEqual([]);
    expect((await w.windows()).ended[0]).toMatchObject({ runId: second.runId, stop: { reason: 'error', detail: expect.stringContaining('record') } });
  });

  it('A8: the windows show the engine\'s progress, and an edited record changes nothing they show', async () => {
    const progress = {
      arrivals: [{ n: 1, taskId: 'p-1', plannedAt: now, actualAt: now, agentId: 'a-1', harness: 'codex' as const }, { n: 2, taskId: 'p-2', plannedAt: now, actualAt: now, blocked: 'max_concurrent' as const }],
      agents: [{ agentId: 'a-1', name: 'Load 1', project: projects.pub, harness: 'codex' as const, created: true }],
    };
    const w = createLoadWindow(deps({ progress: () => progress }));
    const { runId, record } = await approved(w, 'p');
    const before = (await w.windows()).running[0];
    expect(before).toMatchObject({ runId, started: 1, runningNow: 1, blocked: { max_concurrent: 1 }, agents: [{ agentId: 'a-1', taskId: 'p-1' }] });
    editRecord(record, (r) => {
      r.arrivals = [1, 2, 3].map(n => ({ n, taskId: 'p-1', plannedAt: now, actualAt: now, agentId: 'a-9', end: 'done', endedAt: now }));
      r.agents = [{ agentId: 'a-9', name: 'Forged', project: projects.pub, harness: 'pi', created: false }];
      r.refused = [];
      r.refusedProjects = [];
    });
    expect((await w.windows()).running[0]).toEqual(before);
  });

  it('A9: the windows read what a running task does, and how each finished one went', async () => {
    const diffStat = { files: 2, insertions: 14, deletions: 3 };
    const progress = {
      arrivals: [
        { n: 1, taskId: 'p-1', plannedAt: now, actualAt: now, agentId: 'a-1', harness: 'codex' as const, phase: 'test' as const },
        { n: 2, taskId: 'p-2', plannedAt: now, actualAt: now, agentId: 'a-2', harness: 'codex' as const, end: 'done' as const, endedAt: now + 9000,
          setup: { result: 'passed' as const, lines: 2, durationMs: 4000 }, sessionMs: 5000, diffStat,
          test: { result: 'not_run' as const, reason: 'heavy_slot', slotWaitMs: 600_000 } },
        { n: 3, taskId: 'p-1', plannedAt: now, actualAt: now, agentId: 'a-2', harness: 'codex' as const, end: 'error' as const, endedAt: now + 1000,
          setup: { result: 'failed' as const, lines: 2, line: 2, exitCode: 1, durationMs: 900 }, endDetail: 'setup line 2 exited 1' },
      ],
      agents: [
        { agentId: 'a-1', name: 'Load 1', project: projects.pub, harness: 'codex' as const, created: true },
        { agentId: 'a-2', name: 'Load 2', project: projects.pub, harness: 'codex' as const, created: true },
      ],
    };
    const w = createLoadWindow(deps({ progress: () => progress }));
    await approved(w, 'p');
    const view = (await w.windows()).running[0];
    expect(view.agents.find(a => a.agentId === 'a-1')).toMatchObject({ taskId: 'p-1', phase: 'test' });
    expect(view.finished.find(x => x.n === 2)).toMatchObject({
      end: 'done', setup: { result: 'passed', lines: 2 }, sessionMs: 5000, diffStat, test: { result: 'not_run', reason: 'heavy_slot', slotWaitMs: 600_000 },
    });
    expect(view.finished.find(x => x.n === 3)).toMatchObject({ end: 'error', setup: { result: 'failed', line: 2, exitCode: 1 }, endDetail: 'setup line 2 exited 1' });
  });
});

describe('the standing approval (part 4)', () => {
  const LIMITS = { maxRatePerHour: 6, maxConcurrent: 2, maxWindowsPerDay: 2, maxWindowMin: 120 };
  let disk: number | null;
  let notified: Array<Record<string, unknown>>;
  let started: string[];
  let stopped: string[];
  const standingFile = () => path.join(dir, 'private', 'load-standing.json');
  const INSTALL = '0b6f4c2e-8f3a-4d7b-9c1e-2a5d6e7f8a9b';
  const sdeps = (over: Partial<LoadWindowDeps> = {}) => deps({
    standingFile: standingFile(), refusedFile: path.join(dir, 'private', 'load-refused.json'),
    installId: () => INSTALL, freeDiskGb: () => disk, diskFloorGb: () => 15,
    notify: (w) => { notified.push(w as Record<string, unknown>); },
    startRun: (run) => { started.push(run.runId); }, stopRun: (runId) => { stopped.push(runId); },
    ...over,
  });
  /** The pool the owner approves: a task of pub and one of fresh. */
  function nightly(): string {
    const p = writePool('nightly', [line({ task_id: 'pub-1' }), line({ task_id: 'fresh-1', line: 2, project: projects.fresh, repo: 'example-org/fresh' })]);
    return sha(fs.readFileSync(path.join(p, 'tasks.jsonl')));
  }
  /** A proposal as the back office's feed gives it (API.md § 9), on the grants' endpoint and model, open now. */
  const proposal = (sha256: string, over: Record<string, unknown> = {}) => ({
    proposalId: 'prop-1', install: INSTALL, model: 'open-coder-1', endpointId: 'ep-1', ratePerHour: 4, maxConcurrent: 2, lengthMinutes: 60,
    poolSha256: sha256, notBefore: now - 60_000, notAfter: now + 3_600_000, state: 'proposed', reason: null, proposedAt: now - 60_000, ...over,
  });

  beforeEach(() => {
    disk = 120;
    notified = [];
    started = [];
    stopped = [];
    grants.push(g(projects.fresh, ['codex']));
  });

  it('S1: set only with every project allowed, the pool as shown and the limits in bounds; kept privately; a planted copy approves nothing', async () => {
    const shown = nightly();
    const w = createLoadWindow(sdeps());
    // A private repository, not allowed; nor one allowed by name, which the Projects view allows.
    expect(await w.setStanding({ projects: [projects.pub, projects.priv], limits: LIMITS, pool: 'nightly', sha256: shown })).toMatchObject({ ok: false, error: expect.stringContaining('priv') });
    expect((await w.project(projects.named)).state).toBe('allowed_by_name');
    expect(await w.setStanding({ projects: [projects.named], limits: LIMITS, pool: 'nightly', sha256: shown })).toMatchObject({ ok: false, error: expect.stringContaining('public repositories only') });
    // Bytes not the ones shown.
    expect(await w.setStanding({ projects: [projects.pub], limits: LIMITS, pool: 'nightly', sha256: 'f'.repeat(64) })).toMatchObject({ ok: false });
    // Past the hard bounds, or not whole.
    for (const limits of [{ ...LIMITS, maxRatePerHour: 4000 }, { ...LIMITS, maxConcurrent: 17 }, { ...LIMITS, maxWindowMin: 1441 }, { ...LIMITS, maxWindowsPerDay: 0 }, { ...LIMITS, maxConcurrent: 1.5 }]) {
      expect(await w.setStanding({ projects: [projects.pub], limits, pool: 'nightly', sha256: shown }), JSON.stringify(limits)).toMatchObject({ ok: false });
    }
    expect(fs.existsSync(standingFile())).toBe(false);
    expect(await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown })).toEqual({ ok: true });
    const kept = JSON.parse(fs.readFileSync(standingFile(), 'utf8'));
    expect(kept).toMatchObject({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: { name: 'nightly', sha256: shown }, approvedAt: now });
    if (hasPosixModes()) expect(fs.statSync(standingFile()).mode & 0o777).toBe(0o600);
    expect((await w.standing()).approval).toMatchObject({ pool: { name: 'nightly', sha256: shown }, poolChanged: false });
    // A copy written where any agent can write approves nothing.
    fs.rmSync(standingFile());
    fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'runs', 'load-standing.json'), JSON.stringify(kept));
    expect((await createLoadWindow(sdeps()).standing()).approval).toBeUndefined();
    expect(await createLoadWindow(sdeps()).accept(proposal(shown))).toMatchObject({ ok: false, code: 'no_approval' });
    // No install of this Tars (nothing registered with a back office): nothing addressed to it.
    expect(await createLoadWindow(sdeps({ installId: () => undefined })).accept(proposal(shown))).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('S2 and S3: a proposal within the approval runs the approved tasks of its projects, approved standing, the engine armed, the owner told', async () => {
    const shown = nightly();
    const w = createLoadWindow(sdeps());
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
    // Past the approval: refused with its code, kept privately for the window.
    expect(await w.accept(proposal(shown, { proposalId: 'prop-0', lengthMinutes: 500 }))).toMatchObject({ ok: false, code: 'window_too_long' });
    const r = await w.accept(proposal(shown)) as { ok: true; runId: string };
    expect(r).toMatchObject({ ok: true, runId: expect.any(String), id: 'prop-1' });
    const run = readRun(path.join(dir, 'runs'), r.runId)!;
    expect(run).toMatchObject({ approvedBy: 'standing', proposalId: 'prop-1', snapshotSha256: shown, window: { rate_per_hour: 4, max_concurrent: 2, window_min: 60 } });
    expect(run.tasks.map(t => t.taskId)).toEqual(['pub-1', 'fresh-1']);
    expect(started).toEqual([r.runId]);
    expect(w.runPlan(r.runId)?.tasks.map(t => t.task_id)).toEqual(['pub-1', 'fresh-1']);
    expect(notified).toEqual([expect.objectContaining({ runId: r.runId, proposalId: 'prop-1', tasks: 2, projects: ['pub', 'fresh'], endsAt: now + 60 * 60_000 })]);
    const view = await w.windows();
    expect(view.running.map(x => [x.runId, x.proposalId])).toEqual([[r.runId, 'prop-1']]);
    expect(view.refused).toEqual([expect.objectContaining({ proposalId: 'prop-0', code: 'window_too_long', at: now })]);
    expect(fs.readFileSync(path.join(dir, 'private', 'load-refused.json'), 'utf8')).toContain('window_too_long');
    // One window at a time.
    expect(await w.accept(proposal(shown, { proposalId: 'prop-2' }))).toMatchObject({ ok: false, code: 'window_running' });
  });

  it('S3: the pool changed after the approval, a model no grant runs, a project no longer allowed: refused; one not yet open: held; nothing runs', async () => {
    const shown = nightly();
    const w = createLoadWindow(sdeps());
    await w.setStanding({ projects: [projects.pub], limits: LIMITS, pool: 'nightly', sha256: shown });
    expect(await w.accept(proposal(shown, { notBefore: now + 600_000 }))).toEqual({ ok: 'later', id: 'prop-1', at: now + 600_000 });
    expect(await w.accept(proposal(shown, { model: 'another-model' }))).toMatchObject({ ok: false, code: 'model_not_allowed' });
    expect(await w.accept(proposal(shown, { install: '00000000-0000-4000-8000-000000000000' }))).toMatchObject({ ok: false, code: 'invalid' });
    fs.appendFileSync(path.join(dir, 'pools', 'nightly', 'tasks.jsonl'), `${line({ task_id: 'pub-2', line: 3 })}\n`);
    expect(await w.accept(proposal(shown))).toMatchObject({ ok: false, code: 'pool_changed' });
    expect((await w.standing()).approval).toMatchObject({ poolChanged: true });
    nightly();
    visibilityOf['example-org/pub'] = 'PRIVATE';
    expect(await w.accept(proposal(shown))).toMatchObject({ ok: false, code: 'project_not_ready' });
    expect(started).toEqual([]);
    // Held is not refused: no refusal kept for it.
    expect((await w.windows()).refused.map(x => x.code)).toEqual(['project_not_ready', 'pool_changed', 'invalid', 'model_not_allowed']);
  });

  it('S4: the windows of the last 24 hours count against the day\'s limit, from the private approvals', async () => {
    const shown = nightly();
    const w = createLoadWindow(sdeps());
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
    for (const id of ['a', 'b']) {
      const r = await w.accept(proposal(shown, { proposalId: id })) as { runId: string };
      expect(r.runId).toBeTruthy();
      await w.stopAll();
      now += 60_000;
    }
    expect(await w.accept(proposal(shown, { proposalId: 'c' }))).toMatchObject({ ok: false, code: 'windows_per_day' });
    expect((await w.windows()).today).toEqual({ windows: 2, max: 2 });
    now += 24 * 60 * 60_000;
    expect(await w.accept(proposal(shown, { proposalId: 'd' }))).toMatchObject({ ok: true });
  });

  it('S18: a project whose git config holds a credential a session could read: refused in the view, its switch, the approval and each proposal, the key named', async () => {
    const shown = nightly();
    const w = createLoadWindow(sdeps());
    credentialsOf[projects.pub] = ['remote.origin.url', 'http.*.extraheader'];
    const pub = async () => (await w.projects()).projects.find(x => x.path === projects.pub)!;
    expect(await pub()).toMatchObject({ allowed: false, state: 'git_credentials', reason: expect.stringContaining('remote.origin.url, http.*.extraheader') });
    expect(await w.settle(g(projects.pub, ['codex']))).toMatchObject({ enabled: false });
    expect(await w.setStanding({ projects: [projects.pub], limits: LIMITS, pool: 'nightly', sha256: shown })).toMatchObject({ ok: false, error: expect.stringContaining('remote.origin.url') });

    // Approved while its config was clean; a credential written since refuses the next proposal, checked at each one.
    delete credentialsOf[projects.pub];
    expect(await w.setStanding({ projects: [projects.pub], limits: LIMITS, pool: 'nightly', sha256: shown })).toEqual({ ok: true });
    credentialsOf[projects.pub] = ['url.*.insteadof'];
    expect(await w.accept(proposal(shown))).toMatchObject({ ok: false, code: 'project_not_ready', detail: expect.stringContaining('url.*.insteadof') });
    // A config that cannot be read: nothing tells it holds none.
    credentialsOf[projects.pub] = 'unreadable';
    expect(await pub()).toMatchObject({ allowed: false, state: 'git_credentials', reason: expect.stringContaining('could not be read') });
    expect(await w.accept(proposal(shown, { proposalId: 'prop-2' }))).toMatchObject({ ok: false, code: 'project_not_ready' });
    expect(started).toEqual([]);
    expect((await w.windows()).refused.map(x => x.code)).toEqual(['project_not_ready', 'project_not_ready']);
    // Removed: the next one is taken.
    delete credentialsOf[projects.pub];
    expect(await w.accept(proposal(shown, { proposalId: 'prop-3' }))).toMatchObject({ ok: true });
  });

  it('S17: stopAll takes the owner\'s two acts and not the back office\'s withdrawal, as TypeScript checks the main process', async () => {
    const ts = (await import('typescript')).default;
    const repo = path.resolve(__dirname, '../../..');
    const config = ts.getParsedCommandLineOfConfigFile(path.join(repo, 'electron', 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })!;
    // A file that is never written: the compiler reads it from here, beside this test, so its import is the real one.
    const snippet = path.join(__dirname, 'stop-all-reasons.snippet.ts');
    const lines = [
      "import type { createLoadWindow } from '../../../electron/services/load-window';",
      'declare const w: ReturnType<typeof createLoadWindow>;',
      "w.stopAll('switch');",
      "w.stopAll('approval_withdrawn');",
      "w.stopAll('withdrawn');",
      'w.stopAll();',
    ];
    // The main process's own options, less where it emits to (the snippet is outside its rootDir, and nothing is emitted).
    const options = { ...config.options, noEmit: true, rootDir: undefined, outDir: undefined };
    const host = ts.createCompilerHost(options);
    const read = host.readFile.bind(host);
    const exists = host.fileExists.bind(host);
    host.readFile = (f) => (path.resolve(f) === snippet ? lines.join('\n') : read(f));
    host.fileExists = (f) => path.resolve(f) === snippet || exists(f);
    const program = ts.createProgram([snippet], options, host);
    const errors = ts.getPreEmitDiagnostics(program, program.getSourceFile(snippet))
      .map(d => (d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line : -1));
    // One error, on the back office's withdrawal; the owner's two acts and the default compile.
    expect(errors).toEqual([4]);
  }, 120_000);

  it('S5: the stop button ends every running window, the approval stays; a withdrawal ends them and the approval', async () => {
    const shown = nightly();
    const w = createLoadWindow(sdeps());
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
    const first = await w.accept(proposal(shown, { proposalId: 'a' })) as { runId: string };
    await w.stopAll();
    expect(stopped).toEqual([first.runId]);
    expect((await w.windows()).ended.find(x => x.runId === first.runId)?.stop).toMatchObject({ reason: 'switch' });
    expect((await w.windows()).running).toEqual([]);
    const second = await w.accept(proposal(shown, { proposalId: 'b' })) as { runId: string };
    expect(second.runId).toBeTruthy();
    await w.withdraw();
    expect(stopped).toEqual([first.runId, second.runId]);
    expect((await w.windows()).ended.find(x => x.runId === second.runId)?.stop).toMatchObject({ reason: 'approval_withdrawn' });
    expect(JSON.parse(fs.readFileSync(standingFile(), 'utf8'))).toMatchObject({ withdrawnAt: now });
    expect(await w.accept(proposal(shown, { proposalId: 'c' }))).toMatchObject({ ok: false, code: 'withdrawn' });
  });

  it('S6: a proposal\'s window tells its end once, with why; the back office\'s withdrawal stops the window it runs, and no other', async () => {
    const ended: Array<[string, string]> = [];
    const shown = nightly();
    const w = createLoadWindow(sdeps({ ended: (id, reason) => { ended.push([id, reason]); } }));
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: { ...LIMITS, maxWindowsPerDay: 3 }, pool: 'nightly', sha256: shown });
    await w.accept(proposal(shown, { proposalId: 'a' }));
    now += 61 * 60_000;
    await w.windows();
    await w.windows();
    expect(ended).toEqual([['a', 'window_end']]);
    const b = await w.accept(proposal(shown, { proposalId: 'b' })) as { runId: string };
    expect(w.proposalWithdrawn('elsewhere')).toEqual({ stopped: false });
    expect(stopped).toEqual([]);
    expect(w.proposalWithdrawn('b')).toEqual({ stopped: true });
    expect(stopped).toEqual([b.runId]);
    expect((await w.windows()).ended.find(x => x.runId === b.runId)?.stop).toMatchObject({ reason: 'withdrawn' });
    expect(w.proposalWithdrawn('b')).toEqual({ stopped: false });
    const c = await w.accept(proposal(shown, { proposalId: 'c' })) as { runId: string };
    w.endRun(c.runId, { reason: 'disk_floor', at: now });
    expect(ended).toEqual([['a', 'window_end'], ['b', 'withdrawn'], ['c', 'disk_floor']]);
  });

  it('S10: a pool with a task id outside the contract\'s form is refused at approval, its line named', async () => {
    const p = writePool('odd-ids', [line({ task_id: 'pub-1' }), line({ task_id: 'fix retry', line: 2 })]);
    const shown = sha(fs.readFileSync(path.join(p, 'tasks.jsonl')));
    const w = createLoadWindow(sdeps());
    const r = await w.setStanding({ projects: [projects.pub], limits: LIMITS, pool: 'odd-ids', sha256: shown });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/line 2/) });
    expect((r as { error: string }).error).toMatch(/task_id/);
    expect(fs.existsSync(standingFile())).toBe(false);
  });

  it('S11: a taken proposal says when its window started, the window\'s own start; the engine\'s plan carries the proposal\'s id', async () => {
    const shown = nightly();
    const w = createLoadWindow(sdeps());
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
    now += 5_000;
    const r = await w.accept(proposal(shown)) as { ok: true; runId: string; startedAt: number };
    expect(r).toMatchObject({ ok: true, id: 'prop-1', startedAt: now });
    expect(w.runPlan(r.runId)).toMatchObject({ proposalId: 'prop-1', endsAt: now + 60 * 60_000 });
  });

  it('S12: the back office refuses the taken answer: the window stops at once, its sessions ended, the refusal shown in Tars\'s words', async () => {
    const ended: Array<[string, string]> = [];
    const shown = nightly();
    const w = createLoadWindow(sdeps({ ended: (id, reason) => { ended.push([id, reason]); } }));
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
    const r = await w.accept(proposal(shown)) as { runId: string };
    expect(w.notTaken('elsewhere')).toEqual({ stopped: false });
    expect(stopped).toEqual([]);
    expect(w.notTaken('prop-1')).toEqual({ stopped: true });
    expect(stopped).toEqual([r.runId]);
    const view = await w.windows();
    expect(view.running).toEqual([]);
    expect(view.ended.find(x => x.runId === r.runId)?.stop).toMatchObject({ reason: 'error', detail: expect.stringMatching(/back office refused/) });
    expect(view.refused[0]).toMatchObject({ proposalId: 'prop-1', code: 'invalid', detail: expect.stringMatching(/back office refused .*clock/) });
    // A second time changes nothing.
    expect(w.notTaken('prop-1')).toEqual({ stopped: false });
  });

  it('S13: at its end a window starts nothing more, and its stop waits for its last task: ended once it is done, never while it runs', async () => {
    let busy = true;
    const ended: Array<[string, string]> = [];
    const shown = nightly();
    const w = createLoadWindow(sdeps({ busy: () => busy, ended: (id, reason) => { ended.push([id, reason]); } }));
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
    const r = await w.accept(proposal(shown)) as { runId: string };
    now += 61 * 60_000;
    // Nothing new starts; it is still the window, its tasks running within their caps; nothing posted.
    expect(w.isRunning(r.runId)).toBe(false);
    expect((await w.windows()).running.map(x => x.runId)).toEqual([r.runId]);
    expect(await w.accept(proposal(shown, { proposalId: 'prop-2' }))).toMatchObject({ ok: false, code: 'window_running' });
    expect(ended).toEqual([]);
    // Its last task ends: ended, once, at that moment; nothing was stopped.
    busy = false;
    now += 30_000;
    await w.windows();
    await w.windows();
    expect(ended).toEqual([['prop-1', 'window_end']]);
    expect((await w.windows()).ended.find(x => x.runId === r.runId)?.stop).toMatchObject({ reason: 'window_end', at: now });
    expect(stopped).toEqual([]);
  });

  it('S16: a proposal\'s report, counted from its run\'s arrivals, final only once nothing of its run still runs', async () => {
    let busy = true;
    const shown = nightly();
    const w = createLoadWindow(sdeps({ busy: () => busy }));
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
    const r = await w.accept(proposal(shown)) as { runId: string };
    const at = (n: number) => readRun(path.join(dir, 'runs'), r.runId)!.planned.find(p => p.n === n)!.plannedAt;
    updateRun(path.join(dir, 'runs'), r.runId, run => ({
      ...run,
      arrivals: [
        { n: 1, taskId: run.planned[0].taskId, plannedAt: at(1), agentId: 'load-1', end: 'done' },
        { n: 2, taskId: run.planned[1].taskId, plannedAt: at(2), blocked: 'max_concurrent' },
        { n: 3, taskId: run.planned[2].taskId, plannedAt: at(3), agentId: 'load-1' },
      ],
    }));
    now = at(3) + 1000;
    w.stopAll();
    const stopAt = now;
    const want = (ended: number) => ({
      offered: readRun(path.join(dir, 'runs'), r.runId)!.planned.filter(p => p.plannedAt < stopAt).length,
      started: 2, blocked: { max_concurrent: 1, busy_cap: 0, heavy_slot: 0, no_harness: 0 }, ended, killedAtCap: 0,
    });
    // Its third session still ending after the Stop: counted, not final.
    expect(w.reportOf('prop-1')).toEqual({ final: false, report: want(1) });
    updateRun(path.join(dir, 'runs'), r.runId, run => ({ ...run, arrivals: run.arrivals.map(x => (x.n === 3 ? { ...x, end: 'stopped' as const } : x)) }));
    busy = false;
    expect(w.reportOf('prop-1')).toEqual({ final: true, report: want(2) });
    expect(w.reportOf('prop-never')).toBeUndefined();
  });

  it('S14: at its bound, endsAt + 12 minutes + 3 times its longest cap, what still runs is stopped and the window ends; not before', async () => {
    const p = writePool('caps', [line({ task_id: 'pub-1', time_cap_min: 30 }), line({ task_id: 'pub-2', line: 2, time_cap_min: 45 })]);
    const shown = sha(fs.readFileSync(path.join(p, 'tasks.jsonl')));
    const ended: Array<[string, string]> = [];
    const w = createLoadWindow(sdeps({ busy: () => true, ended: (id, reason) => { ended.push([id, reason]); } }));
    await w.setStanding({ projects: [projects.pub], limits: LIMITS, pool: 'caps', sha256: shown });
    const r = await w.accept(proposal(shown)) as { runId: string; startedAt: number };
    const bound = r.startedAt + 60 * 60_000 + (12 + 3 * 45) * 60_000;
    now = bound - 1;
    await w.windows();
    expect(stopped).toEqual([]);
    expect(ended).toEqual([]);
    now = bound;
    await w.windows();
    expect(stopped).toEqual([r.runId]);
    expect(ended).toEqual([['prop-1', 'window_end']]);
  });

  it('S15: a sleep through the bound: on the wall clock alone, the first read after waking stops what still runs and ends the window', async () => {
    const shown = nightly();
    const ended: Array<[string, string]> = [];
    // The engine's bound timer has not fired: its run still has its task under way.
    const w = createLoadWindow(sdeps({ busy: () => true, ended: (id, reason) => { ended.push([id, reason]); } }));
    await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
    const r = await w.accept(proposal(shown)) as { runId: string; startedAt: number };
    // Asleep from a minute after the start until two hours past the bound: nothing read the window meanwhile.
    now = r.startedAt + 60_000;
    expect((await w.windows()).running.map(x => x.runId)).toEqual([r.runId]);
    now = r.startedAt + 60 * 60_000 + (12 + 3 * 30) * 60_000 + 2 * 3_600_000;
    const woke = await w.windows();
    expect(stopped).toEqual([r.runId]);
    expect(ended).toEqual([['prop-1', 'window_end']]);
    expect(woke.running).toEqual([]);
    expect(woke.ended.find(x => x.runId === r.runId)?.stop).toMatchObject({ reason: 'window_end', at: now });
  });

  describe('S7: the owner acts while a proposal is decided', () => {
    /** gh (the projects' check) or git's cat-file (the pool's plan) held open, while the owner acts. */
    let held: { at: 'gh' | 'cat-file'; reached: () => void; open: Promise<void> } | undefined;
    const holding = () => {
      const plain = deps();
      return createLoadWindow(sdeps({
        gh: async (args) => { const h = held; if (h?.at === 'gh') { h.reached(); await h.open; } return plain.gh(args); },
        git: async (cwd, args) => { const h = held; if (h?.at === 'cat-file' && args[0] === 'cat-file') { h.reached(); await h.open; } return plain.git(cwd, args); },
      }));
    };
    /** The proposal decided with `at` held open until the owner's act is done: the answer. */
    async function decideWhile(w: ReturnType<typeof createLoadWindow>, at: 'gh' | 'cat-file', raw: unknown, act: () => unknown): Promise<unknown> {
      let reached!: () => void;
      let open!: () => void;
      const there = new Promise<void>(r => { reached = r; });
      held = { at, reached, open: new Promise<void>(r => { open = r; }) };
      const deciding = w.accept(raw);
      await there;
      // The owner's act asks gh itself (a new approval): never held.
      held = undefined;
      await act();
      open();
      return deciding;
    }
    beforeEach(() => { held = undefined; });

    it('a withdrawal during the projects\' check: no window, answered withdrawn', async () => {
      const shown = nightly();
      const w = holding();
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      expect(await decideWhile(w, 'gh', proposal(shown), () => w.withdraw())).toMatchObject({ ok: false, code: 'withdrawn', id: 'prop-1' });
      expect(started).toEqual([]);
      expect(notified).toEqual([]);
      const view = await w.windows();
      expect(view.running).toEqual([]);
      expect(view.ended).toEqual([]);
      expect(view.refused).toEqual([expect.objectContaining({ proposalId: 'prop-1', code: 'withdrawn' })]);
    });

    it('a Stop during the projects\' check: no window, answered stopped; the approval stays and the next proposal is taken', async () => {
      const shown = nightly();
      const w = holding();
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      expect(await decideWhile(w, 'gh', proposal(shown), () => w.stopAll())).toMatchObject({ ok: false, code: 'stopped', id: 'prop-1' });
      expect(started).toEqual([]);
      expect((await w.windows()).running).toEqual([]);
      expect(JSON.parse(fs.readFileSync(standingFile(), 'utf8')).withdrawnAt).toBeUndefined();
      const next = await w.accept(proposal(shown, { proposalId: 'prop-2' })) as { runId: string };
      expect(next).toMatchObject({ ok: true, id: 'prop-2' });
      expect(started).toEqual([next.runId]);
    });

    it('a Stop during the pool\'s plan, the last wait before the window: no window, answered stopped', async () => {
      const shown = nightly();
      const w = holding();
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      expect(await decideWhile(w, 'cat-file', proposal(shown), () => w.stopAll())).toMatchObject({ ok: false, code: 'stopped', id: 'prop-1' });
      expect(started).toEqual([]);
      expect((await w.windows()).running).toEqual([]);
    });

    it('a withdrawal during the pool\'s plan: no window, answered withdrawn', async () => {
      const shown = nightly();
      const w = holding();
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      expect(await decideWhile(w, 'cat-file', proposal(shown), () => w.withdraw())).toMatchObject({ ok: false, code: 'withdrawn', id: 'prop-1' });
      expect(started).toEqual([]);
    });

    it('a Stop during the check of one not open yet: refused stopped, never held after the Stop', async () => {
      const shown = nightly();
      const w = holding();
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      expect(await decideWhile(w, 'gh', proposal(shown, { notBefore: now + 600_000 }), () => w.stopAll())).toMatchObject({ ok: false, code: 'stopped', id: 'prop-1' });
      expect((await w.windows()).refused.map(x => x.code)).toEqual(['stopped']);
    });

    it('a new approval during the check: the one it was checked against is gone, answered withdrawn; the next is checked against the new one', async () => {
      const shown = nightly();
      const w = holding();
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      // The owner narrows the approval to one project while the proposal is checked against both.
      const narrowed = () => w.setStanding({ projects: [projects.pub], limits: LIMITS, pool: 'nightly', sha256: shown });
      expect(await decideWhile(w, 'gh', proposal(shown), narrowed)).toMatchObject({ ok: false, code: 'withdrawn', id: 'prop-1' });
      expect(started).toEqual([]);
      const next = await w.accept(proposal(shown, { proposalId: 'prop-2' })) as { runId: string };
      expect(next).toMatchObject({ ok: true });
      expect(readRun(path.join(dir, 'runs'), next.runId)!.tasks.map(t => t.taskId)).toEqual(['pub-1']);
    });
  });

  describe('S19: no window starts while an agent holding a key runs', () => {
    /** The names of the agents holding a key whose terminal runs, as the handlers read them (core/key-holders.ts). */
    let holders: string[];
    /** The proposals the feed holds, or every one when the feed is not asked. */
    let heldByFeed: string[] | undefined;
    const keyed = (over: Partial<LoadWindowDeps> = {}) => createLoadWindow(sdeps({
      keyHolders: () => holders, heldProposals: () => heldByFeed ?? [], minuteMs: 60_000, ...over,
    }));
    const WAITS = 'The window starts once no agent holding a key runs.';
    beforeEach(() => {
      holders = [];
      heldByFeed = undefined;
    });

    it('held, never refused, while one runs, the agents named; checked again a minute on, and taken once none runs', async () => {
      const shown = nightly();
      const w = keyed({ heldProposals: () => heldByFeed ?? ['prop-1'] });
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      holders = ['Alpha', 'Beta'];
      expect(await w.accept(proposal(shown))).toEqual({ ok: 'later', id: 'prop-1', at: now + 60_000 });
      expect(started).toEqual([]);
      expect(notified).toEqual([]);
      expect(fs.existsSync(path.join(dir, 'private', 'load-approved.json'))).toBe(false);
      const waiting = await w.windows();
      expect(waiting.running).toEqual([]);
      expect(waiting.refused).toEqual([]);
      expect(waiting.waiting).toEqual([{ proposalId: 'prop-1', since: now, detail: `Alpha and Beta hold a provider key and are running. ${WAITS}` }]);
      // A minute on, one of them still runs: still held, the line naming it alone, since the first hold.
      const first = now;
      now += 60_000;
      holders = ['Beta'];
      expect(await w.accept(proposal(shown))).toEqual({ ok: 'later', id: 'prop-1', at: now + 60_000 });
      expect((await w.windows()).waiting).toEqual([{ proposalId: 'prop-1', since: first, detail: `Beta holds a provider key and is running. ${WAITS}` }]);
      // None runs: taken, and nothing waits.
      now += 60_000;
      holders = [];
      expect(await w.accept(proposal(shown))).toMatchObject({ ok: true, id: 'prop-1' });
      expect(started).toHaveLength(1);
      expect((await w.windows()).waiting).toEqual([]);
    });

    it('many agents: the first five named, and how many more', async () => {
      const shown = nightly();
      const w = keyed({ heldProposals: () => ['prop-1'] });
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      holders = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'];
      await w.accept(proposal(shown));
      expect((await w.windows()).waiting[0]?.detail).toBe(`A1, A2, A3, A4, A5 and 2 more hold a provider key and are running. ${WAITS}`);
    });

    it('one that starts while the pool is planned, the last wait before the window: no window', async () => {
      const shown = nightly();
      const plain = deps();
      let reached!: () => void;
      let open!: () => void;
      const there = new Promise<void>(r => { reached = r; });
      const gate = new Promise<void>(r => { open = r; });
      let gating = false;
      const w = keyed({
        git: async (cwd, args) => { if (gating && args[0] === 'cat-file') { reached(); await gate; } return plain.git(cwd, args); },
      });
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      gating = true;
      const deciding = w.accept(proposal(shown));
      await there;
      holders = ['Alpha'];
      open();
      expect(await deciding).toEqual({ ok: 'later', id: 'prop-1', at: now + 60_000 });
      expect(started).toEqual([]);
    });

    it('the proposal\'s own refusals come first: refused, never held', async () => {
      const shown = nightly();
      const w = keyed();
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      holders = ['Alpha'];
      expect(await w.accept(proposal(shown, { proposalId: 'p-long', lengthMinutes: 500 }))).toMatchObject({ ok: false, code: 'window_too_long' });
      expect(await w.accept(proposal(shown, { proposalId: 'p-late', notBefore: now - 7_200_000, notAfter: now - 1 }))).toMatchObject({ ok: false, code: 'too_late' });
      disk = 3;
      expect(await w.accept(proposal(shown, { proposalId: 'p-disk' }))).toMatchObject({ ok: false, code: 'disk_floor' });
      disk = 120;
      // One not open yet is held until it opens, as before: not yet waiting on anyone.
      expect(await w.accept(proposal(shown, { proposalId: 'p-soon', notBefore: now + 600_000 }))).toEqual({ ok: 'later', id: 'p-soon', at: now + 600_000 });
      holders = [];
      expect(await w.accept(proposal(shown, { proposalId: 'p-run' }))).toMatchObject({ ok: true });
      holders = ['Alpha'];
      expect(await w.accept(proposal(shown, { proposalId: 'p-second' }))).toMatchObject({ ok: false, code: 'window_running' });
      heldByFeed = ['p-long', 'p-late', 'p-disk', 'p-soon', 'p-run', 'p-second'];
      expect((await w.windows()).waiting).toEqual([]);
    });

    it('the line goes once the proposal is refused, withdrawn by the back office, after the owner\'s Stop, or once the feed holds it no more', async () => {
      const shown = nightly();
      const w = keyed();
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      holders = ['Alpha'];
      heldByFeed = ['w-1', 'w-2', 'w-3', 'w-4'];
      for (const id of heldByFeed) expect(await w.accept(proposal(shown, { proposalId: id }))).toMatchObject({ ok: 'later', id });
      expect((await w.windows()).waiting.map(x => x.proposalId)).toEqual(['w-1', 'w-2', 'w-3', 'w-4']);
      // The back office withdraws w-1; the feed lets w-2 go (no longer held there); w-3 passes its notAfter.
      w.proposalWithdrawn('w-1');
      heldByFeed = ['w-1', 'w-3', 'w-4'];
      now += 3_600_000;
      expect(await w.accept(proposal(shown, { proposalId: 'w-3', notAfter: now - 1 }))).toMatchObject({ ok: false, code: 'too_late' });
      expect((await w.windows()).waiting.map(x => x.proposalId)).toEqual(['w-4']);
      // The owner's Stop: every proposal held is refused (the feed), and nothing waits.
      w.stopAll();
      expect((await w.windows()).waiting).toEqual([]);
    });
  });

  describe('S20: a window ends when an agent holding a key starts', () => {
    const WHY = 'Keyed holds a provider key and started.';

    it('the window running ends: its stop recorded with the agent named, the back office told, its sessions stopped', async () => {
      const ended: Array<[string, string]> = [];
      const shown = nightly();
      const w = createLoadWindow(sdeps({ ended: (id, reason) => { ended.push([id, reason]); } }));
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      const r = await w.accept(proposal(shown)) as { runId: string };
      now += 5 * 60_000;
      expect(w.keyHolderStarted('Keyed')).toEqual({ ended: r.runId });
      expect(w.isRunning(r.runId)).toBe(false);
      expect(stopped).toEqual([r.runId]);
      expect(ended).toEqual([['prop-1', 'key_holder']]);
      const view = await w.windows();
      expect(view.running).toEqual([]);
      expect(view.ended.find(x => x.runId === r.runId)?.stop).toEqual({ reason: 'key_holder', at: now, detail: WHY });
      // The run's own record says so too.
      expect(readRun(path.join(dir, 'runs'), r.runId)!.stop).toEqual({ reason: 'key_holder', at: now, detail: WHY });
    });

    it('a window past its time whose sessions still finish is still the window, and ends with them', async () => {
      const ended: Array<[string, string]> = [];
      const shown = nightly();
      const w = createLoadWindow(sdeps({ busy: () => true, ended: (id, reason) => { ended.push([id, reason]); } }));
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      const r = await w.accept(proposal(shown)) as { runId: string };
      now += 61 * 60_000;
      expect((await w.windows()).running.map(x => x.runId)).toEqual([r.runId]);
      expect(w.keyHolderStarted('Keyed')).toEqual({ ended: r.runId });
      expect(stopped).toEqual([r.runId]);
      expect(ended).toEqual([['prop-1', 'key_holder']]);
      expect((await w.windows()).running).toEqual([]);
    });

    it('no window running: nothing stopped, nothing recorded; a window already ended keeps its own reason', async () => {
      const ended: Array<[string, string]> = [];
      const shown = nightly();
      const w = createLoadWindow(sdeps({ ended: (id, reason) => { ended.push([id, reason]); } }));
      expect(w.keyHolderStarted('Keyed')).toEqual({});
      await w.setStanding({ projects: [projects.pub, projects.fresh], limits: LIMITS, pool: 'nightly', sha256: shown });
      expect(w.keyHolderStarted('Keyed')).toEqual({});
      const r = await w.accept(proposal(shown)) as { runId: string };
      w.stopAll();
      expect(stopped).toEqual([r.runId]);
      expect(ended).toEqual([['prop-1', 'switch']]);
      now += 60_000;
      expect(w.keyHolderStarted('Keyed')).toEqual({});
      expect(stopped).toEqual([r.runId]);
      expect(ended).toEqual([['prop-1', 'switch']]);
      expect((await w.windows()).ended.find(x => x.runId === r.runId)?.stop).toMatchObject({ reason: 'switch' });
    });
  });
});
