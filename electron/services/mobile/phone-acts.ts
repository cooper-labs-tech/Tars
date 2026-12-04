import { timingSafeEqual } from 'crypto';
import { agents } from '../../core/agent-manager';
import { answerPermission, heldAsks } from '../permission-asks';
import { askHandle, asksForPhone, phoneText, PHONE_CUTS } from './phone-reads';
import { linesWithoutHidden, withoutHidden } from '../../utils/reveal';
import { answerUserQuestion } from '../user-questions';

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

/**
 * Who answered, as the agent and permissions.log read it: the phone's name from the record, cleaned and cut, a double
 * quote in it written as a single one, so the name never ends early (the Audit's N1 on #753).
 */
export const byPhone = (phone: Phone): string => `phone "${phoneText(phone.name || phone.id, PHONE_CUTS.name, false).text.replace(/"/g, "'")}"`;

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

/** The most an answer in words holds: what Telegram takes in one message. Never cut: the owner's words go in whole. */
const ANSWER_MAX = 4_096;

/**
 * `POST /api/mobile/v1/questions/:id/answer` `{ choice?: index, text? }`: answer a question put to the owner, by one of
 * its choices, by the index the phone read (`GET /questions`), or in words, one or the other (N6). Words are cleaned of
 * what does not show, line by line, and refused past 4,096 characters. The answer goes in after "Message from the user
 * via phone: ", and the owner's words are recorded as the phone's: both are made here and nowhere else (S1). The first
 * answer wins, on the relay or here: a question answered or expired is 409 with its state (S13), one Tars does not keep
 * 404, and one whose agent cannot take it now 503, the question still open.
 */
export async function answerQuestion(id: string, body: unknown, now = Date.now()): Promise<Answer> {
  if (!isObject(body)) return bad('An answer is an object: a choice by its index, or text.');
  const { choice, text } = body;
  if ((choice === undefined) === (text === undefined)) return bad('An answer gives one of the question\'s choices by its index, or text: one of the two.');
  if (choice !== undefined && !(typeof choice === 'number' && Number.isInteger(choice) && choice >= 0)) {
    return bad('A choice is named by its index among the question\'s choices, from 0.');
  }
  if (text !== undefined && typeof text !== 'string') return bad('An answer in words is text.');
  if (typeof text === 'string' && text.length > ANSWER_MAX) {
    return bad(`An answer in words is at most ${ANSWER_MAX} characters: Tars never cuts the owner's words.`);
  }
  const words = typeof text === 'string' ? linesWithoutHidden(text).text.trim() : '';
  if (typeof text === 'string' && !words) return bad('An answer in words says something.');

  const done = await answerUserQuestion(id, typeof choice === 'number' ? { choice } : { text: words }, 'phone', now);
  if (done.state === 'answered') return { status: 200, body: { state: 'answered', ...(done.heldBy ? { held: done.heldBy } : {}) } };
  if (done.state === 'unknown') return { status: 404, body: { error: done.why } };
  if (done.state === 'closed') return { status: 409, body: { state: done.question.state, error: done.why } };
  if (done.state === 'refused') return bad(done.why);
  return { status: 503, body: { state: 'open', error: done.why } };
}
