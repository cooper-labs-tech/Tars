import { timingSafeEqual } from 'crypto';
import { agents } from '../../core/agent-manager';
import { answerPermission, heldAsks } from '../permission-asks';
import { askHandle, asksForPhone, phoneText, PHONE_CUTS } from './phone-reads';
import { linesWithoutHidden, withoutHidden } from '../../utils/reveal';
import { answerUserQuestion } from '../user-questions';
import { ownerWords } from '../owner-words';
import { projectKeyOf } from './phone-state';
import { inboxItemForReply } from '../owner-inbox';
import { twoZones } from '../../utils/two-zones';
import { NOT_PAIRED_FOR } from './device-auth';
import type { MobileRight } from './device-registry';
import type { Chat } from '../chats';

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

/**
 * The most the owner's words hold, in an answer or a message from a phone: what Telegram takes in one message. Never
 * cut: the owner's words go in whole.
 */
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

/** What became of a message, as the phone is told: typed in, waiting behind what holds the field, or its agent started with it. */
const SENT = { typed: 'typed', held: 'queued', launched: 'started' } as const;

/**
 * A send refused for what the chat, its agent or the project is (an agent waiting on a permission or a question
 * included: the Audit's S1 on 4c); any other refusal (no slot, no disk, a start that failed) is 503.
 */
const REFUSED: Record<string, number> = {
  not_found: 404, invalid_request: 400, no_runner: 409, no_orchestrator: 409, runner_mismatch: 409, provider_unsupported: 409,
  runner_asking: 409,
};

/**
 * `POST /api/mobile/v1/threads/:id/messages` and `POST /api/mobile/v1/projects/:key/messages` `{ text }`: the owner's
 * words to a chat (its id, `GET /state`'s `thread`), or to a project (its `projectKey`), which takes them in its inbox
 * chat, Main unless the owner made another the inbox, as "@project" does on Telegram.
 * - They go the window's own way (`sendToChat`, as `chat:send`), after "Message from the user via phone: ", which is
 *   made here and nowhere else, and are recorded as the owner's words, the phone's, once Tars took them (typed,
 *   queued or started) (S1).
 * - Typed into the chat's agent, or held behind what holds its field (such as a draft, or Tars's own previous message
 *   settling) and typed once it is free: `queued`. Refused while its agent waits on a permission or a question, as the
 *   window is (409, the reason says to answer it first). Its agent stopped or asleep is started on its own
 *   conversation, in its own mode: `started`. A chat with no agent yet is given none (S9).
 * - Words are cleaned line by line and refused past 4,096 characters, never cut.
 */
export async function sendMessage(to: { thread: string } | { project: string }, body: unknown): Promise<Answer> {
  const said = ownersWords(body, 'A message');
  if ('status' in said) return said;

  // Loaded here, as user-questions.ts loads them: the chats bring most of the main process with them.
  const { allChats, chatById } = await import('../chat-runners');
  let chat: Chat | undefined;
  let about: string;
  if ('thread' in to) {
    chat = chatById(to.thread);
    if (!chat) return { status: 404, body: { error: 'No thread has this id.' } };
    about = 'a message to a chat';
  } else {
    // The fleet's projects and the chats', as the state's rows give their keys: a project whose agents are gone keeps
    // its chats, and is told it has no orchestrator (the Audit's N3 on 4c).
    const projects = [...agents.values()].map((a) => a.projectPath).concat(allChats().map((c) => c.projectPath));
    const projectPath = [...new Set(projects.filter(Boolean))].find((p) => projectKeyOf(p) === to.project);
    if (!projectPath) return { status: 404, body: { error: 'No project of Tars has this key.' } };
    const inbox = await inboxChatOf(projectPath);
    if ('status' in inbox) return inbox;
    chat = inbox.chat;
    about = 'a message to the project';
  }
  return typeInto(chat, said.words, said.words, about);
}

/** The owner's words in a body: cleaned line by line, never cut; 400 past what they may say. */
function ownersWords(body: unknown, what: 'A message' | 'A reply'): { words: string } | Answer {
  if (!isObject(body)) return bad(`${what} is an object: its text.`);
  const { text } = body;
  if (typeof text !== 'string') return bad(`${what} is text.`);
  if (text.length > ANSWER_MAX) return bad(`${what} is at most ${ANSWER_MAX} characters: Tars never cuts the owner's words.`);
  const words = linesWithoutHidden(text).text.trim();
  if (!words) return bad(`${what} says something.`);
  return { words };
}

/** A project's inbox chat: Main, unless the owner made another the inbox; 409 with no orchestrator, as "@project". */
async function inboxChatOf(projectPath: string): Promise<{ chat: Chat } | Answer> {
  const { allChats } = await import('../chat-runners');
  const { orchestratorOf, projectName } = await import('../orchestrator-routing');
  const { pickChat } = await import('../chat-addressing');
  if (!orchestratorOf(agents, projectPath)) {
    return { status: 409, body: { error: `Project ${projectName(projectPath)} has no orchestrator in Tars: give one of its agents the orchestrator role.` } };
  }
  const inbox = pickChat(allChats(), projectPath, null);
  if (inbox.kind !== 'chat') return { status: 503, body: { error: 'The project\'s chats are not loaded yet: send it again in a moment.' } };
  return { chat: inbox.chat };
}

