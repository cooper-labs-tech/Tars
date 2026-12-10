import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createLessons } from '../../../electron/services/lessons';
import { resetLessonsStore } from '../../../electron/services/lessons-runtime';
import {
  bindOnWindowName, defaultsBoundIn, isReviewerName, migrateDefaultCorrectors, suggestedCorrectors,
} from '../../../electron/services/default-correctors';

/**
 * The default correctors (reports/self-learning/PLAN.md §12 Q2, the Audit's binding of 07/12): the project's Audit, QA
 * and Design Reviewer teach without the owner's confirmation, bound by id when the window names them, or once, by the
 * version's migration at its first launch. A name an agent gives (create_agent, update_agent, across projects, a hand
 * edit of agents.json) binds nothing: it is only suggested to the owner.
 *
 * Every way it can fail, written before the code:
 * N1. A name that says Audit, QA or Design Reviewer, as whole words in any case and with any separator, is not taken
 *     for a reviewer's: "Tars - Audit Engineer", "Tars-QA", "qa", "AUDIT", "tars_qa", "Design Reviewer",
 *     "design-reviewer", "Lead  Design   Reviewer".
 * N2. A name that only holds the letters is taken for one: "Auditorium", "Audits", "Auditor", "QAT", "TarsQA", "Q A",
 *     "Design", "Reviewer", "Reviewer Design", "Design Reviewers", "DesignReviewer"; or anything but a string throws.
 * S1. A default the window binds is not kept by id in its own project's list, or lands in another project's.
 * S2. An owner's removal is undone: the agent he removed is bound again by a later window name.
 * S3. A project whose list the owner emptied is given a default corrector; or the owner's own naming there is refused,
 *     after which the defaults stay off.
 * S4. A project with no list is written as an empty one (its defaults turned off) by anything but the owner.
 * S5. While the correctors file cannot be read, a binding answers true or writes over it.
 * S6. The file with its removals is refused by its own reader, every project's correctors lost; or a removals section
 *     in another shape is taken.
 * S7. A correctors write that fails (a full disk, a private folder that refuses writes) throws out of a binding, which
 *     the window's create and rename call once the agent is saved: the window would be told of a failure for an agent
 *     it made, and what follows would be skipped (a new orchestrator's handover, the runners' restart). Or the binding
 *     answers true though nothing was kept, or changes the file, or says nothing in the log, or the agent is not offered
 *     instead. The owner's own naming must still fail aloud there: the window says what failed.
 * M1. The migration binds an agent whose name is not a reviewer's, or a chat's runner; or misses one whose name is, in
 *     any project.
 * M2. It runs twice: a second launch binds an agent named since (a hand edit of agents.json), or records a second
 *     notice.
 * M3. What it bound, project by project, is not kept for the owner's notice, names another project's agents, or names
 *     a project where it bound none.
 * M4. It binds into a project the owner emptied, or an agent the owner removed.
 * M5. While the correctors file cannot be read it binds nothing, and still runs again at a later launch, when agents may
 *     have taken names in between: it must count as run (the reviewers are then suggested, never bound).
 * M6. main.ts runs it anywhere but between the agents' load and the API server's start: a rename sent over the API in
 *     the first second of the first launch would be read as an old name.
 * M7. A correctors write that fails throws out of the migration, which main.ts runs before the window opens: Tars quits
 *     at every launch, its record never written. Or the migration then does not count as run, and a later launch binds
 *     names given since; or the reviewers it could not bind are not offered to the owner.
 * M8. It stops at the first write that fails: the reviewers after one that passed are not bound; or its record, the
 *     owner's notice, names an agent it could not bind.
 * G1. The suggestions list an agent already a corrector, one the owner removed, another project's, a chat's runner, or
 *     a name that is not a reviewer's; or miss an agent-named QA; or suggest anything while the file cannot be read.
 */

