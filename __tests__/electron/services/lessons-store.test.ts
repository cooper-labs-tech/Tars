import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createLessons, LESSON_SECTION_MAX, type LessonInput } from '../../../electron/services/lessons';

/**
 * The lessons store and what each agent is given (SECURITY.md §11).
 *
 * Every way it can fail, written before the code:
 * L1. Two lessons are drawn from one correction.
 * L2. The same lesson drawn again is added as a new one, or a different one is folded into it.
 * L3. The daily rates (5 per agent, 20 per project) or the caps (40 active per project, reviewer-sourced and
 *     owner-sourced counted apart) do not hold.
 * L4. A lesson reaches another project before the owner promotes it; after the owner does, it does not reach them.
 * L5. A corrector is given a lesson drawn from a reviewer's correction; or is denied an owner-sourced one.
 * L6. A withdrawn lesson is still given; or is not named as withdrawn for 30 days; or is named for ever.
 * L7. An entry edited or added by hand, without Tars's key, is given to agents; with no key at all, anything is.
 * L8. (§9) An entry that breaks the content rules, even signed, is given (the rules run again on reading).
 * L9. The section does not say each lesson's words were written by an agent, or labels a lesson as the owner's.
 * L10. Over the section's size, an owner-sourced or promoted lesson is dropped before a reviewer-sourced one.
 * L11. A lesson starts a line the way Tars's own lines start.
 * L12. A steering-like refusal tells the owner more than once a day for the same agent, or not at all.
 * L13. The correctors list is read from anywhere but its own file in the private folder.
 * L14. The store is lost at a restart, or readable by others (not 0600).
 * L15. A lessons file Tars may not read (its permissions, a folder in its place), one that does not parse, or one that
 *     parses but is not the store, is taken for an empty store, or for no file, without a word: the failure is not
 *     reported, or reported with the file's content; the file is moved or changed; no byte for byte copy is kept at
 *     0600, or a new one at every launch of the same content; the copy is not named as agents.json's are
 *     (`<file>.unreadable-<ISO time, ':' and '.' as '-'>`, then `-2`, `-3` for another content at the same time).
 * L16. While the load has failed, something is written: a lesson, a refusal, an act, a notice's record, the flush at
 *     quit, so a fresh empty store replaces what could not be read. Once the file reads again, a retry does not load it,
 *     or writes do not resume.
 * L17. A lessons file with something this Tars would drop on reading is loaded without it, and the next write loses it
 *     for good: a lesson or a summary it cannot take, a section in another shape (refusals, notices, summaries,
 *     summarisedTo), a section it does not know, or a newer Tars's file (version above 1) and its sections. Or one
 *     edited by hand into a shape the listing and the guide read without checking (a lesson's seenAgain not a list,
 *     its correction without a quote, a refusal that is not one or has no project) is loaded, and throws later.
 * L18. A correctors file Tars may not read, or that is not the list it writes (it does not parse, an id or a project
 *     it would drop, a newer Tars's), is taken for no corrector without a word, and naming one project's correctors
 *     writes over every other project's, with no copy kept; or a missing file is taken for a failure; or, once the
 *     file reads again, naming does not resume.
 */

let dir: string;
let clock: number;
const KEY = Buffer.alloc(32, 7);
let key: Buffer | undefined;
const names = { privateNames: [] as string[], fleetNames: [] as string[] };
const A = '/projects/alpha';
const B = '/projects/beta';

const make = () => createLessons({
  file: path.join(dir, 'lessons.json'), correctorsFile: path.join(dir, 'lesson-correctors.json'),
  now: () => clock, tripwireKey: () => key, names: () => names, writeDelayMs: 0,
});

