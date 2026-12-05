import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { privatePath } from '../constants';
import { writeSecretFileSync } from '../utils/secret-file';
import { redactSecrets } from '../utils/redact-secrets';
import { hiddenRemoved } from '../utils/reveal';
import { ownerWords, type OwnerWordsVia } from './owner-words';
import { twoZones } from '../utils/two-zones';
import { hasOrchestratorPowers } from '../core/agent-role';
import { chatNameOf, namedChatOf } from '../core/chat-inbox';
import { chatTag } from './chat-addressing';
import { agents } from '../core/agent-manager';
import { ptyProcesses, writeProgrammaticInput } from '../core/pty-manager';
import { cliRunningIn } from '../core/agent-pty';
import { onRelayReply, receiptFor, relaySend, relayWasSent, tellUser, type RelayReply } from './hermes-relay';
import { dialogShown } from '../core/agent-launch';
import { tellPhones } from './mobile/phone-news';

/**
 * ask_user: a project's orchestrator asks the user a question on their Telegram, through their Hermes (the relay,
 * DESIGN-RELAIS-HERMES-V2.md), and their answer is typed into that orchestrator's terminal.
 *
 * - Only an orchestrator asks (JeanBrasse's rule of 2026-10-01): a worker asks its orchestrator, which decides whether to
 *   ask the user, and passes the answer on.
 * - A question is recorded (id, agent, time, expiry) and sent through the relay as plain text under the agent's and
 *   the project's names, every line of the agent's words quoted, so none can pass for Tars's own, and every secret
 *   masked. Hermes down: it waits, the agent is told it has not gone, and it goes when Hermes takes it.
 * - The user answers with Telegram's "reply" on that very message. The tars-relay plugin keeps it from Hermes's model,
 *   and Tars takes it only as a reply to a message on its own list of what it sent (hermes-relay.ts).
 * - The answer is typed into the asking agent's terminal through the writer every message takes (its dialog guard
 *   included), after a line only Tars writes, "Message from the user via Telegram: " (senderLine): the answer alone,
 *   never the question, named by the time it was asked. Into a CLI only: an agent with no CLI running is not typed
 *   into, and the user is told.
 * - One open question per agent, 20 a day for the whole fleet, and 4 hours to answer: then the agent is told there was
 *   no answer, by the time it asked, never by its words, and a later reply is refused.
 * - Kept in ~/.tars-private (0600), not in ~/.tars, which every agent can write: a record rewritten there would
 *   send their answer to another agent.
 * - A question may carry choices (the mobile plan, N6): 2 to 4, each a label of one line and an optional line, drawn
 *   as the agent's text, numbered and quoted. The user answers with a number or in their own words; a paired phone
 *   reads them in order (`GET /questions`), and is told when the open questions change (mobile/phone-news.ts).
 * - A paired phone answers too (`POST /questions/:id/answer`, mobile/phone-acts.ts), by a choice's index or in words,
 *   typed in after "Message from the user via phone: ", a choice as its number and label. The first answer wins, on
 *   either channel, and the second is told it is closed (the Audit's S13 on the plan).
 */

export const QUESTION_LIFETIME_MS = 4 * 3_600_000;
export const QUESTIONS_PER_DAY = 20;
export const MAX_QUESTION = 2_000;
export const MAX_CONTEXT = 4_000;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;
export const MAX_LABEL = 60;
export const MAX_LINE = 200;
const DAY_MS = 24 * 3_600_000;
const TELEGRAM_MAX_UNITS = 4096;
const FILE = () => privatePath('user-questions.json');

/** A choice: a label, and a line that says more. */
export interface QuestionOption {
  label: string;
  line?: string;
}

export interface Question {
  id: string;
  agentId: string;
  agentName: string;
  projectPath: string;
  question: string;
  context?: string;
  /** In the order the agent gave them: an answer names one by its place. */
  options?: QuestionOption[];
  askedAt: number;
  expiresAt: number;
  state: 'open' | 'answered' | 'expired';
  /** The chat that asked, when its agent runs one (PR F): the question is headed by it. */
  chat?: { id: string; tag: string };
}

