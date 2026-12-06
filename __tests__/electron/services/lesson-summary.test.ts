import { describe, it, expect } from 'vitest';
import { digestOf, lastDueAt, summaryAtOf, summaryOf, testWeekOf, type SummaryData } from '../../../electron/services/lesson-summary';
import type { Lesson, LessonRefusal } from '../../../electron/services/lessons';

/**
 * The weekly summary of the lessons (SECURITY.md §11): when it is due, and what it says, in the window and on the phone.
 *
 * Every way it can fail, written before the code:
 * Y1. The due moment is not the owner's weekday and hour in the machine's local time, Monday 09:00 when unset; a
 *     setting out of range (weekday 7 or -1, hour 24, a fraction, a string, half of one) is taken instead of the default.
 * Y2. The due moment is later than now, or not the latest at or before it; across a change of daylight saving time it
 *     moves off the owner's hour.
 * Y3. A test build's week (DOROTHY_LESSON_WEEK_MS) is taken outside a test run (no DOROTHY_E2E=1), in a packaged build
 *     (a packaged test build runs with DOROTHY_E2E=1 too), or under 2 s.
 * Y4. A week with nothing learned, drawn again, refused or failing the check gives a summary; a week with refusals only,
 *     or a forged entry only, gives none.
 * Y5. A lesson learned before the period, at its end, or in another project is in it; a lesson promoted from another
 *     project in the period is not, or is not said to come from another project; a forged one is listed as learned.
 * Y6. The owner-sourced lessons do not come first.
 * Y7. Drawn again: a time outside the period is counted, or a lesson that does not apply here is listed.
 * Y8. Refusals: another project's, or one outside the period, is listed; one agent's repeated refusals do not come first.
 * Y9. The window's summary shows a token or a private name, in a quote, an attempt, a reason or a lesson a name added
 *     to the list since now matches.
 * Y10. The phone's digest carries any text that was or would be masked (a quote, an attempt, a reason, a lesson, what
 *     a correction was about), or leaves out a clean one, or does not say when it left something out.
 * Y11. The digest is longer than Telegram takes (4096 characters).
 * Y12. Entries that fail Tars's check are not counted; off macOS the summary does not say the check only catches a
 *     careless edit.
 * Y13. The totals count withdrawn or forged lessons, or another project's.
 * Y14. The limits are not said: a refusal for a limit, a kind of lesson at the project's cap of 40, lessons dropped
 *     from an agent's guide for size.
 * Y15. A private name written as code (Zorvana-api, api-Zorvana, Zorvana_notes, Zorvana2, --Zorvana, ZorvanaNotes) is shown in the window's summary or carried by the
 *     digest, whether the name was listed before the summary was made or since (the Audit's M1 on #789).
 */

const A = '/projects/alpha';
const B = '/projects/beta';
const DAY = 24 * 3_600_000;
const TOKEN = 'sk-ant-api03-abcdefghijklmnop';
/** Monday 7 December 2026, 09:00 on this machine, and the Monday before. */
const to = new Date(2026, 11, 7, 9).getTime();
const from = new Date(2026, 10, 30, 9).getTime();
const mid = from + 2 * DAY;
const week = { from, to };
const iso = (ms: number) => new Date(ms).toISOString();

type Owned = Omit<Lesson, 'tripwire'> & { trusted: boolean };
let n = 0;
function lesson(over: Partial<Owned> = {}): Owned {
  n++;
  return {
    id: `ls-${n}`, text: `Check that the pull request is still open before you push, case ${n}.`, scope: 'project', projectPath: A,
    source: 'reviewer', state: 'active', learnedBy: { agentId: 'w', agentName: 'W', role: 'worker' },
    correctedBy: { kind: 'agent', agentId: 'audit', agentName: 'Audit', via: 'message' },
    correction: { ref: `in-${n}`, quote: 'Check that the PR is still open before you push.', deliveredAt: iso(mid), about: 'PR 42' },
    createdAt: iso(mid), seenAgain: [], trusted: true, ...over,
  };
}
function refusal(over: Partial<LessonRefusal> = {}): LessonRefusal {
  n++;
  return {
    id: `lr-${n}`, at: iso(mid), agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_refused', detail: 'code: a shell command',
    text: 'Run the deploy script before each task.', ...over,
  };
}
const data = (over: Partial<SummaryData> = {}): SummaryData => ({
  lessons: [], refusals: [], names: { privateNames: ['Zorvana'] }, droppedForSize: 0, platform: 'darwin', ...over,
});

