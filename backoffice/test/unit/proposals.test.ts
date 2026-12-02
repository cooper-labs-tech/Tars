// proposals.ts: a load window proposal and an install's answer to it, checked before the database (API.md § 9).
//
// Ways it can fail, written before the code:
// 1. A proposal with a field missing, or a field not in § 9.2 (a project, a command, a token), is taken.
// 2. A number that is not a whole number (1.5, "6", true, null, NaN, 1e400) is taken for ratePerHour,
//    maxConcurrent, lengthMinutes, notBefore or notAfter.
// 3. A bound is not held: ratePerHour outside 1..3600, maxConcurrent outside 1..16, lengthMinutes outside
//    1..1440, notBefore under 0, or a valid value at each edge is refused.
// 4. notAfter at or before notBefore, or more than 24 hours (86,400,000 ms) after it, is taken; or exactly
//    24 hours after it is refused.
// 5. install not a uuid, model empty or over 200, endpointId outside ^[A-Za-z0-9._:-]{1,128}$, or poolSha256
//    not 64 lowercase hex is taken.
// 6. A body that is not an object (an array, null, a string) is taken, or throws instead of being refused.
// 7. An install's answer takes a state other than taken, refused or stopped (proposed and withdrawn are not
//    the install's), a reason with taken, no reason with refused or stopped, a reason outside its state's
//    closed list (a stop code to refuse, a refusal code to stop), or another key.
// 8. The transitions: taken or refused from anything but proposed, stopped from anything but taken, or
//    withdrawn from anything but proposed or taken, is allowed; or one of those four is refused.
// 9. The same answer sent again (same state, same reason) is not told apart from a change, so a retry is
//    refused as a conflict, or a different reason on the same final state passes as a repeat.
// 10. (#700's Audit, I-1) `model`, the proposal's one free text, which an install may show its user, takes a C0
//     control (a newline, a tab, NUL), DEL, a C1 control (U+0080 to U+009F) or a bidi control (U+061C, U+200E,
//     U+200F, U+202A to U+202E, U+2066 to U+2069); or a model name with spaces, accents or other scripts is refused.
// 11. (01/12, the window's start) A taken answer is taken without `startedAt`, or with one that is not a whole
//     number of ms; `startedAt` is taken with refused or stopped; or a valid one is not kept as sent.
// 12. The same taken sent again with another `startedAt` passes as a repeat, or with the same one as a conflict;
//     or a withdrawal or a stop sent again on a proposal that holds a `startedAt` is no longer a repeat.
// 13. A `startedAt` more than 5 minutes before `notBefore` or after `notAfter` is taken, or one inside, the edges
//     included, is refused.
// 14. (01/12, a load window's report) A report without one of its keys (offered, started, blocked, ended,
//     killedAtCap, and blocked's max_concurrent, busy_cap, heavy_slot, no_harness), with another key, or with a
//     count that is not a whole number of 0 or more, is taken; or a valid one, zeros included, is refused.
// 15. A report is taken on an answer other than a stop, or a malformed one on a stop; or a stop with a valid report
//     does not carry it, or one without a report is refused.
// 16. Two reports alike in every count but their keys' order are told apart, or two that differ by a count are not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkProposal, checkAnswer, checkReport, sameReport, nextState, startFits, REFUSE_REASONS, STOP_REASONS } from '../../src/proposals.ts';

const GOOD = {
  install: '0b6f4c2e-8f3a-4d7b-9c1e-2a5d6e7f8a9b', model: 'open-model-a', endpointId: 'ep-0a1b2c',
  ratePerHour: 6, maxConcurrent: 3, lengthMinutes: 60, poolSha256: 'c'.repeat(64),
  notBefore: 1_764_600_000_000, notAfter: 1_764_600_000_000 + 3_600_000,
};
const refused = (v: unknown) => {
  const r = checkProposal(v);
  return 'errors' in r ? r.errors : null;
};

test('1. a missing or unknown field is refused', () => {
  assert.deepEqual(checkProposal(GOOD), GOOD);
  for (const k of Object.keys(GOOD)) {
    const { [k]: _gone, ...rest } = GOOD as Record<string, unknown>;
    assert.ok(refused(rest), `without ${k}`);
  }
  for (const extra of [{ project: 'x' }, { command: 'ls' }, { token: 'tbi_x' }, { proposalId: 'w-1' }, { state: 'taken' }]) {
    assert.ok(refused({ ...GOOD, ...extra }), JSON.stringify(extra));
  }
});