function load(): Question[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE(), 'utf-8'));
    return Array.isArray(parsed) ? parsed as Question[] : [];
  } catch {
    return [];
  }
}

function save(list: Question[], now: number): void {
  // What is still open, and what counts towards the day's limit.
  const kept = list.filter(q => q.state === 'open' || q.askedAt > now - DAY_MS);
  try {
    writeSecretFileSync(FILE(), JSON.stringify(kept));
  } catch (err) {
    console.error('[ask_user] could not record the questions:', err instanceof Error ? err.message : err);
  }
  tellPhones('questions');
}

export function openQuestionOf(agentId: string): Question | undefined {
  return load().find(q => q.agentId === agentId && q.state === 'open');
}

/** The questions open now, none past its end: what a paired phone reads (mobile/phone-reads.ts). */
export function openQuestions(now: number = Date.now()): Question[] {
  return load().filter(q => q.state === 'open' && q.expiresAt > now);
}

// The user's own zone, for what goes to the user; what is typed into an agent says both (utils/two-zones.ts, 2.0.6).
const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
const units = (s: string) => Buffer.byteLength(s, 'utf16le') / 2;
const oneLine = (s: string) => s.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ').trim();
/** Every line quoted: no line of the agent's can pass for one of Tars's. */
const quoted = (s: string) => redactSecrets(s).split(/\r?\n/).map(line => `> ${line}`).join('\n');

/**
 * A question's choices, as the agent gave them (N6): 2 to 4, each a label of one line, 1 to 60 characters, and an
 * optional line of one line up to 200; kept trimmed, in order. None given: no choices.
 * Neither holds a character reveal() writes out (the Audit's M1 on #753): the phone and the window show a choice
 * cleaned and Telegram shows such a character as nothing, while a choice taken goes into the owner's words, verified
 * by Tars, as its label is written. An emoji keeps its joiners and its variation selector.
 */
function choicesOf(input: unknown): { ok: true; options?: QuestionOption[] } | { ok: false; error: string } {
  if (input === undefined || input === null) return { ok: true };
  const refused = {
    ok: false as const,
    error: `options are ${MIN_OPTIONS} to ${MAX_OPTIONS} choices, each a label of one line, 1 to ${MAX_LABEL} characters, with an optional line of at most ${MAX_LINE}, and nothing in either that does not show.`,
  };
  const shows = (s: string) => hiddenRemoved(s) === s;
  if (!Array.isArray(input) || input.length < MIN_OPTIONS || input.length > MAX_OPTIONS) return refused;
  const options: QuestionOption[] = [];
  for (const choice of input) {
    if (!choice || typeof choice !== 'object') return refused;
    const { label, line } = choice as { label?: unknown; line?: unknown };
    if (typeof label !== 'string' || (line !== undefined && line !== null && typeof line !== 'string')) return refused;
    const name = label.trim();
    // One line: oneLine changes nothing but the ends of a text with no line end in it.
    if (!name || name.length > MAX_LABEL || oneLine(label) !== name || !shows(name)) return refused;
    const more = typeof line === 'string' ? line.trim() : '';
    if (more.length > MAX_LINE || (typeof line === 'string' && oneLine(line) !== more) || !shows(more)) return refused;
    options.push(more ? { label: name, line: more } : { label: name });
  }
  return { ok: true, options };
}

