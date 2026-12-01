// GET /v1/read/stats (API.md § 6.9): aggregates over the requests started in a range, for readers, who already read
// every session (§ 6.1 to § 6.3). Groups of fewer than 5 distinct installs are left out whole and counted; installs
// whose share switch is off are left out of every group; nothing in an answer names an install, a session, a project
// or an agent. The threshold is a courtesy, not anonymity: overlapping queries can be subtracted (§ 6.9 says so).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { QueryResultRow } from 'pg';
import { type Ctx, json, authReader } from './http.ts';
import { HttpError } from './body.ts';

export const GROUPS = ['day', 'hour', 'model', 'harness', 'harnessVersion', 'endpointProvider', 'surface', 'trigger'] as const;
export const METRICS = [
  'sessions', 'requests', 'installs', 'tokens', 'context', 'ttft', 'decode', 'errors', 'cancels', 'toolCalls', 'outcomes',
  'interventions', 'liveSessions', 'concurrency',
] as const;
type Group = (typeof GROUPS)[number];
type Metric = (typeof METRICS)[number];
export const MIN_INSTALLS = 5;
const DAY = 86_400_000;
const MINUTE = 60_000;
const MAX_RANGE = 93 * DAY;
const MAX_CONCURRENCY_RANGE = 7 * DAY;
/** How long a request with no end yet counts as in flight, from its start. */
const NO_END_MS = 60_000;
/** The longest a request counts as in flight, whatever its totalMs: one huge value raises nothing past its first 2 hours. */
export const MAX_SPAN_MS = 2 * 3_600_000;
/** How long a request counts as in flight: its totalMs, 60 s when it has none, 2 hours at most. */
const spanMs = (totalMs: number | null) => Math.min(totalMs ?? NO_END_MS, MAX_SPAN_MS);

export interface StatsQuery { from: number; to: number; groupBy: Group[]; metrics: Metric[] }

/** The query's rules (§ 6.9), or what breaks them. */
export function parseStatsQuery(p: URLSearchParams): StatsQuery | { error: string } {
  const ms = (k: string) => (/^\d{1,15}$/.test(p.get(k) ?? '') ? Number(p.get(k)) : null);
  const from = ms('from');
  const to = ms('to');
  if (from === null || to === null) return { error: 'from and to are required, whole ms since the epoch' };
  if (to <= from) return { error: 'to must be after from' };
  if (to - from > MAX_RANGE) return { error: 'from and to are 93 days apart at most' };
  const list = (k: string) => (p.get(k) === null ? null : p.get(k)!.split(','));
  const groupBy = list('groupBy') ?? [];
  if (groupBy.length > 3 || new Set(groupBy).size !== groupBy.length || groupBy.some((g) => !(GROUPS as readonly string[]).includes(g))) {
    return { error: `groupBy is one to three of ${GROUPS.join(', ')}, never an install, a project or an agent` };
  }
  const metrics = list('metrics') ?? [...METRICS];
  if (!metrics.length || metrics.some((m) => !(METRICS as readonly string[]).includes(m))) return { error: `metrics are among ${METRICS.join(', ')}` };
  if (metrics.includes('concurrency') && to - from > MAX_CONCURRENCY_RANGE) {
    return { error: 'concurrency is asked over 7 days at most: shorten the range, or leave concurrency out of metrics' };
  }
  return { from, to, groupBy: groupBy as Group[], metrics: metrics as Metric[] };
}

