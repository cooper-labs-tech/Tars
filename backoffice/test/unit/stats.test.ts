// stats.ts: the stats route's query, and the concurrency of a group's requests (API.md § 6.9).
//
// Ways it can fail, written before the code:
// 1. `groupBy` takes install, project, agent, a name off its list, a name twice, or more than three; or a valid list
//    (one to three of day, hour, model, harness, harnessVersion, endpointProvider, surface, trigger) is refused.
// 2. `metrics` takes a name off its list; or, absent, does not mean all of them.
// 3. `from` and `to` are taken missing, not whole ms, with `to` at or before `from`, or more than 93 days apart; or
//    `concurrency` is taken over more than 7 days (and refused within them).
// 4. The concurrency's `max` misses a request shorter than a minute that falls between two samples; a request counts
//    at or after its end; one with no end counts for more or less than 60 seconds from its start; a minute with
//    nothing in flight is a sample; `p50` and `p95` are not the nearest-rank percentiles of the samples; or a group
//    with no request gets numbers instead of null.
// 5. (The Audit's read of the contract, 01/12) A group's range bounds its counts too: requests that overlap each other
//    only before the range (or after it) raise its `max`; or a group whose requests all lie outside its range gets
//    numbers instead of null. Ties: an end and a start at the same millisecond count together (item 4 holds the case).
// 6. (#725's Audit, I-3) One request with a huge `totalMs` counts as in flight for all of it: it raises `max` in every
//    hour of a long range, with requests far past its first two hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStatsQuery, concurrencyOf, GROUPS, METRICS, MAX_SPAN_MS } from '../../src/stats.ts';

const DAY = 86_400_000;
const T = Date.UTC(2026, 10, 1);
const q = (s: string) => parseStatsQuery(new URLSearchParams(s));
const ok = (s: string) => {
  const r = q(s);
  assert.ok(!('error' in r), `${s}: ${JSON.stringify(r)}`);
  return r as Exclude<ReturnType<typeof parseStatsQuery>, { error: string }>;
};
const refused = (s: string) => assert.ok('error' in q(s), s);
const range = `from=${T}&to=${T + DAY}`;

test('1. groupBy: one to three names of its list, never an install, a project or an agent', () => {
  assert.deepEqual(GROUPS, ['day', 'hour', 'model', 'harness', 'harnessVersion', 'endpointProvider', 'surface', 'trigger']);
  for (const g of GROUPS) assert.deepEqual(ok(`${range}&groupBy=${g}`).groupBy, [g]);
  assert.deepEqual(ok(`${range}&groupBy=day,model,surface`).groupBy, ['day', 'model', 'surface']);
  assert.deepEqual(ok(range).groupBy, [], 'none: one group of all');
  for (const g of ['install', 'project', 'agent', 'projectKey', 'agentId', 'sessionId', 'day,day', 'day,model,harness,surface', 'Model', 'day,']) {
    refused(`${range}&groupBy=${g}`);
  }
});

test('2. metrics: names of its list; absent, all of them', () => {
  assert.deepEqual(ok(range).metrics, METRICS);
  assert.deepEqual(ok(`${range}&metrics=tokens,ttft`).metrics, ['tokens', 'ttft']);
  for (const m of ['tokens,prompts', 'content', 'messages', '']) refused(`${range}&metrics=${m}`);
});

test('3. from and to: whole ms, in order, 93 days at most, 7 for the concurrency', () => {
  assert.deepEqual([ok(range).from, ok(range).to], [T, T + DAY]);
  for (const s of ['', `from=${T}`, `to=${T}`, `from=x&to=${T}`, `from=${T}.5&to=${T + DAY}`, `from=${T}&to=${T}`, `from=${T + 1}&to=${T}`,
    `from=${T}&to=${T + 93 * DAY + 1}`]) {
    refused(s);
  }
  ok(`from=${T}&to=${T + 93 * DAY}&metrics=tokens,requests`);
  // (QA's gate at 97be91168) The 93 days on their own: without concurrency, which refuses the case above first.
  refused(`from=${T}&to=${T + 93 * DAY + 1}&metrics=tokens,requests`);
  ok(`from=${T}&to=${T + 7 * DAY}&metrics=concurrency`);
  refused(`from=${T}&to=${T + 7 * DAY + 1}&metrics=concurrency`);
  refused(`from=${T}&to=${T + 8 * DAY}`);
  ok(`from=${T}&to=${T + 8 * DAY}&metrics=tokens`);
});

