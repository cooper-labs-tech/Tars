import { agents } from '../../core/agent-manager';
import { hasOrchestratorPowers } from '../../core/agent-role';
import { chatNameOf } from '../../core/chat-inbox';
import type { AgentStatus } from '../../types';
import { agentInbox } from '../agent-inbox';
import { checkLessonText, normaliseLessonText } from '../lesson-text';
import type { LessonInput } from '../lessons';
import { ensureLessonsKey, lessonsStore, refuseLesson } from '../lessons-runtime';
import { ownerWords } from '../owner-words';
import type { RouteApp, RouteRequest } from './types';

/**
 * POST /api/lessons, what lesson_record calls (SECURITY.md §11).
 *
 * An agent records a rule it drew from a correction it received, with its own terminal's token, for its own project:
 * no scope is taken (a lesson reaches every project only by the owner's promote, in the window).
 * Before the store sees it, Tars proves the correction: a message Tars typed into this agent (its inbox) or the
 * owner's words addressed to its own chat (to its project, for the project's orchestrator); sent by the owner or by an
 * agent the owner named a corrector of the project, never the agent itself, Tars or a channel; within 24 hours; never
 * used for another lesson; and quoted, one sentence of 20 to 500 characters found in Tars's own copy, which is the
 * quote kept. What these prove is that a real correction reached the agent; the rule's words are still the agent's,
 * which is why the content rules, the project scope and the label it is given hold too.
 *
 * Every refusal is kept for the owner, and one that looks like steering tells him at once, once per agent per day.
 */

const DAY_MS = 24 * 3_600_000;
const QUOTE_MIN = 20;
const QUOTE_MAX = 500;

type Refusal = { status: number; code: string; error: string; rule?: string; lessonId?: string };
const no = (status: number, code: string, error: string, extra: Partial<Refusal> = {}): Refusal => ({ status, code, error, ...extra });

const fold = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();

/** The correction, as Tars holds it: who sent it, when it reached the caller, its text. */
interface Correction {
  text: string;
  deliveredAt: number;
  from: { kind: 'owner'; via: 'window' | 'Telegram' | 'terminal' } | { kind: 'agent'; id: string; name?: string } | { kind: 'none' };
  about?: string;
}

function correctionOf(ref: string, caller: AgentStatus): Correction | Refusal {
  const notYours = no(404, 'lesson_no_correction', 'No correction of that id reached you: cite a message from inbox_read, or the owner\'s words\' id, sent to you yourself.');
  if (ref.startsWith('in-')) {
    const e = agentInbox().get(ref);
    if (!e || e.to !== caller.id || e.state !== 'typed' || !e.typedAt) return notYours;
    const s = e.sender;
    const from: Correction['from'] = s.kind === 'agent' ? { kind: 'agent', id: s.id, name: s.name }
      // A relayed message is the relayer's correction, attributed to it: Tars cannot tell the relay was faithful.
      : s.kind === 'owner-relay' ? { kind: 'agent', id: s.by.id, name: s.by.name }
        // The owner's own reply on Telegram, to a question this agent asked (services/user-questions.ts).
        : s.kind === 'user' ? { kind: 'owner', via: s.via }
          : { kind: 'none' };
    return { text: e.text, deliveredAt: Date.parse(e.typedAt), from };
  }
  if (ref.startsWith('ow-')) {
    const w = ownerWords.get(ref);
    if (!w || w.projectPath !== caller.projectPath) return notYours;
    const chat = chatNameOf(caller)?.id;
    const projectLead = caller.role === 'orchestrator' && caller.kind !== 'chat';
    // Addressed to the caller itself: to its chat, or, for the project's orchestrator, to the project or to its own chat.
    const direct = projectLead ? (!w.chatId || w.chatId === chat) : (!!w.chatId && w.chatId === chat);
    if (!direct) return notYours;
    return { text: w.text, deliveredAt: w.at, from: { kind: 'owner', via: w.via }, ...(w.about ? { about: w.about } : {}) };
  }
  return notYours;
}

/** Tars's own copy of the quoted words, or why not. */
function quoteIn(message: string, quote: string): string | Refusal {
  const missing = no(422, 'lesson_no_quote', `Quote the corrector's words as they are in the message: one sentence, ${QUOTE_MIN} to ${QUOTE_MAX} characters.`);
  const n = normaliseLessonText(quote);
  if ('refusal' in n) return missing;
  const q = fold(n.text);
  if (q.length < QUOTE_MIN || q.length > QUOTE_MAX || /[.!?]\s+\S/.test(q)) return missing;
  const m = fold(message);
  const at = m.toLowerCase().indexOf(q.toLowerCase());
  return at < 0 ? missing : m.slice(at, at + q.length);
}