let dir: string;
const A = '/projects/alpha';
const B = '/projects/beta';
const correctorsFile = () => path.join(dir, 'lesson-correctors.json');
const markerFile = () => path.join(dir, 'lesson-default-correctors.json');
const fresh = () => {
  const s = createLessons({
    file: path.join(dir, 'lessons.json'), correctorsFile: correctorsFile(),
    tripwireKey: () => undefined, names: () => ({ privateNames: [], fleetNames: [] }), writeDelayMs: 0,
  });
  resetLessonsStore(s);
  return s;
};
type Fleet = Array<{ id: string; name?: string; projectPath: string; kind?: string }>;
const a = (id: string, name: string, projectPath = A, kind?: string) => ({ id, name, projectPath, ...(kind ? { kind } : {}) });
const migrate = (fleet: Fleet, at = Date.UTC(2026, 11, 7, 9)) => migrateDefaultCorrectors(fleet, { file: markerFile(), now: at });
/**
 * Every write of the correctors file fails from now on, as on a full disk, on every system and under any account: a
 * folder stands where the write puts its temporary file. The file itself still reads.
 */
const unwritable = () => fs.mkdirSync(`${correctorsFile()}.tmp`);
/** The errors logged while `run` runs, kept from the test's output. */
function loggedErrors<T>(run: () => T, onFirst?: () => void): { result?: T; thrown?: unknown; errors: string[] } {
  const errors: string[] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
    if (errors.length === 1) onFirst?.();
  });
  try {
    return { result: run(), errors };
  } catch (thrown) {
    return { thrown, errors };
  } finally {
    spy.mockRestore();
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-default-correctors-'));
});
afterEach(() => {
  resetLessonsStore(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('N1, N2. the name rule', () => {
  it('N1: Audit, QA and Design Reviewer as whole words, any case, any separator', () => {
    for (const name of ['Tars - Audit Engineer', 'Tars-QA', 'qa', 'QA', 'AUDIT', 'tars_qa', 'QA Lead', 'Audit',
      'Design Reviewer', 'design-reviewer', 'Lead  Design   Reviewer', 'Tars - Design Reviewer', '[QA]', 'qa2 QA']) {
      expect(isReviewerName(name), name).toBe(true);
    }
  });

  it('N2: the letters alone are not the word; anything but a string is no name', () => {
    for (const name of ['Auditorium', 'Audits', 'Auditor', 'QAT', 'TarsQA', 'Q A', 'Q.A.', 'qa2', 'Design', 'Reviewer',
      'Reviewer Design', 'Design Reviewers', 'DesignReviewer', 'Designer Reviewer', '', 'Tars-Orchestrator']) {
      expect(isReviewerName(name), name).toBe(false);
    }
    for (const name of [undefined, null, 7, ['QA'], { name: 'QA' }]) expect(isReviewerName(name)).toBe(false);
  });
});

describe('S1 to S7. the window binds into the store', () => {
  it('S1: a reviewer the window names is bound by id in its own project only; another name binds nothing', () => {
    const s = fresh();
    expect(bindOnWindowName(a('qa', 'Tars-QA'), undefined)).toBe(true);
    expect(bindOnWindowName(a('w', 'Worker'), undefined)).toBe(false);
    expect(bindOnWindowName(a('bqa', 'QA', B), undefined)).toBe(true);
    expect([s.correctorsOf(A), s.correctorsOf(B)]).toEqual([['qa'], ['bqa']]);
    // The same name set again (an edit that keeps it) binds nothing new; a new reviewer's name does.
    expect(bindOnWindowName(a('w', 'Worker'), 'Worker')).toBe(false);
    expect(bindOnWindowName(a('w2', 'Design Reviewer'), 'Design Reviewer')).toBe(false);
    expect(s.correctorsOf(A)).toEqual(['qa']);
    expect(bindOnWindowName(a('w2', 'Design Reviewer'), 'W2')).toBe(true);
    expect(fresh().correctorsOf(A)).toEqual(['qa', 'w2']);
  });

  it('S2: an agent the owner removed is not bound again by a later window name, until he names it himself', () => {
    const s = fresh();
    bindOnWindowName(a('qa', 'Tars-QA'), undefined);
    bindOnWindowName(a('au', 'Audit'), undefined);
    expect(s.setCorrectors(A, ['au'])).toBe(true);
    expect(s.removedOf(A)).toEqual(['qa']);
    expect(bindOnWindowName(a('qa', 'QA Lead'), 'Tars-QA')).toBe(false);
    expect(fresh().correctorsOf(A)).toEqual(['au']);
    // His own "Make it a corrector" takes it off the removed list.
    expect(s.setCorrectors(A, ['au', 'qa'])).toBe(true);
    expect([s.correctorsOf(A), s.removedOf(A)]).toEqual([['au', 'qa'], []]);
  });

  it('S3: a project the owner emptied takes no default; his own naming there is taken, and turns them back on', () => {
    const s = fresh();
    bindOnWindowName(a('qa', 'Tars-QA'), undefined);
    expect(s.setCorrectors(A, [])).toBe(true);
    expect(bindOnWindowName(a('qa2', 'QA'), undefined)).toBe(false);
    expect(fresh().correctorsOf(A)).toEqual([]);
    expect(s.setCorrectors(A, ['qa2'])).toBe(true);
    expect(bindOnWindowName(a('dr', 'Design Reviewer'), 'Dee')).toBe(true);
    expect(s.correctorsOf(A)).toEqual(['qa2', 'dr']);
  });

  it('S4: nothing but the owner writes a project as an empty list', () => {
    fresh();
    bindOnWindowName(a('w', 'Worker'), undefined);
    migrate([a('w', 'Worker'), a('bw', 'Builder', B)]);
    expect(fs.existsSync(correctorsFile())).toBe(false);
    bindOnWindowName(a('qa', 'QA'), undefined);
    expect(JSON.parse(fs.readFileSync(correctorsFile(), 'utf8')).projects).toEqual({ [A]: ['qa'] });
  });

  it('S5: while the correctors file cannot be read, a binding answers false and leaves it as it is', () => {
    const s = fresh();
    const text = '{"version":1,"projects":{"/projects/beta":["b1"]';
    fs.writeFileSync(correctorsFile(), text);
    expect(bindOnWindowName(a('qa', 'QA'), undefined)).toBe(false);
    expect(fs.readFileSync(correctorsFile(), 'utf8')).toBe(text);
    expect(s.removedOf(A)).toEqual([]);
  });

  it('S6: the file with its removals reads back whole; removals in another shape are not the list', () => {
    const s = fresh();
    bindOnWindowName(a('qa', 'QA'), undefined);
    bindOnWindowName(a('bqa', 'QA', B), undefined);
    s.setCorrectors(A, []);
    const t = fresh();
    expect(t.correctorsLoadFailure()).toBeUndefined();
    expect([t.correctorsOf(A), t.correctorsOf(B), t.removedOf(A)]).toEqual([[], ['bqa'], ['qa']]);
    for (const removed of ['{"/projects/alpha":"qa"}', '{"/projects/alpha":[7]}', '["qa"]', '"qa"']) {
      const text = `{"version":1,"projects":{"/projects/beta":["b1"]},"removed":${removed}}`;
      fs.writeFileSync(correctorsFile(), text);
      const u = fresh();
      expect(u.correctorsLoadFailure()?.reason, removed).toBe('unparsable');
      expect(fs.readFileSync(correctorsFile(), 'utf8'), removed).toBe(text);
    }
  });

  it('S7: a correctors write that fails binds no one and throws nothing; the owner\'s own naming still fails aloud', () => {
    const s = fresh();
    s.setCorrectors(B, ['b1']);
    const text = fs.readFileSync(correctorsFile(), 'utf8');
    unwritable();
    const bind = loggedErrors(() => bindOnWindowName(a('qa', 'Tars-QA'), undefined));
    expect(bind.thrown, String(bind.thrown)).toBeUndefined();
    expect(bind.result).toBe(false);
    expect(fs.readFileSync(correctorsFile(), 'utf8')).toBe(text);
    expect(s.correctorsOf(A)).toEqual([]);
    expect(suggestedCorrectors(A, [a('qa', 'Tars-QA')])).toEqual(['qa']);
    // One sentence, naming the agent and its project.
    expect(bind.errors).toHaveLength(1);
    expect(bind.errors[0]).toContain('qa');
    expect(bind.errors[0]).toContain(A);
    // The owner's click is his: it is not swallowed, and the window is told.
    expect(() => s.setCorrectors(A, ['qa'])).toThrow();
    expect(fs.readFileSync(correctorsFile(), 'utf8')).toBe(text);
  });
});

describe('M1 to M8. the migration at the version\'s first launch', () => {
  const fleet: Fleet = [
    a('lead', 'Tars-Orchestrator'), a('qa', 'Tars-QA'), a('au', 'Tars - Audit Engineer'), a('dr', 'Tars - Design Reviewer'),
    a('room', 'Auditorium'), a('runner', 'QA', A, 'chat'), a('bqa', 'QA', B), a('bw', 'Builder', B), a('cw', 'Coder', '/projects/gamma'),
  ];

  it('M1, M3: every reviewer of every project is bound, and what it bound is kept for each project\'s notice', () => {
    const s = fresh();
    const r = migrate(fleet);
    expect(r.ran).toBe(true);
    expect([s.correctorsOf(A), s.correctorsOf(B), s.correctorsOf('/projects/gamma')]).toEqual([['qa', 'au', 'dr'], ['bqa'], []]);
    expect(r.bound).toEqual({
      [A]: [{ id: 'qa', name: 'Tars-QA' }, { id: 'au', name: 'Tars - Audit Engineer' }, { id: 'dr', name: 'Tars - Design Reviewer' }],
      [B]: [{ id: 'bqa', name: 'QA' }],
    });
    const at = new Date(Date.UTC(2026, 11, 7, 9)).toISOString();
    expect(defaultsBoundIn(A, markerFile())).toEqual({ at, agents: r.bound[A] });
    expect(defaultsBoundIn(B, markerFile())).toEqual({ at, agents: r.bound[B] });
    expect(defaultsBoundIn('/projects/gamma', markerFile())).toBeUndefined();
    if (process.platform !== 'win32') expect(fs.statSync(markerFile()).mode & 0o777).toBe(0o600);
  });

  it('M2: a second launch binds nothing, even an agent a hand edit of agents.json named QA since', () => {
    const s = fresh();
    migrate(fleet);
    const first = fs.readFileSync(markerFile(), 'utf8');
    const again = migrate([...fleet, a('late', 'QA'), a('blate', 'Audit', B)], Date.UTC(2026, 11, 8, 9));
    expect(again).toEqual({ ran: false, bound: {} });
    expect([s.correctorsOf(A), s.correctorsOf(B)]).toEqual([['qa', 'au', 'dr'], ['bqa']]);
    expect(fs.readFileSync(markerFile(), 'utf8')).toBe(first);
  });

  it('M4: a project the owner emptied, and an agent he removed, stay as he left them', () => {
    const s = fresh();
    s.setCorrectors(B, []);
    s.setCorrectors(A, ['qa']);
    s.setCorrectors(A, ['au']);
    const r = migrate(fleet);
    expect([s.correctorsOf(A), s.correctorsOf(B)]).toEqual([['au', 'dr'], []]);
    expect(r.bound).toEqual({ [A]: [{ id: 'dr', name: 'Tars - Design Reviewer' }] });
  });

  it('M5: a correctors file it cannot read binds nothing, and the migration still counts as run', () => {
    fresh();
    const text = 'not the list';
    fs.writeFileSync(correctorsFile(), text);
    expect(migrate(fleet)).toEqual({ ran: true, bound: {} });
    fs.writeFileSync(correctorsFile(), '{"version":1,"projects":{}}');
    const s = fresh();
    expect(migrate(fleet, Date.UTC(2026, 11, 8, 9))).toEqual({ ran: false, bound: {} });
    expect(s.correctorsOf(A)).toEqual([]);
    expect(defaultsBoundIn(A, markerFile())).toBeUndefined();
  });

  it('M6: main.ts runs it after the agents are loaded and before the API server starts', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'electron', 'main.ts'), 'utf8');
    const load = main.indexOf('\n  loadAgents();');
    const run = main.indexOf('\n  migrateDefaultCorrectors(');
    const api = main.indexOf('\n  initApiServer();');
    expect([load, run, api].every(i => i > -1), 'the three calls, each a statement of the start').toBe(true);
    expect(load).toBeLessThan(run);
    expect(run).toBeLessThan(api);
    // Nothing between them waits: the API cannot be reached before the migration has written.
    expect(main.slice(run, run + main.slice(run).indexOf('\n', 1))).not.toMatch(/await|then\(|setTimeout|setImmediate/);
  });

  it('M7: a correctors write that fails throws nothing; the migration records it ran, binds no one, and offers them', () => {
    const s = fresh();
    unwritable();
    const run = loggedErrors(() => migrate(fleet));
    expect(run.thrown, String(run.thrown)).toBeUndefined();
    expect(run.result).toEqual({ ran: true, bound: {} });
    // Each reviewer it could not bind is said, one sentence each: it went on after the first.
    expect(run.errors).toHaveLength(4);
    expect(fs.existsSync(markerFile())).toBe(true);
    expect(defaultsBoundIn(A, markerFile())).toBeUndefined();
    expect(suggestedCorrectors(A, fleet)).toEqual(['qa', 'au', 'dr']);
    expect(suggestedCorrectors(B, fleet)).toEqual(['bqa']);
    // The disk has room again: a later launch runs nothing, even for a name given since; the reviewers stay offered.
    fs.rmdirSync(`${correctorsFile()}.tmp`);
    expect(migrate([...fleet, a('late', 'QA')], Date.UTC(2026, 11, 8, 9))).toEqual({ ran: false, bound: {} });
    expect([s.correctorsOf(A), s.correctorsOf(B)]).toEqual([[], []]);
  });

  it('M8: after a write that fails it goes on; its record names only whom it bound', () => {
    const s = fresh();
    unwritable();
    // The first failure is said, and the disk has room again: the reviewers after it are bound.
    const run = loggedErrors(() => migrate(fleet), () => fs.rmdirSync(`${correctorsFile()}.tmp`));
    expect(run.thrown, String(run.thrown)).toBeUndefined();
    expect(run.errors).toHaveLength(1);
    expect(run.result).toEqual({
      ran: true,
      bound: { [A]: [{ id: 'au', name: 'Tars - Audit Engineer' }, { id: 'dr', name: 'Tars - Design Reviewer' }], [B]: [{ id: 'bqa', name: 'QA' }] },
    });
    expect([s.correctorsOf(A), s.correctorsOf(B)]).toEqual([['au', 'dr'], ['bqa']]);
    expect(defaultsBoundIn(A, markerFile())?.agents).toEqual(run.result?.bound[A]);
    expect(suggestedCorrectors(A, fleet)).toEqual(['qa']);
  });
});

describe('G1. what the correctors view suggests', () => {
  it('the project\'s reviewers neither bound nor removed, and nothing while the file cannot be read', () => {
    const s = fresh();
    const fleet: Fleet = [
      a('qa', 'QA'), a('au', 'Audit'), a('gone', 'QA Two'), a('agent-named', 'QA'), a('w', 'Worker'), a('room', 'Auditorium'),
      a('runner', 'QA', A, 'chat'), a('bqa', 'QA', B),
    ];
    bindOnWindowName(a('qa', 'QA'), undefined);
    bindOnWindowName(a('au', 'Audit'), undefined);
    bindOnWindowName(a('gone', 'QA Two'), undefined);
    s.setCorrectors(A, ['qa', 'au']);
    expect(suggestedCorrectors(A, fleet)).toEqual(['agent-named']);
    expect(suggestedCorrectors(B, fleet)).toEqual(['bqa']);
    fs.writeFileSync(correctorsFile(), 'not the list');
    expect(suggestedCorrectors(A, fleet)).toEqual([]);
  });
});