/**
 * `typed` into a chat the window's own way (`sendToChat`, as `chat:send`), after the phone's line, and the owner's
 * `words` alone recorded as the phone's once Tars took them (S1).
 */
async function typeInto(chat: Chat, typed: string, words: string, about: string): Promise<Answer> {
  const { sendToChat } = await import('../chat-runners');
  const sent = await sendToChat(chat.id, typed, { sender: { kind: 'user', via: 'phone' }, noNewRunner: true });
  if ('error' in sent) return { status: REFUSED[sent.error] ?? 503, body: { error: sent.reason } };
  ownerWords.record({ text: words, via: 'phone', projectPath: chat.projectPath, chatId: chat.id, about });
  return { status: 200, body: { state: SENT[sent.how] } };
}

/** What a phone is told when Sentry's go-ahead refuses its answer: 400 for neither word, 409 when decided first. */
const GO_AHEAD_REFUSED: Record<string, number> = { neither: 400, unknown: 404, decided: 409, deciding: 409 };

/**
 * `POST /api/mobile/v1/inbox/:id/reply` `{ text }`: the owner's reply to an item of their inbox (`GET /inbox`), which
 * goes where a reply on Telegram to the same message goes (hermes-relay-routing.ts), by what Tars kept of it
 * (owner-inbox.ts `to`), never by anything the phone says (PR 4, step 4d):
 * - to Tars's report: the project's inbox chat; to a message a chat sent: that chat, or the project's inbox chat once
 *   it is gone; typed after the phone's line under what it answers, the owner's words recorded as the phone's;
 * - to a question: its answer (`answerQuestion`); to a Sentry go-ahead: its answer, "oui" or "non" (error-triage.ts);
 *   the first answer wins on whichever channel, and a later one is 409 with what it was (S13);
 * - to a word from Tars: 409, it reaches nobody; to an item kept before Tars kept where a reply goes: 409.
 * The route asks for the right to write, which a reply to a report or a message needs; a question's answer and a
 * go-ahead's need the right to answer too, as their own routes do, or they are 403 before anything is decided (the
 * Audit's M1 on #806).
 */
export async function replyToInbox(id: string, body: unknown, now: number, phone: { rights: readonly MobileRight[] }): Promise<Answer> {
  const said = ownersWords(body, 'A reply');
  if ('status' in said) return said;
  const { words } = said;
  const found = inboxItemForReply(id, now);
  if (!found) return { status: 404, body: { error: 'The inbox has no item with this id.' } };
  if (!found.to) return { status: 409, body: { error: 'Tars kept this message before it kept where a reply goes: reply to it on Telegram.' } };
  const { ref, projectPath, chatId } = found.to;
  const split = ref.indexOf(':');
  const type = split < 0 ? ref : ref.slice(0, split);
  const refId = split < 0 ? '' : ref.slice(split + 1);

  if ((type === 'question' || type === 'sentry') && !phone.rights.includes('answer')) return { status: 403, body: { error: NOT_PAIRED_FOR } };
  if (type === 'question') return answerQuestion(refId, { text: words }, now);
  if (type === 'sentry') {
    // Loaded here: the triage brings the board and Sentry's client with it.
    const { answerGoAheadFromPhone } = await import('../error-triage');
    const answer = await answerGoAheadFromPhone(refId, words, now);
    if (answer.ok) return { status: 200, body: { state: answer.state, said: linesWithoutHidden(answer.said).text } };
    return { status: GO_AHEAD_REFUSED[answer.refused] ?? 503, body: { error: linesWithoutHidden(answer.why).text, ...(answer.state ? { state: answer.state } : {}) } };
  }
  if (type === 'notice') {
    return { status: 409, body: { error: 'That was a word from Tars, so a reply reaches nobody. To write to a project, send your message to the project.' } };
  }
  if ((type !== 'report' && type !== 'message') || !projectPath) {
    return { status: 409, body: { error: 'Nothing waits for a reply to that message any more.' } };
  }
  const { chatById } = await import('../chat-runners');
  const own = type === 'message' && chatId ? chatById(chatId) : undefined;
  let chat = own && own.projectPath === projectPath ? own : undefined;
  if (!chat) {
    const inbox = await inboxChatOf(projectPath);
    if ('status' in inbox) return inbox;
    chat = inbox.chat;
  }
  const when = twoZones(Date.parse(found.item.at));
  return type === 'report'
    ? typeInto(chat, `Reply to Tars's report of ${when} on this project:\n${words}`, words, `a reply to Tars's report of ${when}`)
    : typeInto(chat, `Reply to your message of ${when}:\n${words}`, words, `a reply to a message of ${when}`);
}