function check(req: RouteRequest): { input: LessonInput } | Refusal {
  const caller = req.callerAgentId ? agents.get(req.callerAgentId) : undefined;
  if (!caller || req.callerTerminal !== true || req.internal || req.hermes) {
    return no(403, 'lesson_not_yours', "An agent records its own lessons, with its own terminal's token.");
  }
  const body = req.body ?? {};
  if ('scope' in body) {
    return no(400, 'lesson_scope_is_the_owners', "A lesson you record is your project's: only the owner makes one apply to every project, from the window.");
  }
  const { lesson, correction, quote } = body as { lesson?: unknown; correction?: unknown; quote?: unknown };
  if (typeof lesson !== 'string' || typeof correction !== 'string' || typeof quote !== 'string') {
    return no(400, 'lesson_bad_request', 'lesson, correction and quote are each a string.');
  }
  const refuse = (r: Refusal, raw = lesson): Refusal => {
    refuseLesson({ agent: caller, code: r.code, rule: r.rule, detail: r.error, raw });
    return r;
  };

  // 1. Normalised first: every later check, and the store, see only this.
  const text = normaliseLessonText(lesson);
  if ('refusal' in text) return refuse(no(422, 'lesson_refused', `not_plain_ascii: ${text.refusal.detail}`, { rule: 'not_plain_ascii' }));
  // 2. A real correction of the caller, directly.
  const c = correctionOf(correction, caller);
  if ('code' in c) return refuse(c);
  // 3. From someone who may correct. While the correctors file cannot be read, no agent's correction is known to teach:
  // said so, and not as a stranger's correction, which would tell the owner an agent is being steered.
  if (c.from.kind === 'agent' && c.from.id !== caller.id && lessonsStore().correctorsLoadFailure()) {
    return refuse(no(503, 'lesson_unavailable', "Tars cannot read its list of correctors: no agent's correction teaches until the owner sees to it."));
  }
  const correctors = lessonsStore().correctorsOf(caller.projectPath);
  if (c.from.kind === 'none' || (c.from.kind === 'agent' && (c.from.id === caller.id || !correctors.includes(c.from.id)))) {
    return refuse(no(403, 'lesson_not_a_corrector', "Only the owner, or an agent the owner named a corrector of this project, teaches a lesson: not you, not Tars, not a channel."));
  }
  // 4. Fresh, and used once.
  if (Date.now() - c.deliveredAt > DAY_MS) return refuse(no(410, 'lesson_stale', 'That correction reached you more than 24 hours ago.'));
  const used = lessonsStore().drawnFrom(correction);
  if (used) return refuse(no(409, 'lesson_correction_used', 'A lesson was already drawn from that correction.', { lessonId: used }));
  // 5. The corrector's words, in Tars's copy.
  const q = quoteIn(c.text, quote);
  if (typeof q !== 'string') return refuse(q);
  // 6. What a lesson may say.
  const bad = checkLessonText(text.text, lessonsStore().names());
  if (bad) return refuse(no(422, 'lesson_refused', `${bad.rule}: ${bad.detail}`, { rule: bad.rule }));

  const corrector = c.from.kind === 'owner'
    ? { kind: 'owner' as const, via: c.from.via }
    : { kind: 'agent' as const, agentId: c.from.id, agentName: c.from.name || agents.get(c.from.id)?.name || c.from.id, via: 'message' };
  return {
    input: {
      text: text.text, projectPath: caller.projectPath, source: c.from.kind === 'owner' ? 'owner' : 'reviewer',
      learnedBy: { agentId: caller.id, agentName: caller.name ?? caller.id, role: hasOrchestratorPowers(caller) ? 'orchestrator' : 'worker' },
      correctedBy: corrector,
      correction: { ref: correction, quote: q, deliveredAt: new Date(c.deliveredAt).toISOString(), ...(c.about ? { about: c.about } : {}) },
    },
  };
}

const STATUS: Record<string, number> = { lesson_refused: 422, lesson_correction_used: 409, lesson_known: 409, lesson_limit: 429, lesson_unavailable: 503 };

export function registerLessonsRoutes(app: RouteApp): void {
  app.post('/api/lessons', async (req, sendJson) => {
    const checked = check(req);
    if ('code' in checked) {
      const { status, ...body } = checked;
      sendJson(body, status);
      return;
    }
    const caller = agents.get(req.callerAgentId!)!;
    // The first lesson ever recorded makes the key; the store refuses to keep one unsigned.
    if (!lessonsStore().keyed()) await ensureLessonsKey(true);
    const r = lessonsStore().record(checked.input);
    if (!r.ok) {
      if (r.code === 'lesson_refused' || r.code === 'lesson_correction_used') refuseLesson({ agent: caller, code: r.code, detail: r.detail, raw: checked.input.text });
      sendJson({ code: r.code, error: r.detail, ...(r.lessonId ? { lessonId: r.lessonId } : {}) }, STATUS[r.code] ?? 422);
      return;
    }
    sendJson({ ok: true, lesson: { id: r.lesson.id, text: r.lesson.text, scope: r.lesson.scope, source: r.lesson.source } });
  });
}