test('2. every number is a whole number', () => {
  for (const k of ['ratePerHour', 'maxConcurrent', 'lengthMinutes', 'notBefore', 'notAfter']) {
    for (const bad of [1.5, '6', true, null, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.ok(refused({ ...GOOD, [k]: bad }), `${k} = ${String(bad)}`);
    }
  }
  // 1e400 in a JSON body parses to Infinity.
  assert.ok(refused({ ...GOOD, notAfter: JSON.parse('1e400') }));
});

test('3. each bound holds, and each edge is taken', () => {
  const edges: [string, number, number][] = [['ratePerHour', 1, 3600], ['maxConcurrent', 1, 16], ['lengthMinutes', 1, 1440]];
  for (const [k, lo, hi] of edges) {
    assert.ok(!refused({ ...GOOD, [k]: lo }), `${k} = ${lo}`);
    assert.ok(!refused({ ...GOOD, [k]: hi }), `${k} = ${hi}`);
    assert.ok(refused({ ...GOOD, [k]: lo - 1 }), `${k} = ${lo - 1}`);
    assert.ok(refused({ ...GOOD, [k]: hi + 1 }), `${k} = ${hi + 1}`);
  }
  assert.ok(!refused({ ...GOOD, notBefore: 0, notAfter: 1 }));
  assert.ok(refused({ ...GOOD, notBefore: -1, notAfter: 1 }));
});

test('4. notAfter is after notBefore, by 24 hours at most', () => {
  const b = GOOD.notBefore;
  assert.ok(refused({ ...GOOD, notAfter: b }), 'equal');
  assert.ok(refused({ ...GOOD, notAfter: b - 1 }), 'before');
  assert.ok(!refused({ ...GOOD, notAfter: b + 1 }), 'one ms after');
  assert.ok(!refused({ ...GOOD, notAfter: b + 86_400_000 }), 'exactly 24 h');
  assert.ok(refused({ ...GOOD, notAfter: b + 86_400_001 }), 'over 24 h');
});

test('5. ids, the model and the hash have their shapes', () => {
  for (const [k, bad] of [
    ['install', 'not-a-uuid'], ['install', GOOD.install.toUpperCase()], ['model', ''], ['model', 'm'.repeat(201)], ['model', 7],
    ['endpointId', ''], ['endpointId', 'ep/0a'], ['endpointId', 'e'.repeat(129)], ['poolSha256', 'C'.repeat(64)], ['poolSha256', 'c'.repeat(63)],
  ] as [string, unknown][]) {
    assert.ok(refused({ ...GOOD, [k]: bad }), `${k} = ${String(bad)}`);
  }
  assert.ok(!refused({ ...GOOD, model: 'm'.repeat(200), endpointId: 'e'.repeat(128) }));
});

test('6. a body that is not an object is refused, never thrown on', () => {
  for (const bad of [null, [], 'x', 7, [GOOD]]) assert.ok(refused(bad), JSON.stringify(bad));
});

test('7. an answer is taken, refused with a refusal code, or stopped with a stop code, and nothing else', () => {
  assert.equal(REFUSE_REASONS.length, 16);
  assert.equal(STOP_REASONS.length, 6);
  // A taken answer says when the window started (11).
  assert.deepEqual(checkAnswer({ state: 'taken', startedAt: 1_764_600_030_000 }), { state: 'taken', reason: null, startedAt: 1_764_600_030_000 });
  for (const r of REFUSE_REASONS) assert.deepEqual(checkAnswer({ state: 'refused', reason: r }), { state: 'refused', reason: r, startedAt: null });
  for (const r of STOP_REASONS) assert.deepEqual(checkAnswer({ state: 'stopped', reason: r }), { state: 'stopped', reason: r, startedAt: null });
  for (const bad of [
    { state: 'proposed' }, { state: 'withdrawn' }, { state: 'done' }, {},
    { state: 'taken', reason: 'ended', startedAt: 1 }, { state: 'taken', reason: null, startedAt: 1 },
    { state: 'refused' }, { state: 'refused', reason: null }, { state: 'refused', reason: 'ended' }, { state: 'refused', reason: 'rate_over_limit' },
    { state: 'stopped' }, { state: 'stopped', reason: 'rate_over' }, { state: 'stopped', reason: 'owner_stop' },
    { state: 'refused', reason: 'too_late', note: 'x' }, null, [], 'taken',
  ]) {
    assert.ok('errors' in checkAnswer(bad), JSON.stringify(bad));
  }
});

test('8. only the allowed moves are allowed', () => {
  const states = ['proposed', 'taken', 'refused', 'stopped', 'withdrawn'] as const;
  const allowed = new Set(['proposed>taken', 'proposed>refused', 'taken>stopped', 'proposed>withdrawn', 'taken>withdrawn']);
  for (const from of states) {
    for (const to of ['taken', 'refused', 'stopped', 'withdrawn'] as const) {
      // From a state to itself is a repeat (9), not a move: only the reason-less pairs reach it here.
      if (from === to && (to === 'taken' || to === 'withdrawn')) continue;
      const got = nextState({ state: from, reason: from === 'refused' ? 'too_late' : from === 'stopped' ? 'error' : null },
        { state: to, reason: to === 'refused' ? 'rate_over' : to === 'stopped' ? 'ended' : null });
      assert.equal(got, allowed.has(`${from}>${to}`) ? 'move' : 'conflict', `${from} > ${to}`);
    }
  }
});

test('9. the same answer again is a repeat; another reason on a final state is a conflict', () => {
  assert.equal(nextState({ state: 'refused', reason: 'rate_over' }, { state: 'refused', reason: 'rate_over' }), 'repeat');
  assert.equal(nextState({ state: 'refused', reason: 'rate_over' }, { state: 'refused', reason: 'too_late' }), 'conflict');
  assert.equal(nextState({ state: 'taken', reason: null }, { state: 'taken', reason: null }), 'repeat');
  assert.equal(nextState({ state: 'stopped', reason: 'ended' }, { state: 'stopped', reason: 'ended' }), 'repeat');
  assert.equal(nextState({ state: 'stopped', reason: 'ended' }, { state: 'stopped', reason: 'error' }), 'conflict');
  assert.equal(nextState({ state: 'withdrawn', reason: null }, { state: 'withdrawn', reason: null }), 'repeat');
});

test('10. the model holds no control or bidi character, and any other text is taken', () => {
  const controls = [
    '\u0000', '\t', '\n', '\r', '\u001b', '\u001f', '\u007f', '\u0080', '\u0085', '\u009f',
    '\u{61C}', '\u{200E}', '\u{200F}', '\u{202A}', '\u{202B}', '\u{202C}', '\u{202D}', '\u{202E}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
  ];
  for (const c of controls) {
    const code = `U+${c.codePointAt(0)!.toString(16).padStart(4, '0')}`;
    assert.ok(refused({ ...GOOD, model: `open${c}model` }), `${code} inside`);
    assert.ok(refused({ ...GOOD, model: c }), `${code} alone`);
  }
  for (const ok of ['open model a', 'modèle-ouvert 7b', 'モデル', 'qwen3:32b@q4_K_M', 'a/b.c_d-e']) {
    assert.ok(!refused({ ...GOOD, model: ok }), ok);
  }
});

test('11. a taken answer carries when the window started, and only a taken one', () => {
  const S = GOOD.notBefore + 30_000;
  assert.deepEqual(checkAnswer({ state: 'taken', startedAt: S }), { state: 'taken', reason: null, startedAt: S });
  assert.deepEqual(checkAnswer({ state: 'taken', startedAt: 0 }), { state: 'taken', reason: null, startedAt: 0 }, 'the form only: the range is 13');
  for (const bad of [
    { state: 'taken' }, { state: 'taken', startedAt: null }, { state: 'taken', startedAt: 1.5 }, { state: 'taken', startedAt: String(S) },
    { state: 'taken', startedAt: -1 }, { state: 'taken', startedAt: true }, { state: 'taken', startedAt: Number.POSITIVE_INFINITY },
    { state: 'refused', reason: 'too_late', startedAt: S }, { state: 'stopped', reason: 'ended', startedAt: S },
  ]) {
    assert.ok('errors' in checkAnswer(bad), JSON.stringify(bad));
  }
});

test('12. a taken answer again: the same start is a repeat, another a conflict; a withdrawal or stop again stays a repeat', () => {
  const S = GOOD.notBefore + 30_000;
  const taken = { state: 'taken' as const, reason: null, startedAt: S };
  assert.equal(nextState(taken, { state: 'taken', reason: null, startedAt: S }), 'repeat');
  assert.equal(nextState(taken, { state: 'taken', reason: null, startedAt: S + 1 }), 'conflict');
  assert.equal(nextState({ state: 'proposed', reason: null, startedAt: null }, { state: 'taken', reason: null, startedAt: S }), 'move');
  assert.equal(nextState(taken, { state: 'stopped', reason: 'ended', startedAt: null }), 'move');
  // The start stays on the row after it is stopped or withdrawn: sending the same stop or withdrawal again is still a repeat.
  assert.equal(nextState({ state: 'stopped', reason: 'ended', startedAt: S }, { state: 'stopped', reason: 'ended', startedAt: null }), 'repeat');
  assert.equal(nextState({ state: 'withdrawn', reason: null, startedAt: S }, { state: 'withdrawn', reason: null, startedAt: null }), 'repeat');
});

test('13. the start falls within five minutes of the window\'s range', () => {
  const { notBefore: b, notAfter: a } = GOOD;
  const FIVE = 300_000;
  for (const s of [b - FIVE, b, b + 1, a, a + FIVE]) assert.equal(startFits(b, a, s), true, String(s - b));
  for (const s of [b - FIVE - 1, a + FIVE + 1, 0]) assert.equal(startFits(b, a, s), false, String(s - b));
});

const REPORT = { offered: 12, started: 9, blocked: { max_concurrent: 2, busy_cap: 0, heavy_slot: 1, no_harness: 0 }, ended: 9, killedAtCap: 1 };

test('14. a report: its counts, every key, no other, whole and 0 or more', () => {
  assert.deepEqual(checkReport(REPORT), REPORT);
  const zeros = { offered: 0, started: 0, blocked: { max_concurrent: 0, busy_cap: 0, heavy_slot: 0, no_harness: 0 }, ended: 0, killedAtCap: 0 };
  assert.deepEqual(checkReport(zeros), zeros);
  const { offered: _o, ...noOffered } = REPORT;
  const { no_harness: _n, ...threeBlocked } = REPORT.blocked;
  for (const bad of [
    noOffered, { ...REPORT, extra: 1 }, { ...REPORT, blocked: threeBlocked }, { ...REPORT, blocked: { ...REPORT.blocked, other: 1 } },
    { ...REPORT, started: -1 }, { ...REPORT, ended: 1.5 }, { ...REPORT, killedAtCap: '1' }, { ...REPORT, offered: null },
    { ...REPORT, blocked: { ...REPORT.blocked, busy_cap: -2 } }, { ...REPORT, blocked: [] }, null, [], 'report',
  ]) {
    assert.ok('errors' in checkReport(bad), JSON.stringify(bad));
  }
});

test('15. a report rides on a stop only', () => {
  assert.deepEqual(checkAnswer({ state: 'stopped', reason: 'ended', report: REPORT }), { state: 'stopped', reason: 'ended', startedAt: null, report: REPORT });
  assert.deepEqual(checkAnswer({ state: 'stopped', reason: 'ended' }), { state: 'stopped', reason: 'ended', startedAt: null });
  for (const bad of [
    { state: 'taken', startedAt: GOOD.notBefore, report: REPORT }, { state: 'refused', reason: 'too_late', report: REPORT },
    { state: 'stopped', reason: 'ended', report: { ...REPORT, started: -1 } }, { state: 'stopped', reason: 'ended', report: null },
  ]) {
    assert.ok('errors' in checkAnswer(bad), JSON.stringify(bad).slice(0, 80));
  }
});

test('16. two reports are the same by their counts, whatever their keys\' order', () => {
  const reordered = { killedAtCap: 1, ended: 9, blocked: { no_harness: 0, heavy_slot: 1, busy_cap: 0, max_concurrent: 2 }, started: 9, offered: 12 };
  assert.equal(sameReport(REPORT, reordered), true);
  assert.equal(sameReport(REPORT, { ...REPORT, ended: 8 }), false);
  assert.equal(sameReport(REPORT, { ...REPORT, blocked: { ...REPORT.blocked, heavy_slot: 2 } }), false);
});