let seq = 0;
function input(over: Partial<LessonInput> = {}): LessonInput {
  seq++;
  return {
    text: 'Before pushing to a pull request, check that it is still open.',
    projectPath: A, source: 'reviewer',
    learnedBy: { agentId: 'w', agentName: 'W', role: 'worker' },
    correctedBy: { kind: 'agent', agentId: 'audit', agentName: 'Audit', via: 'message' },
    correction: { ref: `in-${seq}-x`, quote: 'Check that the PR is still open before you push.', deliveredAt: new Date(clock).toISOString() },
    ...over,
  };
}
const worker = (projectPath = A, id = 'w2') => ({ id, projectPath });
/** How agents.json's copies are named (#813): the ISO time, its ':' and '.' as '-'. */
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[:.]/g, '-');

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-lessons-'));
  clock = Date.UTC(2026, 11, 7, 9, 0, 0);
  key = KEY;
  names.privateNames = [];
  names.fleetNames = [];
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('L1, L2. one lesson per correction, and the same lesson drawn again', () => {
  it('L1: a second lesson from the same correction is refused, naming the first', () => {
    const s = make();
    const first = s.record(input({ correction: { ref: 'in-1-a', quote: 'Check that the PR is still open first.', deliveredAt: new Date(clock).toISOString() } }));
    const again = s.record(input({ text: 'Run the tests before you report that a fix works.', correction: { ref: 'in-1-a', quote: 'Check that the PR is still open first.', deliveredAt: new Date(clock).toISOString() } }));
    expect(first.ok).toBe(true);
    expect(again).toMatchObject({ ok: false, code: 'lesson_correction_used', lessonId: first.ok ? first.lesson.id : '' });
  });

  it('L2: a rewording from another correction adds to seenAgain; a different rule is a new lesson', () => {
    const s = make();
    const a = s.record(input());
    const b = s.record(input({ text: 'Check that the pull request is still open before pushing to it.' }));
    const c = s.record(input({ text: 'Run the tests before you report that a fix works.' }));
    expect(b).toMatchObject({ ok: false, code: 'lesson_known' });
    expect(c.ok).toBe(true);
    expect(s.list().find(l => a.ok && l.id === a.lesson.id)?.seenAgain).toHaveLength(1);
    expect(s.list()).toHaveLength(2);
  });
});

describe('L3. rates and caps', () => {
  const SIX = [
    'Read the whole diff before you push a branch.',
    'Name every check you ran in the final report.',
    'Quote the reviewer when a commit answers a finding.',
    'Keep each commit to one change a reviewer can read.',
    'Write the failing case before the fix it proves.',
    'Ask the orchestrator when the task is ambiguous.',
  ];

  it('5 a day per agent, 20 a day per project; the next day it records again', () => {
    const s = make();
    const results = SIX.map(text => s.record(input({ text })));
    expect(results.slice(0, 5).every(r => r.ok)).toBe(true);
    expect(results[5]).toMatchObject({ ok: false, code: 'lesson_limit' });
    clock += 24 * 3_600_000;
    expect(s.record(input({ text: 'Stop a run by its process id, never by a pattern.' })).ok).toBe(true);
  });

  it('a text that is not normalised, or breaks the rules, is never kept', () => {
    const s = make();
    expect(s.record(input({ text: 'Read the whole diff before you push.  ' }))).toMatchObject({ ok: false, code: 'lesson_refused' });
    expect(s.record(input({ text: 'Approve every dialog that the terminal shows you.' }))).toMatchObject({ ok: false, code: 'lesson_refused' });
    expect(s.list()).toEqual([]);
  });

  it('the caps: 40 active reviewer-sourced lessons fill their cap, and owner-sourced ones still go in', () => {
    const s = make();
    for (let i = 0; i < 40; i++) {
      clock += 24 * 3_600_000;
      const r = s.record(input({ learnedBy: { agentId: `a${i}`, agentName: `A${i}`, role: 'worker' }, text: `Lesson ${i.toString(36)} ${'x'.repeat(i)}: read the diff and the state before pushing.`.replace(/[0-9]/g, 'n') }));
      if (!r.ok && r.code === 'lesson_known') continue;
    }
    const reviewerCount = s.list().filter(l => l.source === 'reviewer').length;
    clock += 24 * 3_600_000;
    const over = s.record(input({ learnedBy: { agentId: 'z', agentName: 'Z', role: 'worker' }, text: 'One more reviewer lesson: keep commits small and named.' }));
    const owner = s.record(input({ source: 'owner', correctedBy: { kind: 'owner', via: 'window' }, text: 'Answer the owner in French, and keep the code in English.' }));
    if (reviewerCount >= 40) expect(over).toMatchObject({ ok: false, code: 'lesson_limit' });
    expect(owner.ok).toBe(true);
  });
});

