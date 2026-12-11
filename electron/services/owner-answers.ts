/**
 * The owner's answers to an orchestrator's AskUserQuestion, recorded as the owner's words (BAC-625, 2.0.8;
 * SECURITY.md §8, "Answers given in an orchestrator's terminal").
 *
 * Two sources, and one of them out of every agent's reach:
 * - the witness: keys the window typed into the agent's terminal while its CLI showed a dialog. writeHumanInput
 *   (core/pty-manager.ts) is the one path a person's keys take to an agent, from the renderer, which only the person
 *   at the machine drives; Tars's own messages never take it;
 * - the content: the transcript claude writes for the agent's current session, read by Tars at the path it computes
 *   itself, never a hook's body (posted with the agent's own token, which the model holds: SECURITY.md §3).
 *
 * Only keys typed while AskUserQuestion's own dialog shows count (its footer on the screen, no permission or other
 * wait beside it: askDialogOnly). The first Enter notes the transcript's size and inode; each Enter keeps the window
 * open ANSWER_WINDOW_MS more and keeps a copy of the screen as it was. When it closes, Tars records the answer only if
 * exactly one AskUserQuestion result was written after that offset, to a question asked before it and never answered
 * before, in the same session (sub-agents' entries aside), on the same file, never shorter; the dialog was seen gone
 * after the last Enter; each question answered, and each option chosen, was on one of those screens; and any other
 * words (an "Other" answer, a note) are words the window typed into that dialog. Anything else records nothing and
 * says why in the log (the Audit's M1 on #884 bound the answer to that question and to the owner's keys). What this
 * does not prove is in SECURITY.md §8: on one account, a program of the agent's can rewrite the file in place or draw
 * a dialog on the terminal, and an agent that drives the screen types as the window does.
 *
 * Claude's binary only (claude, and the API-key providers that run it): no other CLI's question tool was measured.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hasOrchestratorPowers } from '../core/agent-role';
import { getProvider } from '../providers';
import { encodeProjectDirName, transcriptPath, transcriptRoots } from '../utils/resume-session';
import type { OwnerWords } from './owner-words';

/** How long after the last dialog key the transcript is read: the CLI writes the answer within milliseconds of Enter. */
export const ANSWER_WINDOW_MS = 5_000;
/** How often the dialog is looked at during a window: the CLI takes it down as it writes the answer. */
export const DIALOG_SAMPLE_MS = 100;

/** What the watch needs to know of an agent. */
export interface AnswerAgent {
  id: string;
  name?: string;
  projectPath?: string;
  provider?: string;
  currentSessionId?: string;
  role?: string;
  kind?: string;
  /** The chat it runs, for a chat's runner (core/chat-inbox.ts chatNameOf). */
  chatId?: string;
}

export interface AnsweredQuestion {
  question: string;
  options: string[];
  /** The answer as the CLI wrote it: the option's label, the labels joined by commas, or the text typed. */
  answer: string;
  /** What the person wrote beside the answer, when anything. */
  notes?: string;
  /** When the question was asked, from the transcript's entry. */
  askedAt: number;
}

type Entry = Record<string, unknown>;
type Block = { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown; input?: unknown };
type AskInput = { questions?: Array<{ question?: unknown; options?: Array<{ label?: unknown }> }> };
type AskResult = { questions?: Array<{ question?: unknown }>; answers?: unknown; annotations?: unknown };

/** The whole lines of a text, each parsed, the unparsable dropped. */
function entriesOf(text: string): Entry[] {
  const out: Entry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object') out.push(entry as Entry);
    } catch {
      // a line Tars cannot read is not an answer
    }
  }
  return out;
}