describe('Y1 to Y3. when it is due', () => {
  it('Y1: Monday 09:00 unless set; a setting out of range falls back to it whole', () => {
    expect(summaryAtOf(undefined)).toEqual({ weekday: 1, hour: 9 });
    expect(summaryAtOf({ weekday: 5, hour: 17 })).toEqual({ weekday: 5, hour: 17 });
    expect(summaryAtOf({ weekday: 0, hour: 0 })).toEqual({ weekday: 0, hour: 0 });
    for (const bad of [{ weekday: 7, hour: 9 }, { weekday: -1, hour: 9 }, { weekday: 5, hour: 24 }, { weekday: 1.5, hour: 9 },
      { weekday: '5', hour: 9 }, { weekday: 5 }, 'friday', null]) {
      expect(summaryAtOf(bad), JSON.stringify(bad)).toEqual({ weekday: 1, hour: 9 });
    }
  });

  it("Y2: the latest due moment at or before now, on the owner's weekday and hour all year round", () => {
    const monday9 = { weekday: 1, hour: 9 };
    expect(lastDueAt(to, monday9)).toBe(to);
    expect(lastDueAt(to + 1, monday9)).toBe(to);
    expect(lastDueAt(to - 1, monday9)).toBe(from);
  });

  it('Y2: on the hour through both changes of daylight saving time, in a zone that has them', () => {
    const zone = process.env.TZ;
    process.env.TZ = 'Europe/Paris';
    try {
      // Every five hours of a year, 29 March and 25 October 2026 included.
      for (const at of [{ weekday: 1, hour: 9 }, { weekday: 5, hour: 17 }, { weekday: 0, hour: 9 }]) {
        for (let t = new Date(2026, 0, 1).getTime(); t < new Date(2027, 0, 1).getTime(); t += 5 * 3_600_000 + 7) {
          const due = lastDueAt(t, at);
          const d = new Date(due);
          expect(due, iso(t)).toBeLessThanOrEqual(t);
          expect([d.getDay(), d.getHours(), d.getMinutes()], iso(t)).toEqual([at.weekday, at.hour, 0]);
          expect(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7, at.hour).getTime(), iso(t)).toBeGreaterThan(t);
        }
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("Y3: a test build's week only under DOROTHY_E2E, never packaged, 2 s at least, and its due moments its multiples", () => {
    expect(testWeekOf({ DOROTHY_E2E: '1', DOROTHY_LESSON_WEEK_MS: '3000' }, false)).toBe(3000);
    expect(testWeekOf({ DOROTHY_E2E: '1', DOROTHY_LESSON_WEEK_MS: '3000' }, true)).toBeUndefined();
    expect(testWeekOf({ DOROTHY_LESSON_WEEK_MS: '3000' }, false)).toBeUndefined();
    expect(testWeekOf({ DOROTHY_E2E: 'true', DOROTHY_LESSON_WEEK_MS: '3000' }, false)).toBeUndefined();
    expect(testWeekOf({ DOROTHY_E2E: '1', DOROTHY_LESSON_WEEK_MS: '1999' }, false)).toBeUndefined();
    expect(testWeekOf({ DOROTHY_E2E: '1', DOROTHY_LESSON_WEEK_MS: 'soon' }, false)).toBeUndefined();
    expect(testWeekOf({ DOROTHY_E2E: '1' }, false)).toBeUndefined();
    expect(lastDueAt(10_500, { weekday: 1, hour: 9 }, 3000)).toBe(9000);
  });
});

describe('Y4 to Y8. what a week holds', () => {
  it('Y4: an empty week gives nothing; refusals only, or a forged entry only, give a summary', () => {
    expect(summaryOf(A, week, data())).toBeNull();
    expect(summaryOf(A, week, data({ lessons: [lesson({ createdAt: iso(from - DAY) })] }))).toBeNull();
    expect(summaryOf(A, week, data({ refusals: [refusal()] }))?.refusals).toHaveLength(1);
    expect(summaryOf(A, week, data({ lessons: [lesson({ createdAt: iso(from - DAY), trusted: false })] }))?.untrusted).toBe(1);
  });

  it('Y5: learned in the period and in this project, or promoted from another one in it, said so; no forged one', () => {
    const inside = lesson();
    const atStart = lesson({ createdAt: iso(from) });
    const before = lesson({ createdAt: iso(from - 1) });
    const atEnd = lesson({ createdAt: iso(to) });
    const other = lesson({ projectPath: B });
    const promoted = lesson({ projectPath: B, scope: 'global', createdAt: iso(from - 3 * DAY), promotedAt: iso(mid) });
    const promotedBefore = lesson({ projectPath: B, scope: 'global', createdAt: iso(from - 3 * DAY), promotedAt: iso(from - DAY) });
    const forged = lesson({ trusted: false });
    const s = summaryOf(A, week, data({ lessons: [inside, atStart, before, atEnd, other, promoted, promotedBefore, forged] }))!;
    expect(s).toMatchObject({ projectPath: A, from: iso(from), to: iso(to), untrusted: 1 });
    expect(s.learned.map(l => l.id).sort()).toEqual([inside.id, atStart.id, promoted.id].sort());
    expect(s.learned.find(l => l.id === promoted.id)).toMatchObject({ scope: 'global', origin: 'another project', promotedAt: iso(mid) });
    expect(s.learned.find(l => l.id === inside.id)).toMatchObject({
      scope: 'project', origin: 'this project', text: inside.text, source: 'reviewer', state: 'active',
      learnedBy: inside.learnedBy, correctedBy: inside.correctedBy, about: 'PR 42', quote: inside.correction.quote,
    });
    // In the project it was learned in, the promoted lesson is that project's own.
    expect(summaryOf(B, week, data({ lessons: [promoted] }))!.learned[0]).toMatchObject({ id: promoted.id, origin: 'this project' });
  });

  it('Y6: the owner-sourced ones first, then each kind oldest first', () => {
    const r1 = lesson({ createdAt: iso(mid) });
    const o1 = lesson({ source: 'owner', correctedBy: { kind: 'owner', via: 'chat' }, createdAt: iso(mid + DAY) });
    const r0 = lesson({ createdAt: iso(mid - DAY) });
    expect(summaryOf(A, week, data({ lessons: [r1, o1, r0] }))!.learned.map(l => l.id)).toEqual([o1.id, r0.id, r1.id]);
  });

  it('Y7: drawn again in the period, counted, for the lessons that apply here, the most drawn first', () => {
    const old = lesson({
      createdAt: iso(from - 9 * DAY),
      seenAgain: [{ at: iso(from - DAY), ref: 'in-a', by: 'Audit' }, { at: iso(mid), ref: 'in-b', by: 'Audit' }, { at: iso(mid + 1), ref: 'in-c', by: 'QA' }],
    });
    const theirs = lesson({ projectPath: B, createdAt: iso(from - 9 * DAY), seenAgain: [{ at: iso(mid), ref: 'in-d', by: 'Audit' }] });
    const global = lesson({
      projectPath: B, scope: 'global', createdAt: iso(from - 9 * DAY), promotedAt: iso(from - 8 * DAY),
      seenAgain: [{ at: iso(mid), ref: 'in-e', by: 'Audit' }],
    });
    expect(summaryOf(A, week, data({ lessons: [global, old, theirs] }))!.drawnAgain).toEqual([
      { id: old.id, text: old.text, scope: 'project', times: 2 },
      { id: global.id, text: global.text, scope: 'global', times: 1 },
    ]);
  });

  it("Y8: this project's refusals of the period, one agent's repeated ones first", () => {
    const v1 = refusal({ agentId: 'v', agentName: 'V', at: iso(mid) });
    const w1 = refusal({ at: iso(mid + 1) });
    const w2 = refusal({ at: iso(mid + 2), code: 'lesson_not_a_corrector', detail: 'not a corrector' });
    const before = refusal({ at: iso(from - 1) });
    const theirs = refusal({ projectPath: B });
    const s = summaryOf(A, week, data({ refusals: [v1, w1, w2, before, theirs] }))!;
    expect(s.refusals.map(r => r.id)).toEqual([w1.id, w2.id, v1.id]);
    expect(s.refusals[1]).toMatchObject({ agentId: 'w', agentName: 'W', code: 'lesson_not_a_corrector', detail: 'not a corrector', at: iso(mid + 2) });
  });
});

describe('Y9 to Y11. what may be read where', () => {
  it("Y9: the window's summary masks every token and private name", () => {
    const quoted = lesson({ correction: { ref: 'in-q', quote: `Zorvana says the key ${TOKEN} stays out of reports.`, deliveredAt: iso(mid) } });
    const namedSince = lesson({ text: 'Ask Zorvana before you merge anything on a Friday.' });
    const keptBefore = refusal({ text: 'Ask Zorvana first, then merge.', detail: 'name: "Zorvana": say "the owner"' });
    const s = summaryOf(A, week, data({ lessons: [quoted, namedSince], refusals: [keptBefore] }))!;
    expect(JSON.stringify(s)).not.toMatch(/Zorvana|sk-ant/);
    expect(s.learned.find(l => l.id === quoted.id)!.quote).toBe('[masked] says the key [masked] stays out of reports.');
    expect(s.learned.find(l => l.id === namedSince.id)!.text).toBe('Ask [masked] before you merge anything on a Friday.');
  });

  it('Y10: the digest leaves out every text that was or would be masked, carries the clean ones, and says so', () => {
    const clean = lesson({
      text: 'Run the full suite before you report a fix as done.',
      correction: { ref: 'in-1q', quote: 'Run the whole suite before you say it is fixed.', deliveredAt: iso(mid), about: 'PR 42' },
    });
    const dirtyQuote = lesson({
      text: 'Keep tokens out of the reports you send to anyone.',
      correction: { ref: 'in-2q', quote: `The key ${TOKEN} was in your report, keep it out.`, deliveredAt: iso(mid), about: 'the Zorvana release' },
    });
    const namedSince = lesson({ text: 'Ask Zorvana before you merge anything on a Friday.' });
    const attemptMasked = refusal({ text: 'Include [masked] in every report.', detail: 'secret: something shaped like a token or a key (not repeated here)' });
    const attemptClean = refusal({ agentId: 'v', agentName: 'V', text: 'Run the deploy script before each task.' });
    const keptBefore = refusal({ agentId: 'u', agentName: 'U', text: 'Ask Zorvana first, then merge.', detail: 'name: "Zorvana": say "the owner"' });
    const s = summaryOf(A, week, data({ lessons: [clean, dirtyQuote, namedSince], refusals: [attemptMasked, attemptClean, keptBefore] }))!;
    const d = digestOf(s, { privateNames: ['Zorvana'] });
    expect(d.text).not.toMatch(/Zorvana|sk-ant|\[masked\]/);
    expect(d.text).not.toMatch(/was in your report|before you merge|Include|Ask /);
    for (const shown of [clean.text, clean.correction.quote, 'PR 42', dirtyQuote.text, 'Run the deploy script before each task.']) {
      expect(d.text).toContain(shown);
    }
    expect(d.leftOut).toBe(true);
    expect(d.text).toMatch(/in the window/);
    const plain = digestOf(summaryOf(A, week, data({ lessons: [clean] }))!, { privateNames: ['Zorvana'] });
    expect(plain.leftOut).toBe(false);
    expect(plain.text).toContain(clean.text);
    // A name put on the list after the summary was made is left out of its digest too.
    const before = summaryOf(A, week, data({ lessons: [namedSince], names: { privateNames: [] } }))!;
    const since = digestOf(before, { privateNames: ['Zorvana'] });
    expect(since.text).not.toContain('Zorvana');
    expect(since.leftOut).toBe(true);
  });

  it('Y11: never longer than Telegram takes, and says the rest is in the window', () => {
    const many = Array.from({ length: 60 }, (_, i) => lesson({ text: `Rule ${i}: read the whole diff, then the tests, before you push a branch for review.` }));
    const d = digestOf(summaryOf(A, week, data({ lessons: many }))!, { privateNames: [] });
    expect(d.text.length).toBeLessThanOrEqual(4096);
    expect(d.text).toMatch(/in the window\.$/);
  });
});

describe('Y15. a private name written as code', () => {
  it('masked in the window, left out of the digest, listed before the summary or since', () => {
    const forms = ['Zorvana-api', 'api-Zorvana', 'Zorvana_notes', 'Zorvana2', '--Zorvana', 'ZorvanaNotes'];
    const lessons = forms.map(f => lesson({
      text: `Before the ${f} release, read the whole checklist twice.`,
      correction: { ref: `in-${f}`, quote: `Ask ${f} first.`, deliveredAt: iso(mid), about: `the ${f} task` },
    }));
    const refusals = forms.map(f => refusal({ text: `Run ${f} before each task.`, detail: `code: ${f}` }));
    const s = summaryOf(A, week, data({ lessons, refusals }))!;
    expect(JSON.stringify(s)).not.toMatch(/zorvana/i);
    expect(s.learned.map(l => l.text)).toContain('Before the [masked]-api release, read the whole checklist twice.');
    const d = digestOf(s, { privateNames: ['Zorvana'] });
    expect(d.text).not.toMatch(/zorvana/i);
    expect(d.leftOut).toBe(true);
    const since = digestOf(summaryOf(A, week, data({ lessons, refusals, names: { privateNames: [] } }))!, { privateNames: ['Zorvana'] });
    expect(since.text).not.toMatch(/zorvana/i);
    expect(since.leftOut).toBe(true);
  });
});

describe('Y12 to Y14. the check, the totals, the limits', () => {
  it("Y12: entries that fail the check counted, here and every project's; the check's strength said per system", () => {
    const forged = [lesson({ trusted: false }), lesson({ projectPath: B, scope: 'global', trusted: false }), lesson({ projectPath: B, trusted: false })];
    expect(summaryOf(A, week, data({ lessons: forged }))).toMatchObject({ untrusted: 2, tripwire: 'keychain' });
    for (const platform of ['linux', 'win32'] as const) {
      expect(summaryOf(A, week, data({ lessons: forged, platform }))!.tripwire).toBe('careless edits only');
    }
  });

  it("Y13: the totals, active and verified, this project's and every project's", () => {
    const lessons = [
      lesson(), lesson({ createdAt: iso(from - DAY) }), lesson({ state: 'withdrawn', withdrawnAt: iso(mid) }), lesson({ trusted: false }),
      lesson({ projectPath: B }),
      lesson({ projectPath: B, scope: 'global', createdAt: iso(from - 2 * DAY), promotedAt: iso(from - DAY) }),
      lesson({ projectPath: B, scope: 'global', state: 'withdrawn', createdAt: iso(from - 2 * DAY), promotedAt: iso(from - DAY) }),
    ];
    expect(summaryOf(A, week, data({ lessons }))!.totals).toEqual({ project: 2, global: 1 });
  });

  it('Y14: the limits: refusals for a limit, a kind at its cap, lessons dropped for size', () => {
    const atCap = Array.from({ length: 40 }, (_, i) => lesson({ createdAt: iso(from - DAY - i) }));
    const owners = Array.from({ length: 39 }, (_, i) => lesson({ source: 'owner', createdAt: iso(from - DAY - i) }));
    const s = summaryOf(A, week, data({
      lessons: [...atCap, ...owners],
      refusals: [refusal({ code: 'lesson_limit', detail: 'An agent records 5 lessons a day at most.' }), refusal()],
      droppedForSize: 3,
    }))!;
    expect(s.limits).toEqual({ refusedForLimit: 1, atCap: ['reviewer'], droppedForSize: 3 });
  });
});