/** The question as the user reads it, within what Telegram takes: the context is cut first. */
function compose(q: Question): string {
  const asker = `Question from ${oneLine(q.agentName)}, project ${oneLine(path.basename(q.projectPath) || q.projectPath)}:`;
  const head = q.chat ? `${oneLine(q.chat.tag)}\n${asker}` : asker;
  const how = q.options?.length ? 'Reply to this message with a choice\'s number or your own words' : 'Reply to this message to answer';
  const tail = `${how}: your reply is typed into ${oneLine(q.agentName)}'s terminal. Open until ${clock(q.expiresAt)}.`;
  // The choices are the agent's text: numbered, quoted as the question is, under a line only Tars writes.
  const choices = q.options?.length
    ? ['Choices:', quoted(q.options.map((o, i) => `${i + 1}. ${o.label}${o.line ? `: ${o.line}` : ''}`).join('\n'))]
    : [];
  const body = [quoted(q.question), ...choices].join('\n');
  if (!q.context) return [head, body, '', tail].join('\n');
  const without = [head, body, 'Context:', '', tail].join('\n');
  let context = quoted(q.context);
  const room = TELEGRAM_MAX_UNITS - units(without) - 1;
  if (units(context) > room) {
    const cut = '\n> ...(cut)';
    while (context && units(context) + units(cut) > room) context = context.slice(0, Math.max(0, context.length - 64));
    context += cut;
  }
  return [head, body, 'Context:', context, '', tail].join('\n');
}

export type AskResult =
  | { ok: true; id: string; expiresAt: string; queued?: true; reason?: string }
  | { ok: false; status: number; error: string };

export async function askUser(
  input: { agentId: string; question: string; context?: string; options?: unknown },
  now: number = Date.now(),
): Promise<AskResult> {
  const agent = agents.get(input.agentId);
  if (!agent) return { ok: false, status: 404, error: 'The asking agent is not one Tars knows about.' };
  // The orchestrator's powers: its project's orchestrator, or a chat's runner (core/agent-role.ts).
  if (!hasOrchestratorPowers(agent)) {
    return { ok: false, status: 403, error: 'Only a project\'s orchestrator asks the user. Ask your orchestrator: it decides whether to ask them, and passes their answer on.' };
  }
  // Named once its project has several chats (GATE-2.0.0-BULLETS, 2).
  const chat = namedChatOf(agent);
  const question = input.question.trim();
  const context = input.context?.trim() || undefined;
  if (!question || question.length > MAX_QUESTION) return { ok: false, status: 400, error: `A question is 1 to ${MAX_QUESTION} characters.` };
  if (context && context.length > MAX_CONTEXT) return { ok: false, status: 400, error: `The context is at most ${MAX_CONTEXT} characters.` };
  const choices = choicesOf(input.options);
  if (!choices.ok) return { ok: false, status: 400, error: `The question was not asked: ${choices.error}` };

  expireUserQuestions(now);
  const list = load();
  const open = list.find(q => q.agentId === agent.id && q.state === 'open');
  if (open) {
    return {
      ok: false, status: 409,
      error: `You already have a question open for the user, until ${new Date(open.expiresAt).toISOString()}. Their answer will be typed into your terminal; ask again once it is answered or has expired.`,
    };
  }
  if (list.filter(q => q.askedAt > now - DAY_MS).length >= QUESTIONS_PER_DAY) {
    return { ok: false, status: 429, error: `The user has been asked ${QUESTIONS_PER_DAY} questions in the last 24 hours, the most Tars sends. Decide without them, or ask later.` };
  }

  const record: Question = {
    id: randomUUID(),
    agentId: agent.id,
    agentName: agent.name || agent.id,
    projectPath: agent.projectPath,
    question,
    context,
    ...(choices.options ? { options: choices.options } : {}),
    askedAt: now,
    expiresAt: now + QUESTION_LIFETIME_MS,
    state: 'open',
    ...(chat ? { chat: { id: chat.id, tag: chatTag(chat) } } : {}),
  };
  // Recorded before it is sent, so a second call from the same agent while
  // this one waits on Hermes is refused rather than sent too.
  save([...list, record], now);
  const sent = await relaySend({
    text: compose(record), kind: 'question', ref: `question:${record.id}`, projectPath: record.projectPath, expiresAt: record.expiresAt,
    ...(record.chat ? { chatId: record.chat.id } : {}),
    from: { agentId: record.agentId, name: record.agentName || record.agentId },
  }, now);
  if (sent.state === 'refused') {
    save(load().filter(q => q.id !== record.id), now);
    return { ok: false, status: 503, error: `The user cannot be asked: ${sent.reason}` };
  }
  const expiresAt = new Date(record.expiresAt).toISOString();
  return sent.state === 'queued'
    ? { ok: true, id: record.id, expiresAt, queued: true, reason: sent.reason }
    : { ok: true, id: record.id, expiresAt };
}