function blocksOf(entry: Entry): Block[] {
  const content = (entry.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? content.filter((b): b is Block => !!b && typeof b === 'object') : [];
}

/** The AskUserQuestion calls of a session's entries, by id. */
function asksIn(entries: Entry[], sessionId: string): Array<{ id: string; entry: Entry; input: AskInput }> {
  const out: Array<{ id: string; entry: Entry; input: AskInput }> = [];
  for (const entry of entries) {
    if (entry.type !== 'assistant' || entry.sessionId !== sessionId || entry.isSidechain === true) continue;
    for (const b of blocksOf(entry)) {
      if (b.type === 'tool_use' && b.name === 'AskUserQuestion' && typeof b.id === 'string') {
        out.push({ id: b.id, entry, input: (b.input ?? {}) as AskInput });
      }
    }
  }
  return out;
}

/** The tool results of a session's entries: their call's id, and the structured result beside them. */
function resultsIn(entries: Entry[], sessionId: string): Array<{ id: string; result?: AskResult }> {
  const out: Array<{ id: string; result?: AskResult }> = [];
  for (const entry of entries) {
    if (entry.type !== 'user' || entry.sessionId !== sessionId || entry.isSidechain === true) continue;
    const result = entry.toolUseResult && typeof entry.toolUseResult === 'object' ? entry.toolUseResult as AskResult : undefined;
    for (const b of blocksOf(entry)) {
      if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') out.push({ id: b.tool_use_id, result });
    }
  }
  return out;
}

const hasAnswers = (r?: AskResult) => !!r && !!r.answers && typeof r.answers === 'object';
const questionTexts = (qs: Array<{ question?: unknown }> | undefined) => (Array.isArray(qs) ? qs.map(q => String(q?.question ?? '')) : []);

/**
 * The answers the transcript holds between the key and the window's end, or why none: `before` is what the file held
 * when the first dialog key came, `after` what was written since. Pure; what the watch below decides on.
 */
export function answersInTranscript(before: string, after: string, sessionId: string):
  { ok: true; answers: AnsweredQuestion[] } | { ok: false; why: string } {
  // A line the key's offset cut was finished after the key: it is the window's. A last line with no line break is
  // still being written: nobody's yet.
  const cut = before.lastIndexOf('\n') + 1;
  const written = before.slice(cut) + after;
  const whole = written.slice(0, written.lastIndexOf('\n') + 1);
  const earlier = entriesOf(before.slice(0, cut));
  const later = entriesOf(whole);

  const askedBefore = asksIn(earlier, sessionId);
  const askedAfter = asksIn(later, sessionId);
  const askIds = new Set([...askedBefore, ...askedAfter].map(a => a.id));
  // Every result that answers a question, or carries answers whatever it names: two of them is a forgery beside the
  // real one, and neither is taken.
  const answers = resultsIn(later, sessionId).filter(r => askIds.has(r.id) || hasAnswers(r.result));
  if (answers.length === 0) return { ok: false, why: 'no answer' };
  if (answers.length > 1) return { ok: false, why: `${answers.length} answers written in one window` };
  const [only] = answers;
  const asked = askedBefore.filter(a => a.id === only.id);
  if (asked.length !== 1) return { ok: false, why: 'the question was not asked once before the key' };
  if (askedAfter.some(a => a.id === only.id)) return { ok: false, why: 'the question was asked again after the key' };
  if (resultsIn(earlier, sessionId).some(r => r.id === only.id)) return { ok: false, why: 'the question was answered before the key' };
  if (!hasAnswers(only.result)) return { ok: false, why: 'no answer (declined)' };

  const ask = asked[0];
  const askedQuestions = Array.isArray(ask.input.questions) ? ask.input.questions : [];
  const asText = questionTexts(askedQuestions);
  if (JSON.stringify(questionTexts(only.result!.questions)) !== JSON.stringify(asText)) {
    return { ok: false, why: 'the answer names other questions than the ones asked' };
  }
  const given = only.result!.answers as Record<string, unknown>;
  const notesOf = (only.result!.annotations && typeof only.result!.annotations === 'object' ? only.result!.annotations : {}) as Record<string, { notes?: unknown }>;
  const askedAt = Date.parse(String(ask.entry.timestamp ?? ''));
  const out: AnsweredQuestion[] = [];
  for (const q of askedQuestions) {
    const question = String(q?.question ?? '');
    const answer = Object.hasOwn(given, question) ? given[question] : undefined;
    if (typeof answer !== 'string' || !answer.trim()) continue;
    const notes = notesOf[question]?.notes;
    out.push({
      question,
      options: Array.isArray(q?.options) ? q.options.map(o => String(o?.label ?? '')) : [],
      answer,
      ...(typeof notes === 'string' && notes.trim() ? { notes } : {}),
      askedAt: Number.isFinite(askedAt) ? askedAt : NaN,
    });
  }
  return out.length ? { ok: true, answers: out } : { ok: false, why: 'no answer (declined)' };
}

/** Whether Tars reads this agent's answers: an orchestrator's powers, a project, a session, claude's binary. */
function watched(agent: AnswerAgent | undefined): agent is AnswerAgent & { projectPath: string; currentSessionId: string } {
  if (!agent || !hasOrchestratorPowers(agent) || !agent.projectPath || !agent.currentSessionId) return false;
  try {
    return getProvider(agent.provider as never).binaryName === 'claude';
  } catch {
    return false;
  }
}

/**
 * The transcript of an agent's current session, as Tars computes it from the agent's own record: under the folder of
 * the Claude account it runs on (after the first), then under ~/.claude, for each spelling of its folders. Never a path
 * an agent gives. The first that exists, or undefined.
 */
export function transcriptFileOf(
  agent: { currentSessionId: string; projectPath?: string; worktreePath?: string },
  accountFolder: string | undefined,
  homeDir = os.homedir(),
): string | undefined {
  for (const root of transcriptRoots(agent.worktreePath, agent.projectPath)) {
    const files = [
      ...(accountFolder ? [path.join(accountFolder, 'projects', encodeProjectDirName(root), `${agent.currentSessionId}.jsonl`)] : []),
      transcriptPath(root, agent.currentSessionId, homeDir),
    ];
    const found = files.find(f => fs.existsSync(f));
    if (found) return found;
  }
  return undefined;
}

/** The question as the record keeps it: its text, then its options as the asker wrote them. */
function questionText(a: AnsweredQuestion): string {
  return a.options.length ? `${a.question} [options: ${a.options.join(' / ')}]` : a.question;
}

/**
 * Whether the dialog on screen is AskUserQuestion's and no other: its footer drawn (core/terminal-mirror.ts
 * askQuestionOnScreen), no wait the hook reported for anything but a question (a permission, a plan), and no
 * permission question held in Tars's window.
 */
export function askDialogOnly(seen: { askFooterOnScreen: boolean; hookWait?: 'question' | 'permission'; heldInTars?: boolean }): boolean {
  return seen.askFooterOnScreen && seen.hookWait !== 'permission' && !seen.heldInTars;
}

/**
 * The text a dialog key adds to what the window typed: printable characters, a paste's content, Backspace applied,
 * and each Enter kept as a boundary (\r), so what the owner sent is known field by field (the Audit's second reading
 * of #884).
 */
function typedInto(typed: string, data: string): string {
  const text = data
    .replace(/\x1b\[20[01]~/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1bO./g, '')
    .replace(/\x1b./g, '');
  let out = typed;
  for (const ch of text) {
    if (ch === '\x7f' || ch === '\b') out = out.slice(0, -1);
    else if (ch === '\r') out += '\r';
    else if (ch === '\n' || ch === '\t') out += ' ';
    else if (ch >= ' ') out += ch;
  }
  return out.length > TYPED_MAX ? out.slice(-TYPED_MAX) : out;
}
/** The most the window's typing kept for a dialog. */
const TYPED_MAX = 8_000;

/** Text compared as shown: claude wraps a long line where the terminal ends it, so spaces are not compared. */
const bare = (text: string) => text.replace(/\s+/g, '');
/** A long question may not fit the screen whole: its first 200 characters, spaces aside, are compared. */
const shownOn = (screens: string[], text: string) => {
  const wanted = bare(text).slice(0, 200);
  return wanted.length > 0 && screens.some(sc => bare(sc).includes(wanted));
};

/**
 * Why an answer is not bound to what the owner saw and typed, or null when it is. Free words (an "Other" answer, a
 * note) must EQUAL one thing the owner typed and sent with an Enter, spaces aside: contained in it was not enough, a
 * forger kept "release" out of "do not release yet" (the Audit's second reading of #884).
 */
function unbound(a: AnsweredQuestion, screens: string[], typed: string): string | null {
  if (!shownOn(screens, a.question)) return 'the question was never on the screen when the owner pressed Enter';
  const sent = new Set(typed.split('\r').map(bare).filter(Boolean));
  const pieces = a.options.includes(a.answer) ? [a.answer] : a.answer.split(', ');
  for (const piece of pieces.filter(p => a.options.includes(p))) {
    if (!shownOn(screens, piece)) return 'the option chosen was never on the screen';
  }
  // What is no option, as the CLI joined it: the words of an "Other", which may hold a comma of their own.
  const free = pieces.filter(p => !a.options.includes(p)).join(', ');
  if (free && !sent.has(bare(free))) return 'the answer is not words the owner typed and sent in the dialog';
  if (a.notes && !sent.has(bare(a.notes))) return 'the note is not words the owner typed and sent in the dialog';
  return null;
}

export function createOwnerAnswers(deps: {
  agentOf: (id: string) => AnswerAgent | undefined;
  /** The transcript of the agent's current session, as Tars computes it, or undefined when there is none. */
  transcriptOf: (agent: AnswerAgent & { currentSessionId: string }) => string | undefined;
  record: (words: Omit<OwnerWords, 'id' | 'at'>) => OwnerWords;
  /** Whether the agent's CLI shows a dialog now (core/agent-launch.ts dialogShown). */
  dialogShows: (agentId: string) => boolean;
  /** Whether that dialog is AskUserQuestion's and no other (askDialogOnly). */
  askDialogShows: (agentId: string) => boolean;
  /** The agent's screen as shown now (core/terminal-mirror.ts screenText). */
  screenText: (agentId: string) => string | undefined;
  log?: (line: string) => void;
  windowMs?: number;
}) {
  const log = deps.log ?? ((line: string) => console.log(line));
  const windowMs = deps.windowMs ?? ANSWER_WINDOW_MS;
  // Neither keeps Tars from quitting.
  const unref = <T>(timer: T): T => {
    (timer as { unref?: () => void }).unref?.();
    return timer;
  };
  type Watch = {
    file: string; ino: number; offset: number; sessionId: string;
    /** The dialog was seen gone since the last Enter: the CLI took the answer, rather than moving to the next part. */
    gone: boolean;
    /** The screen at each Enter: what the owner saw when they answered. */
    screens: string[];
    timer: ReturnType<typeof setTimeout>; sampler: ReturnType<typeof setInterval>;
  };
  const open = new Map<string, Watch>();
  /** What the window typed into each agent's AskUserQuestion dialog since its last window closed. */
  const typed = new Map<string, string>();

  function close(agentId: string): void {
    const watch = open.get(agentId);
    open.delete(agentId);
    if (!watch) return;
    clearInterval(watch.sampler);
    const keys = typed.get(agentId) ?? '';
    typed.delete(agentId);
    const agent = deps.agentOf(agentId);
    const who = agent?.name || agentId;
    const refuse = (why: string) => log(`[owner-answers] ${who}'s answer not recorded: ${why}`);
    if (!watched(agent) || agent.currentSessionId !== watch.sessionId) return refuse('its session changed');
    let data: Buffer;
    try {
      const fd = fs.openSync(watch.file, 'r');
      try {
        const st = fs.fstatSync(fd);
        if (st.ino !== watch.ino) return refuse('its transcript was replaced');
        if (st.size < watch.offset) return refuse('its transcript shrank');
        data = Buffer.alloc(st.size);
        let read = 0;
        while (read < st.size) {
          const n = fs.readSync(fd, data, read, st.size - read, read);
          if (n <= 0) break;
          read += n;
        }
        data = data.subarray(0, read);
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      return refuse(`its transcript could not be read (${(err as Error).message})`);
    }
    const found = answersInTranscript(data.subarray(0, watch.offset).toString('utf-8'), data.subarray(watch.offset).toString('utf-8'), watch.sessionId);
    if (!found.ok) {
      if (found.why !== 'no answer') refuse(found.why);
      return;
    }
    // After the Enter that answers, the dialog is gone; after one that moves to the next part of a question, it still
    // shows, and an answer written meanwhile is not the owner's.
    if (!watch.gone) return refuse('the dialog still showed after the last Enter');
    for (const a of found.answers) {
      const why = unbound(a, watch.screens, keys);
      if (why) return refuse(why);
    }
    for (const a of found.answers) {
      deps.record({
        text: a.notes ? `${a.answer}\nNotes: ${a.notes}` : a.answer,
        via: 'terminal',
        projectPath: agent.projectPath,
        ...(agent.chatId ? { chatId: agent.chatId } : {}),
        about: "an answer to a question asked in the agent's terminal",
        question: { text: questionText(a), by: who, at: a.askedAt },
      });
    }
    log(`[owner-answers] recorded ${found.answers.length} answer${found.answers.length === 1 ? '' : 's'} given in ${who}'s terminal`);
  }

  return {
    /**
     * Keys the window typed into this agent's terminal while its CLI showed a dialog (core/pty-manager.ts). Only an
     * Enter, which answers AskUserQuestion's dialog ("Enter to select"), opens or keeps open a window: a key that
     * only moves the selection gives a forger the time the owner spends thinking.
     */
    dialogKeys(agentId: string, data: string): void {
      let ask = false;
      try {
        ask = deps.askDialogShows(agentId);
      } catch {
        ask = false;
      }
      // A permission's, a plan's or a held message's dialog: nothing the owner types there answers a question.
      if (!ask) return;
      typed.set(agentId, typedInto(typed.get(agentId) ?? '', data));
      if (!data.includes('\r')) return;
      let shown = '';
      try {
        shown = deps.screenText(agentId) ?? '';
      } catch {
        shown = '';
      }
      const watch = open.get(agentId);
      if (watch) {
        clearTimeout(watch.timer);
        watch.gone = false;
        watch.screens.push(shown);
        watch.timer = unref(setTimeout(() => close(agentId), windowMs));
        return;
      }
      const agent = deps.agentOf(agentId);
      if (!watched(agent)) return;
      const file = deps.transcriptOf(agent);
      if (!file) return;
      let st: fs.Stats;
      try {
        st = fs.statSync(file);
      } catch {
        return;
      }
      const opened: Watch = {
        file, ino: st.ino, offset: st.size, sessionId: agent.currentSessionId, gone: false, screens: [shown],
        timer: unref(setTimeout(() => close(agentId), windowMs)),
        sampler: unref(setInterval(() => {
          let shows = true;
          try {
            shows = deps.dialogShows(agentId);
          } catch {
            // unknown: not seen gone
          }
          if (!shows) opened.gone = true;
        }, DIALOG_SAMPLE_MS)),
      };
      open.set(agentId, opened);
    },
  };
}
