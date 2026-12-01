// Load window proposals (API.md § 9, the owner's decision of 01/12). A proposer the operator trusts proposes a window
// to one install; the install polls for it, checks every field against its own user's approval, and says what it
// did. The back-office decides nothing about a window: it stores proposals, holds them to their shape and their
// states, and gives each side its own feed. It never calls an install.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { QueryResultRow } from 'pg';
import { type Ctx, json, authInstall, authProposer, assertRoom, smallJson, ms } from './http.ts';
import { HttpError } from './body.ts';
import { inTx, nextChange } from './db.ts';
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
export interface Mark { state: State; reason: string | null }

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

/** An install's answer (§ 9.5): taken, refused with a refusal code, or stopped with a stop code; nothing else. */
export function checkAnswer(v: unknown): Mark | { errors: string[] } {
  if (!isRecord(v)) return { errors: ['the body is not an object'] };
  const extra = Object.keys(v).filter((k) => k !== 'state' && k !== 'reason');
  if (extra.length) return { errors: extra.map((k) => `${k}: not a field of an answer`) };
  if (v.state === 'taken') return 'reason' in v ? { errors: ['reason: none with taken'] } : { state: 'taken', reason: null };
  const list: readonly string[] | null = v.state === 'refused' ? REFUSE_REASONS : v.state === 'stopped' ? STOP_REASONS : null;
  if (!list) return { errors: ['state: taken, refused or stopped'] };
  if (typeof v.reason !== 'string' || !list.includes(v.reason)) return { errors: [`reason: one of ${list.join(', ')}`] };
  return { state: v.state as State, reason: v.reason };
}

const MOVES = new Set(['proposed>taken', 'proposed>refused', 'taken>stopped', 'proposed>withdrawn', 'taken>withdrawn']);

/** Whether a change is allowed (§ 9.3): a move, the same mark again (a retry, changing nothing), or a conflict. */
export function nextState(cur: Mark, next: Mark): 'move' | 'repeat' | 'conflict' {
  if (cur.state === next.state && cur.reason === next.reason) return 'repeat';
  return MOVES.has(`${cur.state}>${next.state}`) ? 'move' : 'conflict';
}

const COLS = `proposal_id, install_id, model, endpoint_id, rate_per_hour, max_concurrent, length_minutes, pool_sha256,
  not_before, not_after, state, reason, proposed_at, decided_at, ended_at`;

function shown(r: QueryResultRow) {
  return {
    proposalId: r.proposal_id, install: r.install_id, model: r.model, endpointId: r.endpoint_id, ratePerHour: r.rate_per_hour,
    maxConcurrent: r.max_concurrent, lengthMinutes: r.length_minutes, poolSha256: r.pool_sha256,
    notBefore: Number(r.not_before), notAfter: Number(r.not_after), state: r.state, reason: r.reason ?? null,
    proposedAt: ms(r.proposed_at), decidedAt: ms(r.decided_at) ?? null, endedAt: ms(r.ended_at) ?? null,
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
    const verdict = nextState({ state: r.state, reason: r.reason ?? null }, next);
    if (verdict === 'repeat') return r;
    if (verdict === 'conflict') throw new HttpError(409, 'proposal_state', `a ${r.state} proposal cannot become ${next.state}`, { proposal: shown(r) });
    const seq = await nextChange(tx);
    return (await tx.query(
      `UPDATE load_proposals SET state = $2, reason = $3, change_seq = $4,
              decided_at = CASE WHEN $2 IN ('taken', 'refused') THEN now() ELSE decided_at END,
              ended_at = CASE WHEN $2 IN ('stopped', 'withdrawn') THEN now() ELSE ended_at END
        WHERE proposal_id = $1 RETURNING ${COLS}`, [id, next.state, next.reason, seq])).rows[0]!;
  });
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
