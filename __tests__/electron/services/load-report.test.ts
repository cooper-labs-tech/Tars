import { describe, it, expect } from 'vitest';
import { loadReportOf, type LoadArrival, type LoadRunRecord } from '../../../electron/services/load-run-record';

/**
 * A load window's report (#705's item 7; the back office's contract, API.md § 9.6, #724): counts only, one per arrival,
 * as the engine recorded them, sent with the window's stop (load-proposal-feed.ts).
 *
 * How it can fail, written before the code:
 *  R1. `offered` counts what the engine logged rather than the arrivals planned before the window's end (its stop, or
 *      its endsAt): an arrival planned before the end and never reached (a disk floor) is left out, or one planned
 *      after a stop is counted.
 *  R2. `blocked` is not counted by its reason, or a reason is missing from it (the back office wants all four keys,
 *      0 included), or a blocked arrival is counted as started.
 *  R3. `started` counts a blocked arrival, or misses one that ended in an error; `ended` counts an arrival still
 *      running (no end yet), or an arrival that was never started.
 *  R4. `killedAtCap` misses a setup cut at its 10 minutes, a session at its time cap or a test at its cap, or counts
 *      one arrival twice when two of them were cut.
 *  R5. Anything but the five keys and the four reasons is in it (the back office refuses the stop: 422), or a count
 *      is not a whole number of 0 or more.
 */

const T0 = 1_700_000_000_000;
const MIN = 60_000;
const planned = (n: number, at: number) => ({ n, taskId: `t-${n}`, plannedAt: T0 + at * MIN });
const run = (arrivals: LoadArrival[], over: Partial<LoadRunRecord> = {}): Pick<LoadRunRecord, 'planned' | 'arrivals' | 'endsAt' | 'stop'> => ({
  planned: [planned(1, 0), planned(2, 1), planned(3, 2), planned(4, 3), planned(5, 4), planned(6, 50), planned(7, 59)],
  arrivals,
  endsAt: T0 + 60 * MIN,
  ...over,
});
const a = (n: number, over: Partial<LoadArrival> = {}): LoadArrival => ({ n, taskId: `t-${n}`, plannedAt: T0 + n * MIN, actualAt: T0 + n * MIN, ...over });

describe('the report of a window (R1 to R5)', () => {
  it('counts every arrival once, by what became of it', () => {
    const report = loadReportOf(run([
      a(1, { agentId: 'l1', end: 'done' }),
      a(2, { blocked: 'max_concurrent' }),
      a(3, { agentId: 'l1', end: 'error' }),
      a(4, { blocked: 'heavy_slot' }),
      a(5, { agentId: 'l2' }),
    ], { stop: { reason: 'switch', at: T0 + 10 * MIN } }));
    // R1: planned before the stop at 10 minutes: 1 to 5; 6 and 7 came after it.
    expect(report).toEqual({ offered: 5, started: 3, blocked: { max_concurrent: 1, busy_cap: 0, heavy_slot: 1, no_harness: 0 }, ended: 2, killedAtCap: 0 });
  });

  it('offered: planned before the end, reached or not; the end is its endsAt without a stop', () => {
    // A disk floor kept the engine from 4 and 5: still offered.
    const r = loadReportOf(run([a(1, { agentId: 'l1', end: 'done' }), a(2, { agentId: 'l1', end: 'done' }), a(3, { blocked: 'no_harness' })]));
    expect(r.offered).toBe(7);
    expect(r.started).toBe(2);
    expect(r.blocked).toEqual({ max_concurrent: 0, busy_cap: 0, heavy_slot: 0, no_harness: 1 });
  });

  it('killedAtCap: a setup at its cap, a session at its time cap, a test at its cap, each arrival once', () => {
    const r = loadReportOf(run([
      a(1, { agentId: 'l1', end: 'error', setup: { result: 'at_cap', lines: 2, line: 1, durationMs: 600_000 } }),
      a(2, { agentId: 'l1', end: 'at_cap' }),
      a(3, { agentId: 'l1', end: 'done', test: { result: 'failed', atCap: true } }),
      a(4, { agentId: 'l2', end: 'at_cap', test: { result: 'failed', atCap: true } }),
      a(5, { agentId: 'l2', end: 'done', test: { result: 'passed' } }),
    ], { stop: { reason: 'window_end', at: T0 + 60 * MIN } }));
    expect(r.killedAtCap).toBe(4);
    expect(r.ended).toBe(5);
  });

  it('an empty window: every count 0, the four reasons there', () => {
    expect(loadReportOf(run([], { planned: [] }))).toEqual({ offered: 0, started: 0, blocked: { max_concurrent: 0, busy_cap: 0, heavy_slot: 0, no_harness: 0 }, ended: 0, killedAtCap: 0 });
  });

  it('the five keys and the four reasons only, whole counts of 0 or more (R5)', () => {
    const r = loadReportOf(run([a(1, { agentId: 'l1', end: 'done', blockedDetail: 'x', harness: 'codex', traceId: 'tr' })]));
    expect(Object.keys(r).sort()).toEqual(['blocked', 'ended', 'killedAtCap', 'offered', 'started']);
    expect(Object.keys(r.blocked).sort()).toEqual(['busy_cap', 'heavy_slot', 'max_concurrent', 'no_harness']);
    for (const v of [r.offered, r.started, r.ended, r.killedAtCap, ...Object.values(r.blocked)]) expect(Number.isSafeInteger(v) && v >= 0).toBe(true);
  });

  // QA at #728's gate: offered counted up to the stop inclusive (its mutant N2) stayed green, no arrival being planned at
  // the end's very ms. R1's "planned before the end": at it is not before it.
  it('offered (R1): an arrival planned at the stop\'s very ms is not offered; one a ms before it is', () => {
    const at = T0 + 50 * MIN;
    expect(loadReportOf(run([], { stop: { reason: 'switch', at } })).offered).toBe(5);
    expect(loadReportOf(run([], { stop: { reason: 'switch', at: at + 1 } })).offered).toBe(6);
  });
});