/** The value at the nearest rank for p in an ascending list. */
function rank(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

/**
 * Requests in flight at once (§ 6.9): `max` exact, from every start and end in time order (an end before a start at
 * the same instant); `p50` and `p95` the nearest-rank percentiles of the counts at the start of each minute of
 * [from, to) with at least one request in flight. A request is in flight from its start to its start + totalMs, or
 * for 60 seconds when it has no end yet. null with no request.
 */
export function concurrencyOf(reqs: { start: number; totalMs: number | null }[], from: number, to: number): { p50: number | null; p95: number | null; max: number } | null {
  // Each span cut to [from, to): what requests did together outside the range counts for nothing in it.
  const spans = reqs.map((r) => [Math.max(r.start, from), Math.min(r.start + spanMs(r.totalMs), to)] as const).filter(([s, e]) => s < e);
  if (!spans.length) return null;
  const events = spans.flatMap(([s, e]) => [[s, 1], [e, -1]] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let max = 0;
  for (const [, d] of events) max = Math.max(max, (now += d));
  const starts = spans.map(([s]) => s).sort((a, b) => a - b);
  const ends = spans.map(([, e]) => e).sort((a, b) => a - b);
  const samples: number[] = [];
  let si = 0;
  let ei = 0;
  for (let m = Math.ceil(from / MINUTE) * MINUTE; m < to; m += MINUTE) {
    while (si < starts.length && starts[si]! <= m) si++;
    while (ei < ends.length && ends[ei]! <= m) ei++;
    if (si - ei > 0) samples.push(si - ei);
  }
  samples.sort((a, b) => a - b);
  return { p50: samples.length ? rank(samples, 0.5) : null, p95: samples.length ? rank(samples, 0.95) : null, max };
}

// Each group's value on a request row joined to its session; a request's own model first, its session's last.
const KEY_SQL: Record<Group, string> = {
  day: `to_char(r.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
  hour: `to_char(r.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24')`,
  model: 'coalesce(r.model_served, r.model_requested, s.model)',
  harness: 's.harness', harnessVersion: 's.harness_version', endpointProvider: 's.endpoint_provider', surface: 'r.surface',
  trigger: `s.start->>'trigger'`,
};

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const nums = (v: unknown, n: number): (number | null)[] => (Array.isArray(v) ? v.map(num) : Array(n).fill(null));

export async function stats(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  await authReader(ctx, req);
  const parsed = parseStatsQuery(url.searchParams);
  if ('error' in parsed) throw new HttpError(400, 'bad_request', parsed.error);
  const { from, to, groupBy, metrics } = parsed;
  const want = new Set<string>(metrics);
  const ks = groupBy.map((_, i) => `k${i}`);
  const keyCols = ks.length ? `${ks.join(', ')}, ` : '';
  const groupCols = ks.length ? `GROUP BY ${ks.join(', ')}` : '';
  // The rows: requests started in [from, to), with their sessions' values, of installs whose share switch is not off.
  const base = `WITH base AS (
    SELECT r.install_id, r.session_id, r.turn_id, r.started_at, r.tokens_in, r.tokens_cached, r.tokens_out, r.ttft_ms, r.total_ms,
           r.status, r.cancel, r.live_sessions, s.final_status, s.outcome->'tests'->>'status' AS tests_status
           ${groupBy.map((g, i) => `, ${KEY_SQL[g]} AS k${i}`).join('')}
      FROM requests r JOIN sessions s ON s.install_id = r.install_id AND s.session_id = r.session_id
      JOIN installs i ON i.id = r.install_id
     WHERE r.started_at >= to_timestamp($1::float8 / 1000) AND r.started_at < to_timestamp($2::float8 / 1000)
       AND i.consent_training IS DISTINCT FROM false)`;
  const q = async (sql: string, since = from) => (await ctx.db.query(`${base} ${sql}`, [since, to])).rows;
  const keyOf = (r: QueryResultRow) => JSON.stringify(ks.map((k) => r[k] ?? null));

  const rows = await q(`SELECT ${keyCols}
      count(DISTINCT install_id)::int AS installs, count(DISTINCT (install_id, session_id))::int AS sessions, count(*)::int AS requests,
      coalesce(sum(tokens_in), 0) AS t_in, coalesce(sum(tokens_cached), 0) AS t_cached, coalesce(sum(tokens_out), 0) AS t_out,
      percentile_disc(ARRAY[0.5, 0.9, 0.99]) WITHIN GROUP (ORDER BY tokens_in) FILTER (WHERE tokens_in IS NOT NULL) AS ctx,
      percentile_disc(ARRAY[0.5, 0.95]) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL) AS ttft,
      percentile_disc(0.5) WITHIN GROUP (ORDER BY tokens_out * 1000.0 / (total_ms - ttft_ms))
        FILTER (WHERE tokens_out > 0 AND ttft_ms IS NOT NULL AND total_ms > ttft_ms) AS decode,
      percentile_disc(0.95) WITHIN GROUP (ORDER BY live_sessions) FILTER (WHERE live_sessions IS NOT NULL) AS live95,
      max(live_sessions) AS livemax
    FROM base ${groupCols}`);
  const shownRows = rows.filter((r) => r.requests > 0 && r.installs >= MIN_INSTALLS);
  const suppressed = rows.filter((r) => r.requests > 0 && r.installs < MIN_INSTALLS).length;
  const groups = new Map<string, Record<string, unknown>>();
  for (const r of shownRows) {
    const g: Record<string, unknown> = { key: Object.fromEntries(groupBy.map((name, i) => [name, r[ks[i]!] ?? null])), installs: r.installs };
    if (want.has('sessions')) g.sessions = r.sessions;
    if (want.has('requests')) g.requests = r.requests;
    if (want.has('tokens')) g.tokens = { in: Number(r.t_in), cached: Number(r.t_cached), out: Number(r.t_out) };
    if (want.has('context')) { const [p50, p90, p99] = nums(r.ctx, 3); g.context = { p50, p90, p99 }; }
    if (want.has('ttft')) { const [p50, p95] = nums(r.ttft, 2); g.ttft = { p50, p95 }; }
    if (want.has('decode')) g.decode = { p50: num(r.decode) };
    if (want.has('liveSessions')) g.liveSessions = { p95: num(r.live95), max: num(r.livemax) };
    if (want.has('errors')) g.errors = {};
    if (want.has('cancels')) g.cancels = {};
    if (want.has('toolCalls')) g.toolCalls = { calls: 0, errors: 0 };
    if (want.has('outcomes')) g.outcomes = { finalStatus: {}, tests: {} };
    if (want.has('interventions')) g.interventions = {};
    groups.set(keyOf(r), g);
  }
  // The breakdowns, each one query, folded into the groups shown only.
  const into = (rs: QueryResultRow[], put: (g: Record<string, any>, r: QueryResultRow) => void) => {
    for (const r of rs) { const g = groups.get(keyOf(r)); if (g) put(g, r); }
  };
  if (groups.size && want.has('errors')) {
    into(await q(`SELECT ${keyCols} coalesce(status, 0) AS st, count(*)::int AS n FROM base WHERE status IS NULL OR status >= 400 ${groupCols ? `${groupCols}, st` : 'GROUP BY st'}`),
      (g, r) => { g.errors[String(r.st)] = r.n; });
  }
  if (groups.size && want.has('cancels')) {
    into(await q(`SELECT ${keyCols} cancel->>'by' AS b, cancel->>'cause' AS c, count(*)::int AS n FROM base WHERE cancel IS NOT NULL ${groupCols ? `${groupCols}, b, c` : 'GROUP BY b, c'}`),
      (g, r) => { (g.cancels[r.b] ??= {})[r.c] = r.n; });
  }
  const turns = `(SELECT DISTINCT ${keyCols} install_id, session_id, turn_id FROM base) b
    JOIN turns t ON t.install_id = b.install_id AND t.session_id = b.session_id AND t.turn_id = b.turn_id`;
  if (groups.size && want.has('toolCalls')) {
    into(await q(`SELECT ${keyCols} sum(t.tool_call_count)::int AS calls, sum(t.tool_error_count)::int AS errors FROM ${turns} ${groupCols}`),
      (g, r) => { g.toolCalls = { calls: r.calls ?? 0, errors: r.errors ?? 0 }; });
  }
  if (groups.size && want.has('interventions')) {
    into(await q(`SELECT ${keyCols} key, count(*)::int AS n FROM ${turns}
                  CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(t.interventions) = 'object' THEN t.interventions END) AS key
                  ${groupCols ? `${groupCols}, key` : 'GROUP BY key'}`),
      (g, r) => { g.interventions[r.key] = r.n; });
  }
  if (groups.size && want.has('outcomes')) {
    const sessionsBy = (col: string) => q(`SELECT ${keyCols} ${col} AS v, count(DISTINCT (install_id, session_id))::int AS n FROM base
      WHERE ${col} IS NOT NULL ${groupCols ? `${groupCols}, v` : 'GROUP BY v'}`);
    into(await sessionsBy('final_status'), (g, r) => { g.outcomes.finalStatus[r.v] = r.n; });
    into(await sessionsBy('tests_status'), (g, r) => { g.outcomes.tests[r.v] = r.n; });
  }
  if (groups.size && want.has('concurrency')) {
    const spans = new Map<string, { start: number; totalMs: number | null }[]>();
    const add = (k: string, span: { start: number; totalMs: number | null }) => {
      if (groups.has(k)) (spans.get(k) ?? spans.set(k, []).get(k)!).push(span);
    };
    // With day or hour in groupBy, a request counts in every day or hour it is in flight in, not only the one it
    // started in: one open across 11:00 is carried into hour 11 (concurrencyOf cuts it to each bucket's bounds).
    const hourAt = groupBy.indexOf('hour');
    const dayAt = groupBy.indexOf('day');
    const step = hourAt >= 0 ? 3_600_000 : dayAt >= 0 ? DAY : 0;
    // From 2 hours before `from` (a request counts that long at most): one open at the range's start counts from it.
    for (const r of await q(`SELECT ${keyCols} (extract(epoch FROM started_at) * 1000)::bigint AS s, total_ms FROM base`, from - MAX_SPAN_MS)) {
      const span = { start: Number(r.s), totalMs: num(r.total_ms) };
      if (!step) { add(keyOf(r), span); continue; }
      const end = span.start + spanMs(span.totalMs);
      for (let b = Math.floor(span.start / step) * step; b < end && b < to; b += step) {
        const iso = new Date(b).toISOString();
        const carried = { ...r, ...(hourAt >= 0 ? { [`k${hourAt}`]: iso.slice(0, 13) } : {}), ...(dayAt >= 0 ? { [`k${dayAt}`]: iso.slice(0, 10) } : {}) };
        add(keyOf(carried), span);
      }
    }
    for (const [k, g] of groups) {
      // A day's or an hour's group is sampled within its own day or hour.
      const key = g.key as Record<string, string | null>;
      let lo = from;
      let hi = to;
      if (key.hour) { const h = Date.parse(`${key.hour}:00:00Z`); lo = Math.max(lo, h); hi = Math.min(hi, h + 3_600_000); }
      else if (key.day) { const d = Date.parse(`${key.day}T00:00:00Z`); lo = Math.max(lo, d); hi = Math.min(hi, d + DAY); }
      g.concurrency = concurrencyOf(spans.get(k) ?? [], lo, hi);
    }
  }
  const out = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, g]) => g);
  json(res, 200, { groups: out, suppressed, minInstalls: MIN_INSTALLS, generatedAt: Date.now() });
}