test('4. concurrency: max exact by a sweep, percentiles from the minute samples, a request without end for 60 s', () => {
  const M = 60_000;
  assert.equal(concurrencyOf([], T, T + DAY), null, 'no request: null');
  // Two long requests, and one of 5 s between two samples: max 3 although no sample sees more than 2.
  const reqs = [{ start: T, totalMs: 2 * M }, { start: T + M, totalMs: 2 * M }, { start: T + M + 10_000, totalMs: 5_000 }];
  // Samples: T (1), T+1m (2), T+2m (1: the first ended at T+2m exactly), T+3m (0: not a sample).
  assert.deepEqual(concurrencyOf(reqs, T, T + DAY), { p50: 1, p95: 2, max: 3 });
  // Two requests that touch end to start never count together.
  assert.deepEqual(concurrencyOf([{ start: T, totalMs: M }, { start: T + M, totalMs: M }], T, T + DAY), { p50: 1, p95: 1, max: 1 });
  // A request with no end counts 60 s from its start: with one 1 ms before its 60 s are up (max 2), not with one at
  // the 60th second (the sample there sees 1).
  assert.deepEqual(concurrencyOf([{ start: T, totalMs: null }, { start: T + M - 1, totalMs: 1 }, { start: T + M, totalMs: 1 }], T, T + DAY),
    { p50: 1, p95: 1, max: 2 });
  // Only minutes inside [from, to) are sampled.
  assert.deepEqual(concurrencyOf([{ start: T, totalMs: 10 * M }], T + 5 * M, T + 7 * M), { p50: 1, p95: 1, max: 1 });
  // Nearest rank: 20 samples of 1 and one of 5: p50 1, p95 1, max 5.
  const many = Array.from({ length: 20 }, (_, i) => ({ start: T + i * M, totalMs: 1_000 }));
  const peak = Array.from({ length: 4 }, () => ({ start: T + 20 * M, totalMs: 1_000 }));
  assert.deepEqual(concurrencyOf([...many, ...peak, { start: T + 20 * M, totalMs: 1_000 }], T, T + DAY), { p50: 1, p95: 1, max: 5 });
});

test('5. a group\'s range bounds its counts: what overlaps outside it raises nothing', () => {
  const M = 60_000;
  // Two requests that overlap from T+1m to T+2m, and run on into the range [T+5m, T+9m) one at a time.
  const reqs = [{ start: T, totalMs: 6 * M }, { start: T + M, totalMs: M }, { start: T + M, totalMs: 7 * M }];
  // Within the range: the first until T+6m, the third until T+8m, so 2 at most (3 met only at T+1m, outside).
  // Samples: T+5m 2, T+6m 1, T+7m 1.
  assert.deepEqual(concurrencyOf(reqs, T + 5 * M, T + 9 * M), { p50: 1, p95: 2, max: 2 });
  // Every request outside the range: null, not the 3 they reach together before it.
  assert.equal(concurrencyOf(reqs, T + 10 * M, T + 20 * M), null);
  // A request open across the range's start counts from it (the carry into a bucket, API.md § 6.9).
  assert.deepEqual(concurrencyOf([{ start: T - 30_000, totalMs: M }, { start: T + 10_000, totalMs: 1_000 }], T, T + 60 * M), { p50: 1, p95: 1, max: 2 });
});

test('6. a request counts as in flight for 2 hours at most, whatever its totalMs', () => {
  const H = 3_600_000;
  assert.equal(MAX_SPAN_MS, 2 * H);
  // Ten hours long: in flight for its first two only, so not with a request three hours on, nor in the hour after.
  const long = { start: T, totalMs: 10 * H };
  assert.deepEqual(concurrencyOf([long, { start: T + 3 * H, totalMs: 60_000 }], T, T + 4 * H)?.max, 1);
  assert.equal(concurrencyOf([long], T + 3 * H, T + 4 * H), null);
  // Within its two hours, it still counts.
  assert.deepEqual(concurrencyOf([long, { start: T + H, totalMs: 60_000 }], T, T + 4 * H)?.max, 2);
});
