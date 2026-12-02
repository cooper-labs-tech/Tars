// Load window proposals (API.md § 9, the owner's decision of 01/12). A proposer the operator trusts proposes a window
// to one install; the install polls for it, checks every field against its own user's approval, and says what it
// did. The back-office decides nothing about a window: it stores proposals, holds them to their shape and their
// states, and gives each side its own feed. It never calls an install.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { QueryResultRow } from 'pg';
import { type Ctx, json, authInstall, authProposer, assertRoom, smallJson, ms } from './http.ts';
import { HttpError } from './body.ts';
import { inTx, nextChange, type Tx } from './db.ts';
import { page, q, cursorOf, limitOf } from './read.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const HASH = /^[0-9a-f]{64}$/;
const DAY_MS = 86_400_000;
// C0 and DEL, C1, and the bidi controls (#700's Audit, I-1): an install may show the model to its user, so it holds
// no line break, no terminal escape and nothing that reorders the text around it. migrations/009 checks the same.
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;
/** At most this many proposals per install are open (proposed or taken) at once. */
export const MAX_OPEN = 20;

/** Why an install refused a proposal, and why a window it took ended: closed lists, the install's own codes. */
export const REFUSE_REASONS = [
  'invalid', 'no_approval', 'withdrawn', 'stopped', 'pool_changed', 'project_not_allowed', 'project_not_ready',
  'model_not_allowed', 'endpoint_not_allowed', 'rate_over', 'concurrent_over', 'window_too_long', 'windows_per_day',
  'window_running', 'disk_floor', 'too_late',
] as const;
export const STOP_REASONS = ['ended', 'stopped', 'withdrawn', 'disk_floor', 'restarted', 'error'] as const;

export interface Proposal {
  install: string; model: string; endpointId: string; ratePerHour: number; maxConcurrent: number; lengthMinutes: number;
  poolSha256: string; notBefore: number; notAfter: number;
}
export type State = 'proposed' | 'taken' | 'refused' | 'stopped' | 'withdrawn';
/**
 * A load window's report (API.md § 9.6): counts only, one per arrival, as the install's engine records them. Every key
 * is present, each count a whole number of 0 or more; the sums are not checked, so a stop is always recorded.
 */
export interface Report {
  offered: number; started: number; ended: number; killedAtCap: number;
  blocked: { max_concurrent: number; busy_cap: number; heavy_slot: number; no_harness: number };
}
const REPORT_KEYS = ['offered', 'started', 'blocked', 'ended', 'killedAtCap'] as const;
const BLOCKED_KEYS = ['max_concurrent', 'busy_cap', 'heavy_slot', 'no_harness'] as const;

