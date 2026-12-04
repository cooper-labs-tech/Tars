import { timingSafeEqual } from 'crypto';
import { agents } from '../../core/agent-manager';
import { answerPermission, heldAsks } from '../permission-asks';
import { askHandle, asksForPhone, phoneText, PHONE_CUTS } from './phone-reads';
import { withoutHidden } from '../../utils/reveal';

/**
 * What a paired phone does, each act signed by its act key, the one that asks for Face ID at each use
 * (reports/mobile/PLAN.md § 3.1 and PR 4; mobile-http.ts refuses an act signed by the read key). Each act is taken for
 * exactly what the phone read, or refused with nothing changed: the first answer wins, on whichever channel, and the
 * second is told 409 (the Audit's M5 and S13).
 */

type Answer = { status: number; body: Record<string, unknown> };
type Phone = { id: string; name: string };

const HANDLE = /^[0-9a-f]{64}$/;
const TOOL_USE_ID_MAX = 256;

const bad = (error: string): Answer => ({ status: 400, body: { error } });
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** Who answered, as the agent and permissions.log read it: the phone's name from the record, cleaned and cut. */
export const byPhone = (phone: Phone): string => `phone "${phoneText(phone.name || phone.id, PHONE_CUTS.name, false).text}"`;

/** Why an ask may be declined from a phone but never allowed: what the phone showed is not all of what would run. */
const REFUSE_ONLY = {
  withheld: 'This ask can be declined from a phone, never allowed: Tars could not show it whole.',
  hidden: 'This ask can be declined from a phone, never allowed: what would run holds what a phone does not show as it runs.',
  cut: 'This ask can be declined from a phone, never allowed: a phone is shown only part of it.',
} as const;

/**
 * `POST /api/mobile/v1/asks/:agentId` `{ toolUseId, handle, decision: 'allow' | 'deny', reason? }`: allow once, or
 * decline with a reason, the ask held for that agent, which must be the one the phone read (`GET /asks`): the same call
 * and the same handle of what was asked, compared in constant time. Any other is 409 and the ask held stays (M5).
 * An ask the phone reads `withheld`, `hidden` or `cut` may be declined, never allowed (S2 on 3c; `cut`, the
 * orchestrator's decision of 2026-12-04), and the 403 says which. Never "always", never back to the terminal's dialog.
 */
export function answerAsk(phone: Phone, agentId: string, body: unknown): Answer {
  if (!isObject(body)) return bad('An answer is an object: toolUseId, handle, decision, and a reason if declined.');
  const { toolUseId, handle, decision, reason } = body;
  if (typeof toolUseId !== 'string' || toolUseId.length === 0 || toolUseId.length > TOOL_USE_ID_MAX) return bad('An answer names the call it answers: toolUseId.');
  if (typeof handle !== 'string' || !HANDLE.test(handle)) return bad('An answer names the ask by the handle the phone read.');
  if (decision !== 'allow' && decision !== 'deny') return bad('A phone allows once or declines: allow or deny.');
  if (reason !== undefined && typeof reason !== 'string') return bad('A reason is text.');

  const held = heldAsks().find((h) => h.agentId === agentId);
  const same = !!held && held.toolUseId === toolUseId
    && timingSafeEqual(Buffer.from(askHandle(held.fingerprint), 'hex'), Buffer.from(handle, 'hex'));
  const read = same ? asksForPhone([{ agent: agents.get(agentId), held }], Date.now())[0] : undefined;
  if (!held || !read) return { status: 409, body: { error: 'This ask is no longer the one held: it was answered, it ended, or another took its place.' } };
  const refuseOnly = read.withheld ? 'withheld' : read.hidden ? 'hidden' : read.cut ? 'cut' : undefined;
  if (decision === 'allow' && refuseOnly) return { status: 403, body: { why: refuseOnly, error: REFUSE_ONLY[refuseOnly] } };
  const why = typeof reason === 'string' ? withoutHidden(reason) : undefined;
  if (!answerPermission(agentId, decision, byPhone(phone), why || undefined)) {
    return { status: 409, body: { error: 'This ask is no longer the one held: it was answered, it ended, or another took its place.' } };
  }
  return { status: 200, body: { state: decision === 'allow' ? 'allowed' : 'declined' } };
}