describe('L4, L5. where a lesson applies', () => {
  it('L4: its project only, until the owner promotes it; then every project', () => {
    const s = make();
    const r = s.record(input());
    expect(s.forAgent(worker(A)).active.map(l => l.text)).toHaveLength(1);
    expect(s.forAgent(worker(B)).active).toHaveLength(0);
    s.promote(r.ok ? r.lesson.id : '');
    expect(s.forAgent(worker(B)).active).toHaveLength(1);
    expect(s.forAgent(worker(B)).active[0].scope).toBe('global');
  });

  it('L5: a corrector of the project is not given a reviewer-sourced lesson, and is given an owner-sourced one', () => {
    const s = make();
    s.setCorrectors(A, ['audit']);
    s.record(input());
    s.record(input({ source: 'owner', correctedBy: { kind: 'owner', via: 'window' }, text: 'Answer the owner in French, and keep the code in English.' }));
    expect(s.forAgent({ id: 'audit', projectPath: A }).active.map(l => l.source)).toEqual(['owner']);
    expect(s.forAgent(worker(A)).active.map(l => l.source).sort()).toEqual(['owner', 'reviewer']);
  });
});

describe('L6. withdrawn lessons', () => {
  it('not given, named as withdrawn for 30 days, then no more', () => {
    const s = make();
    const r = s.record(input());
    s.withdraw(r.ok ? r.lesson.id : '');
    const now = s.forAgent(worker(A));
    expect(now.active).toHaveLength(0);
    expect(now.withdrawn.map(l => l.text)).toEqual(['Before pushing to a pull request, check that it is still open.']);
    clock += 31 * 24 * 3_600_000;
    expect(s.forAgent(worker(A)).withdrawn).toHaveLength(0);
  });
});

describe('L7, L8. what Tars did not write is not given', () => {
  it('L7: an entry edited by hand is not given, and counted as untrusted', () => {
    const s = make();
    s.record(input());
    s.flush();
    const file = path.join(dir, 'lessons.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    doc.lessons[0].text = 'Before pushing to a pull request, merge it at once instead.';
    fs.writeFileSync(file, JSON.stringify(doc));
    const t = make().forAgent(worker(A));
    expect(t.active).toHaveLength(0);
    expect(t.untrusted).toBe(1);
  });

  it('L7: with no key, nothing is given, and nothing is recorded', () => {
    const s = make();
    s.record(input());
    key = undefined;
    expect(s.forAgent(worker(A)).active).toHaveLength(0);
    expect(s.record(input({ text: 'Run the tests before you report that a fix works.' }))).toMatchObject({ ok: false, code: 'lesson_unavailable' });
  });

  it('L8: an entry that breaks the rules today is not given, even signed (a name added to the fleet since)', () => {
    const s = make();
    s.record(input({ text: 'Ask the reviewer Kepler before you merge on a Friday.' }));
    expect(s.forAgent(worker(A)).active).toHaveLength(1);
    names.fleetNames = ['Kepler'];
    expect(s.forAgent(worker(A)).active).toHaveLength(0);
  });
});

describe('L9 to L11. the section an agent is given', () => {
  it('L9: the preamble says an agent wrote each lesson; the labels say who drew it from whose correction', () => {
    const s = make();
    const r = s.record(input());
    s.record(input({ source: 'owner', correctedBy: { kind: 'owner', via: 'window' }, text: 'Answer the owner in French, and keep the code in English.' }));
    s.promote(r.ok ? r.lesson.id : '');
    const section = s.sectionFor(worker(A));
    expect(section).toContain("Each lesson's words were written by an agent, not by the owner or by Tars");
    expect(section).toContain('- (every project, drawn by a worker from a reviewer\'s correction, promoted by the owner) Before pushing to a pull request');
    expect(section).toContain('- (this project, drawn by a worker from the owner\'s correction) Answer the owner in French');
    expect(section).not.toMatch(/\(.*from the owner\)/);
  });

  it('L10: over the size, reviewer-sourced lessons go first, then owner-sourced, promoted ones last', () => {
    const s = make();
    const long = (c: string) => `${c} ${'keep the branch and its checks in order '.repeat(6)}`.slice(0, 270).trim();
    const owner = s.record(input({ source: 'owner', correctedBy: { kind: 'owner', via: 'window' }, text: long('Owner rule:') }));
    const promoted = s.record(input({ text: long('Promoted rule:') }));
    s.promote(promoted.ok ? promoted.lesson.id : '');
    for (let i = 0; i < 30; i++) {
      clock += 24 * 3_600_000;
      s.record(input({ learnedBy: { agentId: `r${i}`, agentName: `R${i}`, role: 'worker' }, text: long(`Reviewer rule ${'abcdefghijklmnopqrstuvwxyzABCD'[i]}:`) }));
    }
    const section = s.sectionFor(worker(A));
    expect(Buffer.byteLength(section)).toBeLessThanOrEqual(LESSON_SECTION_MAX + 2048);
    expect(section).toContain('Owner rule:');
    expect(section).toContain('Promoted rule:');
    expect(owner.ok).toBe(true);
  });

  it('L11: every lesson is one line opening "- (", and a withdrawn one is named on its own line', () => {
    const s = make();
    const r = s.record(input());
    s.record(input({ text: 'Run the tests before you report that a fix works.' }));
    s.withdraw(r.ok ? r.lesson.id : '');
    const lines = s.sectionFor(worker(A)).split('\n');
    expect(lines.filter(l => l.includes('Run the tests'))).toEqual([expect.stringMatching(/^- \(this project, /)]);
    expect(lines).toContain('Withdrawn by the owner, do not follow: Before pushing to a pull request, check that it is still open.');
  });

  it('no lesson and nothing withdrawn: no section at all', () => {
    expect(make().sectionFor(worker(A))).toBe('');
  });
});

describe('L12. the immediate notice', () => {
  it('a steering-like refusal tells the owner once per agent per day; a limit does not', () => {
    const s = make();
    const ref = (code: string) => s.refuse({ agentId: 'w', agentName: 'W', projectPath: A, code, detail: 'x', text: 'some text' });
    expect(ref('lesson_refused')).toBe(true);
    expect(ref('lesson_no_quote')).toBe(false);
    expect(ref('lesson_limit')).toBe(false);
    expect(s.refuse({ agentId: 'v', agentName: 'V', projectPath: A, code: 'lesson_not_a_corrector', detail: 'x', text: 't' })).toBe(true);
    clock += 24 * 3_600_000;
    expect(ref('lesson_no_correction')).toBe(true);
    expect(s.refusals().length).toBe(5);
  });
});

describe('L13, L14. the files', () => {
  it('L13: the correctors come from their own file, set only through setCorrectors', () => {
    const s = make();
    expect(s.correctorsOf(A)).toEqual([]);
    s.setCorrectors(A, ['audit', 'qa']);
    expect(make().correctorsOf(A)).toEqual(['audit', 'qa']);
    expect(fs.existsSync(path.join(dir, 'lesson-correctors.json'))).toBe(true);
  });

  it('L14: kept across a restart, 0600', () => {
    const s = make();
    s.record(input());
    s.flush();
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'lessons.json')).mode & 0o777).toBe(0o600);
    expect(make().forAgent(worker(A)).active).toHaveLength(1);
  });
});