/** A proposal's state as an answer sets it; `startedAt` only a taken answer carries, `report` only a stop. */
export interface Mark { state: State; reason: string | null; startedAt?: number | null; report?: Report }
/** How far a window's start may fall outside its range, for the clocks of the install and the back-office. */
const START_SLACK_MS = 300_000;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = (lo: number, hi: number) => (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= lo && v <= hi;
const FIELDS: Record<keyof Proposal, [(v: unknown) => boolean, string]> = {
  install: [(v) => typeof v === 'string' && UUID.test(v), 'a lowercase uuid'],
  model: [(v) => typeof v === 'string' && v.length >= 1 && v.length <= 200 && !CONTROLS.test(v), '1 to 200 characters, no control or bidi character'],
  endpointId: [(v) => typeof v === 'string' && ID.test(v), 'an id, ^[A-Za-z0-9._:-]{1,128}$'],
  ratePerHour: [whole(1, 3600), 'a whole number from 1 to 3600'],
  maxConcurrent: [whole(1, 16), 'a whole number from 1 to 16'],
  lengthMinutes: [whole(1, 1440), 'a whole number from 1 to 1440'],
  poolSha256: [(v) => typeof v === 'string' && HASH.test(v), '64 lowercase hex'],
  notBefore: [whole(0, Number.MAX_SAFE_INTEGER), 'whole ms since the epoch, 0 or more'],
  notAfter: [whole(1, Number.MAX_SAFE_INTEGER), 'whole ms since the epoch'],
};

/** A proposal's body (§ 9.2), every field present and in its bounds and nothing else, or what is wrong with it. */
export function checkProposal(v: unknown): Proposal | { errors: string[] } {
  if (!isRecord(v)) return { errors: ['the body is not an object'] };
  const errors: string[] = [];
  for (const k of Object.keys(v)) if (!(k in FIELDS)) errors.push(`${k}: not a field of a proposal`);
  for (const [k, [ok, rule]] of Object.entries(FIELDS)) {
    if (!(k in v)) errors.push(`${k}: missing`);
    else if (!ok(v[k])) errors.push(`${k}: ${rule}`);
  }
  if (!errors.length) {
    const b = v.notBefore as number;
    const a = v.notAfter as number;
    if (a <= b || a - b > DAY_MS) errors.push('notAfter: after notBefore, by 24 hours (86400000 ms) at most');
  }
  return errors.length ? { errors } : (Object.fromEntries(Object.keys(FIELDS).map((k) => [k, v[k]])) as unknown as Proposal);
}

/**
 * An install's answer (§ 9.5): taken with when its window started, refused with a refusal code, or stopped with a
 * stop code; nothing else. The start's range against the proposal is `startFits`, read with the row.
 */
export function checkAnswer(v: unknown): Mark | { errors: string[] } {
  if (!isRecord(v)) return { errors: ['the body is not an object'] };
  const extra = Object.keys(v).filter((k) => k !== 'state' && k !== 'reason' && k !== 'startedAt' && k !== 'report');
  if (extra.length) return { errors: extra.map((k) => `${k}: not a field of an answer`) };
  if ('report' in v) {
    if (v.state !== 'stopped') return { errors: ['report: with stopped only'] };
    const report = checkReport(v.report);
    if ('errors' in report) return report;
    const { report: _sent, ...rest } = v;
    const mark = checkAnswer(rest);
    return 'errors' in mark ? mark : { ...mark, report };
  }
  if (v.state === 'taken') {
    if ('reason' in v) return { errors: ['reason: none with taken'] };
    if (!whole(0, Number.MAX_SAFE_INTEGER)(v.startedAt)) return { errors: ['startedAt: required with taken, whole ms since the epoch'] };
    return { state: 'taken', reason: null, startedAt: v.startedAt as number };
  }
  if ('startedAt' in v) return { errors: ['startedAt: with taken only'] };
  const list: readonly string[] | null = v.state === 'refused' ? REFUSE_REASONS : v.state === 'stopped' ? STOP_REASONS : null;
  if (!list) return { errors: ['state: taken, refused or stopped'] };
  if (typeof v.reason !== 'string' || !list.includes(v.reason)) return { errors: [`reason: one of ${list.join(', ')}`] };
  return { state: v.state as State, reason: v.reason, startedAt: null };
}

/** A report (§ 9.6), every key and no other, each count whole and 0 or more, in a fixed order; or what is wrong. */
export function checkReport(v: unknown): Report | { errors: string[] } {
  const count = whole(0, Number.MAX_SAFE_INTEGER);
  const exact = (o: unknown, keys: readonly string[]) => isRecord(o) && Object.keys(o).length === keys.length && keys.every((k) => k in o);
  if (!exact(v, REPORT_KEYS)) return { errors: [`report: exactly ${REPORT_KEYS.join(', ')}`] };
  const r = v as Record<string, unknown>;
  if (!exact(r.blocked, BLOCKED_KEYS)) return { errors: [`report.blocked: exactly ${BLOCKED_KEYS.join(', ')}`] };
  const b = r.blocked as Record<string, unknown>;
  const bad = [...REPORT_KEYS.filter((k) => k !== 'blocked' && !count(r[k])), ...BLOCKED_KEYS.filter((k) => !count(b[k])).map((k) => `blocked.${k}`)];
  if (bad.length) return { errors: bad.map((k) => `report.${k}: a whole number, 0 or more`) };
  return {
    offered: r.offered as number, started: r.started as number,
    blocked: Object.fromEntries(BLOCKED_KEYS.map((k) => [k, b[k]])) as Report['blocked'],
    ended: r.ended as number, killedAtCap: r.killedAtCap as number,
  };
}

/** Whether two reports hold the same counts, whatever the order of their keys (a stored one comes back reordered). */
export function sameReport(a: Report, b: Report): boolean {
  return REPORT_KEYS.every((k) => k === 'blocked' || a[k] === b[k]) && BLOCKED_KEYS.every((k) => a.blocked[k] === b.blocked[k]);
}

/** Whether a window's start falls in its proposal's range, five minutes either side for the clocks (§ 9.5). */
export function startFits(notBefore: number, notAfter: number, startedAt: number): boolean {
  return startedAt >= notBefore - START_SLACK_MS && startedAt <= notAfter + START_SLACK_MS;
}

const MOVES = new Set(['proposed>taken', 'proposed>refused', 'taken>stopped', 'proposed>withdrawn', 'taken>withdrawn']);

/**
 * Whether a change is allowed (§ 9.3): a move, the same mark again (a retry, changing nothing), or a conflict. A taken
 * answer is the same only with the same start; the start stays on the row after, so a stop or a withdrawal sent again
 * is compared without it.
 */
export function nextState(cur: Mark, next: Mark): 'move' | 'repeat' | 'conflict' {
  const sameStart = next.state !== 'taken' || (cur.startedAt ?? null) === (next.startedAt ?? null);
  if (cur.state === next.state && cur.reason === next.reason && sameStart) return 'repeat';
  return MOVES.has(`${cur.state}>${next.state}`) ? 'move' : 'conflict';
}

const COLS = `proposal_id, install_id, model, endpoint_id, rate_per_hour, max_concurrent, length_minutes, pool_sha256,
  not_before, not_after, state, reason, proposed_at, decided_at, started_at, ended_at, report`;
const startOf = (r: QueryResultRow): number | null => (r.started_at === null || r.started_at === undefined ? null : Number(r.started_at));

function shown(r: QueryResultRow) {
  return {
    proposalId: r.proposal_id, install: r.install_id, model: r.model, endpointId: r.endpoint_id, ratePerHour: r.rate_per_hour,
    maxConcurrent: r.max_concurrent, lengthMinutes: r.length_minutes, poolSha256: r.pool_sha256,
    notBefore: Number(r.not_before), notAfter: Number(r.not_after), state: r.state, reason: r.reason ?? null,
    proposedAt: ms(r.proposed_at), decidedAt: ms(r.decided_at) ?? null, startedAt: startOf(r), endedAt: ms(r.ended_at) ?? null, report: r.report ?? null,
  };
}

const sameBody = (r: QueryResultRow, p: Proposal) => r.install_id === p.install && r.model === p.model && r.endpoint_id === p.endpointId
  && r.rate_per_hour === p.ratePerHour && r.max_concurrent === p.maxConcurrent && r.length_minutes === p.lengthMinutes
  && r.pool_sha256 === p.poolSha256 && Number(r.not_before) === p.notBefore && Number(r.not_after) === p.notAfter;

function idOf(raw: string): string {
  const id = decodeURIComponent(raw);
  if (!ID.test(id)) throw new HttpError(400, 'bad_id', 'a proposal id is ^[A-Za-z0-9._:-]{1,128}$');
  return id;
}

/** PUT /v1/propose/proposals/{proposalId}: a new proposal (201), the same again (200), or another under the id (409). */
export async function putProposal(ctx: Ctx, req: IncomingMessage, res: ServerResponse, raw: string): Promise<void> {
  const proposer = await authProposer(ctx, req);
  const id = idOf(raw);
  const { value } = await smallJson(req);
  const p = checkProposal(value);
  if ('errors' in p) throw new HttpError(422, 'invalid_proposal', 'the proposal does not match API.md § 9.2', { details: p.errors });
  await assertRoom(ctx);
  const out = await inTx(ctx.db, async (tx) => {
    const known = async () => {
      const r = (await tx.query(`SELECT ${COLS}, proposer_id FROM load_proposals WHERE proposal_id = $1`, [id])).rows[0];
      // Another proposer's id answers as an unknown install does: nothing tells that the id is taken, or by whom.
      if (r && r.proposer_id !== proposer) throw new HttpError(404, 'not_found');
      if (r && !sameBody(r, p)) throw new HttpError(409, 'proposal_conflict', 'this proposal id was used with another body');
      return r;
    };
    const before = await known();
    if (before) return { status: 200, row: before };
    // The install's row locked: its open proposals are counted, and the new one added, one proposal at a time.
    if (!(await tx.query('SELECT 1 FROM installs WHERE id = $1 FOR UPDATE', [p.install])).rowCount) throw new HttpError(404, 'not_found');
    const open = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM load_proposals WHERE install_id = $1 AND state IN ('proposed', 'taken')`, [p.install])).rows[0]!.n;
    if (open >= MAX_OPEN) throw new HttpError(429, 'too_many_open', `an install has ${MAX_OPEN} open proposals at most`);
    const seq = await nextChange(tx);
    const made = (await tx.query(
      `INSERT INTO load_proposals (proposal_id, install_id, model, endpoint_id, rate_per_hour, max_concurrent, length_minutes, pool_sha256, not_before, not_after, change_seq, proposer_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (proposal_id) DO NOTHING RETURNING ${COLS}`,
      [id, p.install, p.model, p.endpointId, p.ratePerHour, p.maxConcurrent, p.lengthMinutes, p.poolSha256, p.notBefore, p.notAfter, seq, proposer])).rows[0];
    // Another request stored the same id first: this one is its repeat, or a conflict.
    return made ? { status: 201, row: made } : { status: 200, row: (await known())! };
  });
  json(res, out.status, shown(out.row));
}

/**
 * Moves one proposal to `next` under the rules of § 9.3, in one transaction. `owner` is who may move it: the install
 * it is addressed to, or the proposer that made it; anyone else's is not found.
 */
async function move(ctx: Ctx, id: string, next: Mark, owner: { column: 'install_id' | 'proposer_id'; id: string }) {
  return inTx(ctx.db, async (tx) => {
    const r = (await tx.query(`SELECT ${COLS} FROM load_proposals WHERE proposal_id = $1 AND ${owner.column} = $2 FOR UPDATE`, [id, owner.id])).rows[0];
    if (!r) throw new HttpError(404, 'not_found');
    if (next.state === 'taken' && !startFits(Number(r.not_before), Number(r.not_after), next.startedAt!)) {
      throw new HttpError(422, 'invalid_answer', 'the answer does not match API.md § 9.5',
        { details: ['startedAt: from 5 minutes before notBefore to 5 minutes after notAfter'] });
    }
    const verdict = nextState({ state: r.state, reason: r.reason ?? null, startedAt: startOf(r) }, next);
    if (verdict === 'conflict') throw new HttpError(409, 'proposal_state', `a ${r.state} proposal cannot become ${next.state}`, { proposal: shown(r) });
    // A stop's report (§ 9.6) is stored once: the same again changes nothing, another is refused.
    if (next.report && r.report) {
      if (!sameReport(r.report, next.report)) throw new HttpError(409, 'report_exists', 'this window has its report already', { proposal: shown(r) });
      if (verdict === 'repeat') return r;
    }
    if (verdict === 'repeat') return next.report ? storeReport(tx, id, next.report) : r;
    const seq = await nextChange(tx);
    return (await tx.query(
      `UPDATE load_proposals SET state = $2, reason = $3, change_seq = $4,
              decided_at = CASE WHEN $2 IN ('taken', 'refused') THEN now() ELSE decided_at END,
              started_at = CASE WHEN $2 = 'taken' THEN $5::bigint ELSE started_at END,
              ended_at = CASE WHEN $2 IN ('stopped', 'withdrawn') THEN now() ELSE ended_at END,
              report = coalesce($6::jsonb, report)
        WHERE proposal_id = $1 RETURNING ${COLS}`,
      [id, next.state, next.reason, seq, next.startedAt ?? null, next.report ? JSON.stringify(next.report) : null])).rows[0]!;
  });
}

/** Stores a window's report on its proposal, a change readers of either feed see. */
async function storeReport(tx: Tx, id: string, report: Report) {
  const seq = await nextChange(tx);
  return (await tx.query(`UPDATE load_proposals SET report = $2::jsonb, change_seq = $3 WHERE proposal_id = $1 RETURNING ${COLS}`,
    [id, JSON.stringify(report), seq])).rows[0]!;
}

/**
 * PUT /v1/installs/me/proposals/{proposalId}/report: a window's report alone (§ 9.6), for a window the proposer
 * withdrew while it ran, which ends without a stop answer. Once, and on that window only (withdrawn after taken); the
 * same again changes nothing, another is refused. Never held back by the free-disk floor, as a stop is not.
 */
export async function answerReport(ctx: Ctx, req: IncomingMessage, res: ServerResponse, raw: string): Promise<void> {
  const inst = await authInstall(ctx, req);
  const id = idOf(raw);
  const { value } = await smallJson(req);
  const report = checkReport(value);
  if ('errors' in report) throw new HttpError(422, 'invalid_answer', 'the report does not match API.md § 9.6', { details: report.errors });
  const out = await inTx(ctx.db, async (tx) => {
    const r = (await tx.query(`SELECT ${COLS} FROM load_proposals WHERE proposal_id = $1 AND install_id = $2 FOR UPDATE`, [id, inst.id])).rows[0];
    if (!r) throw new HttpError(404, 'not_found');
    // Only a window the proposer withdrew while it ran: a running one's counts are not final, and a stop with the final
    // ones would be refused after a report taken early, the window held taken (#724's Audit, M1). Its stop carries them.
    if (r.state !== 'withdrawn' || startOf(r) === null) {
      throw new HttpError(409, 'proposal_state', 'a report alone is for a window withdrawn while it ran; a running one sends it with its stop', { proposal: shown(r) });
    }
    if (r.report) {
      if (!sameReport(r.report, report)) throw new HttpError(409, 'report_exists', 'this window has its report already', { proposal: shown(r) });
      return r;
    }
    return storeReport(tx, id, report);
  });
  json(res, 200, shown(out));
}

/**
 * DELETE /v1/propose/proposals/{proposalId}: withdrawn, from proposed or taken. Never held back by the free-disk
 * floor: a withdrawal is how a running window is called off.
 */
export async function withdrawProposal(ctx: Ctx, req: IncomingMessage, res: ServerResponse, raw: string): Promise<void> {
  const proposer = await authProposer(ctx, req);
  json(res, 200, shown(await move(ctx, idOf(raw), { state: 'withdrawn', reason: null }, { column: 'proposer_id', id: proposer })));
}

/** GET /v1/propose/proposals/{proposalId}: one of the proposer's own; another's is not found. */
export async function getProposal(ctx: Ctx, req: IncomingMessage, res: ServerResponse, raw: string): Promise<void> {
  const proposer = await authProposer(ctx, req);
  const r = (await ctx.db.query(`SELECT ${COLS} FROM load_proposals WHERE proposal_id = $1 AND proposer_id = $2`, [idOf(raw), proposer])).rows[0];
  if (!r) throw new HttpError(404, 'not_found');
  json(res, 200, shown(r));
}

/** GET /v1/propose/proposals: the proposer's own proposals new or changed since the cursor, the § 6.1 cursor rules. */
export async function listProposals(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const proposer = await authProposer(ctx, req);
  const install = q(url, 'install', UUID);
  const p = await page(ctx, 'load_proposals', 'change_seq', COLS, ['proposer_id = $2', ...(install ? ['install_id = $3'] : [])],
    [proposer, ...(install ? [install] : [])], cursorOf(url), limitOf(url));
  json(res, 200, { proposals: p.rows.map(shown), nextCursor: p.nextCursor, more: p.more });
}

/** GET /v1/installs/me/proposals: the proposals addressed to this install, new or changed since the cursor. */
export async function listMyProposals(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const inst = await authInstall(ctx, req);
  const p = await page(ctx, 'load_proposals', 'change_seq', COLS, ['install_id = $2'], [inst.id], cursorOf(url), limitOf(url));
  json(res, 200, { proposals: p.rows.map(shown), nextCursor: p.nextCursor, more: p.more });
}

/**
 * PUT /v1/installs/me/proposals/{proposalId}: what the install did. Another install's proposal is not found, as an
 * unknown one is. Never held back by the free-disk floor: a stop must always be said.
 */
export async function answerProposal(ctx: Ctx, req: IncomingMessage, res: ServerResponse, raw: string): Promise<void> {
  const inst = await authInstall(ctx, req);
  const id = idOf(raw);
  const { value } = await smallJson(req);
  const a = checkAnswer(value);
  if ('errors' in a) throw new HttpError(422, 'invalid_answer', 'the answer does not match API.md § 9.5', { details: a.errors });
  json(res, 200, shown(await move(ctx, id, a, { column: 'install_id', id: inst.id })));
}