/** What an answer to a question came to, said back to whoever answered, on the channel they answered on. */
export type Answered =
  | { state: 'unknown'; why: string }
  | { state: 'closed' | 'refused' | 'undelivered'; question: Question; why: string }
  | { state: 'answered'; question: Question; heldBy?: 'dialog' | 'draft' };

/** The channels an answer comes on: the owner's Telegram, through the relay, or their paired phone (mobile/phone-acts.ts). */
type AnswerVia = Exclude<OwnerWordsVia, 'window'>;

/** A question marked answered whose answer did not go in: open again, read as it is now, so no other is lost. */
function reopen(id: string): void {
  save(load().map(x => (x.id === id && x.state === 'answered' ? { ...x, state: 'open' as const } : x)), Date.now());
}

/**
 * The owner's answer to a question, on whichever channel: their words, or one of its choices by its place (N6), typed
 * in as its number and label. One state, this file's (the Audit's S13): the question is marked answered before
 * anything is awaited, so a second answer, on either channel, finds it closed and goes nowhere; it is opened again if
 * the answer could not go in. Whoever answered is told on their own channel: the relay's answerQuestion below, the
 * phone's in mobile/phone-acts.ts.
 */
export async function answerUserQuestion(id: string, given: { text: string } | { choice: number }, via: AnswerVia, now: number): Promise<Answered> {
  expireUserQuestions(now);
  const list = load();
  const q = list.find(x => x.id === id);
  if (!q) return { state: 'unknown', why: 'That question is no longer one Tars keeps, so your reply reached nobody.' };
  if (q.state !== 'open') {
    return {
      state: 'closed', question: q, why: q.state === 'answered'
        ? `That question from ${q.agentName} is closed: it was already answered.`
        : `That question from ${q.agentName} is closed: it expired at ${clock(q.expiresAt)}, and ${q.agentName} was told there was no answer.`,
    };
  }
  let answer: string;
  // A choice is the asking agent's text, which the owner chose (the Audit's N3 on #753): its words say so.
  let about = 'an answer to a question';
  if ('choice' in given) {
    const chosen = q.options?.[given.choice];
    if (!chosen) {
      return { state: 'refused', question: q, why: q.options ? `That question has ${q.options.length} choices, from index 0.` : 'That question has no choices: answer it in words.' };
    }
    answer = `Choice ${given.choice + 1}: ${chosen.label}`;
    about = 'a choice among the question\'s';
  } else {
    answer = given.text.trim();
  }
  if (!answer) return { state: 'refused', question: q, why: 'Only a text reply is typed into the agent\'s terminal.' };
  // The owner's own words, for the project that asked: what its orchestrator may relay under Tars's mark (SECURITY.md §8).
  ownerWords.record({
    text: answer, via, projectPath: q.projectPath, ...(q.chat ? { chatId: q.chat.id } : {}),
    about, question: { text: q.question, by: q.agentName, at: q.askedAt },
  });
  const answered = list.map(x => (x.id === q.id ? { ...x, state: 'answered' as const } : x));
  const agent = agents.get(q.agentId);
  const terminal = agent?.ptyId ? ptyProcesses.get(agent.ptyId) : undefined;
  // A chat asked, and its runner sleeps: woken with the answer, within the chats' limit (PR F).
  const asleepChat = agent && agent.status === 'asleep' && !cliRunningIn(terminal) ? chatNameOf(agent) : undefined;
  if (asleepChat) {
    // Marked answered before the wake is awaited: an answer meanwhile finds it closed, and a question asked meanwhile
    // is not overwritten by a list read before the wait.
    save(answered, now);
    const { sendToChat } = await import('./chat-runners');
    const woken = await sendToChat(asleepChat.id, `Answer to the question you asked at ${twoZones(q.askedAt)}:\n${answer}`, { sender: { kind: 'user', via } });
    if ('error' in woken) {
      reopen(q.id);
      return { state: 'undelivered', question: q, why: `Not delivered: ${woken.reason} The question stays open until ${clock(q.expiresAt)}.` };
    }
    return { state: 'answered', question: q };
  }
  if (!agent || !cliRunningIn(terminal)) {
    return { state: 'undelivered', question: q, why: `Not delivered: ${q.agentName} has no session running. The question stays open until ${clock(q.expiresAt)}; reply again once it runs.` };
  }
  // Their answer alone, never the question: the agent wrote the question, and
  // typed back under the user's sender line it would be the user's words, newlines and a
  // look-alike sender line included (the Audit's gate of #231). The question
  // is named by the time it was asked.
  let heldForPerson = false;
  const outcome = writeProgrammaticInput(terminal!, `Answer to the question you asked at ${twoZones(q.askedAt)}:\n${answer}`, true, {
    agentId: agent.id,
    onHeld: () => { heldForPerson = true; },
    from: `the user via ${via}`,
    sender: { kind: 'user', via },
    // Held, then dropped because the CLI stopped meanwhile: the question is
    // open again, and the user is told.
    onDropped: () => {
      reopen(q.id);
      void tellUser(`Not delivered: ${q.agentName}'s session stopped before your answer could go in. The question stays open until ${clock(q.expiresAt)}; reply again once it runs.`, q.projectPath);
    },
  });
  if (outcome === 'refused') {
    return { state: 'undelivered', question: q, why: `Not delivered: ${q.agentName}'s terminal is not taking messages. The question stays open until ${clock(q.expiresAt)}.` };
  }
  save(answered, now);
  const heldBy = outcome !== 'held' ? undefined
    : dialogShown(agent, terminal) ? 'dialog' as const : heldForPerson ? 'draft' as const : undefined;
  return { state: 'answered', question: q, ...(heldBy ? { heldBy } : {}) };
}