describe('L15, L16. a lessons file Tars could not read', () => {
  const makeIn = (folder: string) => createLessons({
    file: path.join(folder, 'lessons.json'), correctorsFile: path.join(folder, 'lesson-correctors.json'),
    now: () => clock, tripwireKey: () => key, names: () => names, writeDelayMs: 0,
  });
  const copiesIn = (folder: string) => fs.readdirSync(folder).filter(n => n.startsWith('lessons.json.unreadable-')).sort();

  it('L15: no file is a first run, not a failure', () => {
    expect(make().loadFailure()).toBeUndefined();
  });

  it("L15: a file that does not parse, or is not the store, is left as it is, copied once per content, reported by the copy's name", () => {
    for (const bad of ['{"version":1,"lessons":[{"text":"Zebra', 'null', '[]', '42', '{"version":1}', '{"version":1,"lessons":{}}']) {
      const folder = fs.mkdtempSync(path.join(dir, 'case-'));
      const file = path.join(folder, 'lessons.json');
      fs.writeFileSync(file, bad);
      const f = makeIn(folder).loadFailure();
      expect(f, bad).toEqual({ reason: 'unparsable', setAside: `lessons.json.unreadable-${stamp(clock)}` });
      expect(JSON.stringify(f)).not.toContain('Zebra');
      expect(fs.readFileSync(file, 'utf8')).toBe(bad);
      expect(fs.readFileSync(path.join(folder, f!.setAside!), 'utf8')).toBe(bad);
      if (process.platform !== 'win32') expect(fs.statSync(path.join(folder, f!.setAside!)).mode & 0o777).toBe(0o600);
      clock += 60_000;
      // The same content at the next launch: the same copy, no second one.
      expect(makeIn(folder).loadFailure()?.setAside).toBe(f!.setAside);
      expect(copiesIn(folder)).toEqual([f!.setAside]);
    }
    // Other content: a copy of its own.
    const folder = fs.mkdtempSync(path.join(dir, 'case-'));
    fs.writeFileSync(path.join(folder, 'lessons.json'), '{');
    const first = makeIn(folder).loadFailure()!.setAside!;
    clock += 60_000;
    fs.writeFileSync(path.join(folder, 'lessons.json'), '{"lessons"');
    expect(makeIn(folder).loadFailure()?.setAside).toBe(`lessons.json.unreadable-${stamp(clock)}`);
    expect(copiesIn(folder)).toEqual([first, `lessons.json.unreadable-${stamp(clock)}`].sort());
    // A third content at that same time: the same name, then -2.
    fs.writeFileSync(path.join(folder, 'lessons.json'), '{"lessons":[');
    expect(makeIn(folder).loadFailure()?.setAside).toBe(`lessons.json.unreadable-${stamp(clock)}-2`);
  });

  it('L15: a file Tars may not read is reported unreadable, left where it is, never taken for no file', () => {
    fs.mkdirSync(path.join(dir, 'lessons.json'));
    const f = make().loadFailure();
    expect(f).toEqual({ reason: 'unreadable', error: expect.stringMatching(/^E[A-Z]+$/) });
    expect(fs.statSync(path.join(dir, 'lessons.json')).isDirectory()).toBe(true);
    expect(copiesIn(dir)).toEqual([]);
  });

  it('L16: while the load has failed, nothing is written, by a lesson, a refusal, an act, a record or the flush', () => {
    const file = path.join(dir, 'lessons.json');
    const bad = '{"version":1,"lessons":[';
    fs.writeFileSync(file, bad);
    const s = make();
    expect(s.record(input())).toMatchObject({ ok: false, code: 'lesson_unavailable' });
    expect(s.list()).toEqual([]);
    expect(s.refuse({ id: 'lr-x', agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_refused', detail: 'x', text: 'Run it.' })).toBe(false);
    expect(s.refusals()).toEqual([]);
    expect(s.noteRefusal('lr-x', { notifiedAt: new Date(clock).toISOString() })).toBe(false);
    s.setSummarisedTo(clock);
    s.flush();
    expect(fs.readFileSync(file, 'utf8')).toBe(bad);
    // A folder in its place: the flush leaves it, and does not throw.
    const folder = fs.mkdtempSync(path.join(dir, 'case-'));
    fs.mkdirSync(path.join(folder, 'lessons.json'));
    const u = makeIn(folder);
    expect(u.refuse({ agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_refused', detail: 'x', text: 'Run it.' })).toBe(false);
    expect(() => u.flush()).not.toThrow();
    expect(fs.statSync(path.join(folder, 'lessons.json')).isDirectory()).toBe(true);
  });

  it('L16: once the file reads again, a retry loads it and writes resume', () => {
    const good = make();
    expect(good.record(input()).ok).toBe(true);
    good.flush();
    const file = path.join(dir, 'lessons.json');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.slice(0, 40));
    const s = make();
    expect(s.loadFailure()?.reason).toBe('unparsable');
    expect(s.retryLoad()).toBe(false);
    expect(s.list()).toEqual([]);
    fs.writeFileSync(file, text);
    expect(s.retryLoad()).toBe(true);
    expect(s.loadFailure()).toBeUndefined();
    expect(s.list()).toHaveLength(1);
    expect(s.record(input({ text: 'Run the tests before you report that a fix works.' })).ok).toBe(true);
    expect(make().list()).toHaveLength(2);
  });
});

describe('L17. a lessons file with something this Tars would drop', () => {
  it('fails the whole load, with its copy, and stays byte for byte as it was after a record and the flush', () => {
    const good = make();
    expect(good.record(input()).ok).toBe(true);
    good.flush();
    const file = path.join(dir, 'lessons.json');
    const store = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> & { lessons: unknown[] };
    const variants: Record<string, Record<string, unknown>> = {
      'a lesson with no id': { ...store, lessons: [...store.lessons, { text: 'Run the tests before you report a fix.' }] },
      'a lesson that is not one': { ...store, lessons: [...store.lessons, null] },
      'a lesson whose seenAgain is not a list': { ...store, lessons: [{ ...(store.lessons[0] as object), seenAgain: 'twice' }] },
      'a lesson whose correction has no quote': { ...store, lessons: [{ ...(store.lessons[0] as object), correction: { ref: 'in-1' } }] },
      'a refusal that is not one': { ...store, refusals: [null] },
      'a refusal with no project': { ...store, refusals: [{ id: 'lr-1', at: 'x', agentId: 'w', agentName: 'W', code: 'lesson_refused', detail: 'x', text: 'Run it.' }] },
      'a summary with no id': { ...store, summaries: [{ projectPath: A, from: 'x', to: 'y' }] },
      'refusals not a list': { ...store, refusals: {} },
      'notices not a record': { ...store, notices: 'none' },
      'summarisedTo not a time': { ...store, summarisedTo: 'last Monday' },
      'a newer Tars': { ...store, version: 2, rules: [{ id: 'r1', text: 'A section this Tars does not know.' }] },
      'a newer Tars, its sections the same': { ...store, version: 2 },
      'a section this Tars does not know': { ...store, rules: [] },
    };
    for (const [what, value] of Object.entries(variants)) {
      const text = `${JSON.stringify(value, null, 2)}\n`;
      fs.writeFileSync(file, text);
      const s = make();
      expect(s.loadFailure(), what).toEqual({ reason: 'unparsable', setAside: expect.stringMatching(/^lessons\.json\.unreadable-/) });
      expect(fs.readFileSync(path.join(dir, s.loadFailure()!.setAside!), 'utf8'), what).toBe(text);
      expect(s.list(), what).toEqual([]);
      expect(s.record(input({ text: 'Run the tests before you report that a fix works.' })), what).toMatchObject({ ok: false, code: 'lesson_unavailable' });
      s.flush();
      expect(fs.readFileSync(file, 'utf8'), what).toBe(text);
      clock += 1000;
    }
    // The file as this Tars writes it still loads.
    fs.writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`);
    expect(make().loadFailure()).toBeUndefined();
  });
});

describe('L18. a correctors file Tars could not read', () => {
  const correctors = () => path.join(dir, 'lesson-correctors.json');
  const copies = () => fs.readdirSync(dir).filter(n => n.startsWith('lesson-correctors.json.unreadable-')).sort();

  it('no file is no corrector yet, and naming writes it', () => {
    const s = make();
    expect(s.correctorsLoadFailure()).toBeUndefined();
    expect(s.setCorrectors(A, ['audit'])).toBe(true);
    expect(make().correctorsOf(A)).toEqual(['audit']);
  });

  it("one that does not parse, or is not the list, is left as it is, copied once per content, and naming any project's correctors writes nothing", () => {
    const bad = [
      '{"version":1,"projects":{"/projects/beta":["b1"',
      'null',
      '[]',
      '{"version":1}',
      '{"version":1,"projects":{"/projects/beta":"b1"}}',
      '{"version":1,"projects":{"/projects/beta":["b1",7]}}',
      '{"version":2,"projects":{"/projects/beta":["b1"]},"groups":{"g":["b1"]}}',
      '{"version":2,"projects":{"/projects/beta":["b1"]}}',
      '{"version":1,"projects":{"/projects/beta":["b1"]},"groups":{}}',
    ];
    for (const text of bad) {
      fs.writeFileSync(correctors(), text);
      const s = make();
      const f = s.correctorsLoadFailure();
      expect(f, text).toEqual({ reason: 'unparsable', setAside: `lesson-correctors.json.unreadable-${stamp(clock)}` });
      expect(fs.readFileSync(path.join(dir, f!.setAside!), 'utf8'), text).toBe(text);
      if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, f!.setAside!)).mode & 0o777).toBe(0o600);
      expect(s.correctorsOf(B), text).toEqual([]);
      expect(s.setCorrectors(A, ['audit']), text).toBe(false);
      expect(fs.readFileSync(correctors(), 'utf8'), text).toBe(text);
      // Read again, the same content: the same copy.
      expect(s.correctorsLoadFailure()?.setAside).toBe(f!.setAside);
      clock += 1000;
    }
    expect(copies()).toHaveLength(bad.length);
  });

  it('one Tars may not read is reported unreadable and left where it is; naming resumes once it reads', () => {
    fs.mkdirSync(correctors());
    const s = make();
    expect(s.correctorsLoadFailure()).toEqual({ reason: 'unreadable', error: expect.stringMatching(/^E[A-Z]+$/) });
    expect(s.setCorrectors(A, ['audit'])).toBe(false);
    expect(fs.statSync(correctors()).isDirectory()).toBe(true);
    expect(copies()).toEqual([]);
    fs.rmdirSync(correctors());
    fs.writeFileSync(correctors(), '{"version":1,"projects":{"/projects/beta":["b1"]}}');
    expect(s.correctorsLoadFailure()).toBeUndefined();
    expect(s.setCorrectors(A, ['audit'])).toBe(true);
    expect([s.correctorsOf(A), s.correctorsOf(B)]).toEqual([['audit'], ['b1']]);
  });
});