/** The user's reply to a question, from the relay, which has checked it answers a message Tars sent. */
async function answerQuestion(reply: RelayReply, now: number): Promise<void> {
  const done = await answerUserQuestion(reply.refId, { text: reply.text }, 'Telegram', now);
  const said = done.state === 'answered' ? receiptFor(done.question.agentName, done.heldBy) : done.why;
  await tellUser(said, done.state === 'unknown' ? reply.projectPath : done.question.projectPath, now);
}

/**
 * Ends the questions whose time is up, and tells each agent: there was no answer, or the question never reached the
 * user. By the time it was asked, never by its words, which the agent wrote: typed back under Tars's line, they
 * would be Tars's (the gate of #231).
 */
export function expireUserQuestions(now: number = Date.now()): void {
  const list = load();
  const due = list.filter(q => q.state === 'open' && q.expiresAt <= now);
  if (due.length === 0) return;
  for (const q of due) {
    const agent = agents.get(q.agentId);
    const terminal = agent?.ptyId ? ptyProcesses.get(agent.ptyId) : undefined;
    if (agent && cliRunningIn(terminal)) {
      const words = relayWasSent(`question:${q.id}`)
        ? `The user did not answer your question asked at ${twoZones(q.askedAt)} within 4 hours. Carry on without their answer, or ask again.`
        : `Your question asked at ${twoZones(q.askedAt)} could not reach the user: Hermes did not take it within 4 hours. Carry on without their answer, or ask again.`;
      writeProgrammaticInput(terminal!, words, true, { agentId: agent.id, from: 'Tars', sender: { kind: 'tars' } });
    }
  }
  const ids = new Set(due.map(q => q.id));
  save(list.map(q => (ids.has(q.id) ? { ...q, state: 'expired' as const } : q)), now);
}

let sweep: NodeJS.Timeout | undefined;

/**
 * Takes the user's replies to questions from the relay, and checks for expired questions every minute, for as long as
 * Tars runs. `sweep: false` leaves the check to the caller (tests).
 */
export function startUserQuestions(opts: { sweep?: boolean } = {}): void {
  onRelayReply('question', answerQuestion);
  if (opts.sweep === false || sweep) return;
  sweep = setInterval(() => expireUserQuestions(), 60_000);
  sweep.unref?.();
}
