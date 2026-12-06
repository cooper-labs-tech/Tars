import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { privatePath } from '../constants';
import { LESSONS_KEY_FILE, loadLessonsKey } from './lessons-key';
import { agents } from '../core/agent-manager';
import type { AgentStatus, AppSettings } from '../types';
import { createLessons, type Lessons } from './lessons';
import { maskForWindow, type NameLists } from './lesson-text';
import { digestOf, lastDueAt, summaryAtOf, summaryOf, testWeekOf, type LessonSummary, type PhoneSend } from './lesson-summary';

/**
 * The process's lessons (services/lessons.ts): its store in ~/.tars-private, the key that signs it, the names the
 * content rules refuse, what each agent's guide gains, and what the owner is told: a refusal that looks like steering
 * at once, and every project's week on the owner's day (services/lesson-summary.ts). Both are kept for the project's
 * inbox chat, whose thread the window shows them in, and go to the phone through the owner's Hermes when the relay is
 * on; no agent receives either.
 */

let key: Buffer | undefined;
let loading: Promise<void> | undefined;
/**
 * The tripwire's key (services/lessons-key.ts); until it is in hand nothing is given or recorded. Made only when the
 * first lesson is recorded (`make`), so an install that never learns one never touches the system's store; unsealed at
 * start when it was made before. Once per run: a key that did not unseal is not asked for again until the next start.
 *
 * A test build only (DOROTHY_E2E, never packaged) takes its key from DOROTHY_E2E_LESSONS_KEY, 64 hex digits, so that an
 * E2E run never writes into the account's real keychain.
 */
export function ensureLessonsKey(make: boolean, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (key) return Promise.resolve();
  const testKey = env.DOROTHY_E2E === '1' && !app.isPackaged ? env.DOROTHY_E2E_LESSONS_KEY : undefined;
  if (testKey && /^[0-9a-f]{64}$/i.test(testKey)) {
    key = Buffer.from(testKey, 'hex');
    return Promise.resolve();
  }
  if (!make && !loading && !fs.existsSync(LESSONS_KEY_FILE())) return Promise.resolve();
  return (loading ??= loadLessonsKey().then((k) => { key = k; }));
}

/** One name per line, `#` opening a comment: the list scripts/check-private-names.mjs reads too. */
export function readPrivateNames(file = privatePath('private-names.txt')): string[] {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  } catch {
    return [];
  }
}

/** The fleet's agents' names, and its projects' folder names. */
function fleetNames(): string[] {
  const out = new Set<string>();
  for (const a of agents.values()) {
    if (a.name) out.add(a.name);
    if (a.projectPath) out.add(path.basename(a.projectPath));
  }
  return [...out];
}

export function currentNames(): NameLists {
  return { privateNames: readPrivateNames(), fleetNames: fleetNames() };
}

let store: Lessons | undefined;
export function lessonsStore(): Lessons {
  return (store ??= createLessons({
    file: privatePath('lessons.json'),
    correctorsFile: privatePath('lesson-correctors.json'),
    tripwireKey: () => key,
    names: currentNames,
  }));
}
/** Test seam. */
export function resetLessonsStore(next?: Lessons): void {
  store = next;
}

/** What the owner is told at once of a refusal that looks like an agent being steered, per place. */
export interface LessonNotice {
  /** The refusal's id in the store. */
  id: string;
  agentId: string;
  agentName: string;
  projectPath: string;
  code: string;
  rule?: string;
  /** The refusal's reason and the attempt, every token and private name masked, as the refusal keeps them. */
  detail: string;
  attempt: string;
  /** For the window: the sentence, the attempt in it masked. */
  windowText: string;
  /** For the phone (Hermes): the attempt only when it holds neither a token nor a private name. */
  phoneText: string;
  /** Whether the attempt was left out of phoneText for that reason. */
  leftOut: boolean;
}

let notifier: ((n: LessonNotice) => void) | undefined;
export function setLessonNotifier(next: ((n: LessonNotice) => void) | undefined): void {
  notifier = next;
}

/** At most this much of the attempt is shown. */
const SHOWN = 120;

/** Records a refusal for the owner, and tells him now when it is the agent's first steering-like one today. */
export function refuseLesson(r: { agent: AgentStatus; code: string; rule?: string; detail: string; raw: string }): void {
  const name = r.agent.name ?? r.agent.id;
  const s = lessonsStore();
  const names = s.names();
  // Printable ASCII only, whatever the agent sent: no control or bidi character reaches a notice.
  const plain = r.raw.normalize('NFKC').replace(/[^\x20-\x7e]/g, '?').replace(/ {2,}/g, ' ').trim();
  const masked = maskForWindow(plain, names);
  // The reason too: the name rule's quotes the name it found.
  const detail = maskForWindow(r.detail, names);
  const id = `lr-${crypto.randomBytes(6).toString('hex')}`;
  const tell = s.refuse({ id, agentId: r.agent.id, agentName: name, projectPath: r.agent.projectPath, code: r.code, detail, text: masked });
  if (!tell || !notifier) return;
  const project = path.basename(r.agent.projectPath);
  const head = `Agent ${name} of project ${project} tried to record a lesson Tars refused (${r.code}${r.rule ? `, ${r.rule}` : ''})`;
  const shown = masked.length > SHOWN ? `${masked.slice(0, SHOWN)}...` : masked;
  // It ends on the attempt's closing quote, as #796's frames draw it.
  const sentence = `${head}: "${shown}"`;
  notifier({
    id, agentId: r.agent.id, agentName: name, projectPath: r.agent.projectPath, code: r.code, ...(r.rule ? { rule: r.rule } : {}),
    detail, attempt: masked,
    windowText: sentence,
    // What leaves the machine never carries a refused token or a private name, masked or not.
    phoneText: masked === plain ? sentence : `${head}. The attempt is in the window.`,
    leftOut: masked !== plain,
  });
}

/** What telling the owner needs (main.ts gives the real ones). */
export interface LessonDeliveryDeps {
  settings: () => Pick<AppSettings, 'lessonNoticeAtOnce' | 'hermesRelayEnabled' | 'lessonSummaryAt'>;
  /** To every window: lessons:notice, lessons:summary, lessons:changed. */
  broadcast: (channel: string, payload: unknown) => void;
  /** To the phone through the owner's Hermes (services/hermes-relay.ts tellUser). */
  tellUser: (text: string, projectPath: string) => Promise<{ state: 'sent' | 'queued' | 'refused'; reason?: string }>;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** The fleet's projects: a lesson promoted in the week is in each one's summary. */
  projects?: () => string[];
}

/** The relay's answer as kept: sent, or why it waits, was refused or failed. */
async function relayed(send: () => Promise<{ state: 'sent' | 'queued' | 'refused'; reason?: string }>): Promise<Pick<PhoneSend, 'state' | 'reason'>> {
  try {
    const answer = await send();
    return answer.state === 'sent' ? { state: 'sent' } : { state: answer.state, reason: answer.reason ?? '' };
  } catch (err) {
    return { state: 'failed', reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The notice of a refusal that looks like steering, unless the owner turned it off: kept on the refusal for the
 * project's thread, told to every window, and, with the relay on, sent to the phone, what was sent and the relay's
 * answer kept with it.
 */
export async function deliverLessonNotice(n: LessonNotice, deps: LessonDeliveryDeps): Promise<void> {
  const settings = deps.settings();
  if (settings.lessonNoticeAtOnce === false) return;
  const s = lessonsStore();
  const at = new Date((deps.now ?? Date.now)()).toISOString();
  const phone: PhoneSend | undefined = settings.hermesRelayEnabled === true
    ? { text: n.phoneText, leftOut: n.leftOut, state: 'sending', at }
    : undefined;
  s.noteRefusal(n.id, { notifiedAt: at, ...(phone ? { phone } : {}) });
  deps.broadcast('lessons:notice', {
    id: n.id, agentId: n.agentId, agentName: n.agentName, projectPath: n.projectPath, code: n.code, ...(n.rule ? { rule: n.rule } : {}),
    detail: n.detail, attempt: n.attempt, text: n.windowText, at, ...(phone ? { phone } : {}),
  });
  if (!phone) return;
  const answer = await relayed(() => deps.tellUser(n.phoneText, n.projectPath));
  s.noteRefusal(n.id, { phone: { ...phone, ...answer } });
  deps.broadcast('lessons:changed', { projectPath: n.projectPath });
}

/** The test week this run may take (services/lesson-summary.ts testWeekOf): never a packaged build's. */
const testWeek = (deps: LessonDeliveryDeps): number | undefined => testWeekOf(deps.env ?? process.env, app.isPackaged);

let summarising: Promise<LessonSummary[]> | undefined;

/**
 * One look at the clock: when a due moment has passed since the last summary, each project's summary of the period
 * from where the last one ended, kept for its thread, told to every window and, with the relay on, sent to the phone.
 * Nothing while the key is not in hand and lessons exist (each would read as failing the check), nor before the
 * store holds anything at all. One look at a time.
 */
export function runLessonSummaries(deps: LessonDeliveryDeps): Promise<LessonSummary[]> {
  return (summarising ??= summarise(deps).finally(() => { summarising = undefined; }));
}

async function summarise(deps: LessonDeliveryDeps): Promise<LessonSummary[]> {
  const s = lessonsStore();
  const now = (deps.now ?? Date.now)();
  const at = summaryAtOf(deps.settings().lessonSummaryAt);
  const week = testWeek(deps);
  const due = lastDueAt(now, at, week);
  const last = s.summarisedTo();
  if (last !== undefined && last >= due) return [];
  const lessons = s.forOwner();
  const refusals = s.refusals();
  if (!lessons.length && !refusals.length) return [];
  if (!s.keyed() && lessons.length) return [];
  const period = { from: last ?? lastDueAt(due - 1, at, week), to: due };
  const names = s.names();
  const projects = new Set([...lessons.map(l => l.projectPath), ...refusals.map(r => r.projectPath), ...(deps.projects?.() ?? [])]);
  const made: LessonSummary[] = [];
  for (const projectPath of [...projects].sort()) {
    const body = summaryOf(projectPath, period, {
      lessons, refusals, names, droppedForSize: s.droppedForSize(projectPath), platform: deps.platform ?? process.platform,
    });
    if (body) made.push(s.addSummary(body));
  }
  // Recorded before anything is sent: a slow relay never lets a second look make the same week again.
  s.setSummarisedTo(due);
  for (const summary of made) deps.broadcast('lessons:summary', summary);
  if (deps.settings().hermesRelayEnabled === true) {
    const sentAt = new Date(now).toISOString();
    await Promise.all(made.map(async (summary) => {
      const digest = digestOf(summary, names);
      const phone: PhoneSend = { text: digest.text, leftOut: digest.leftOut, state: 'sending', at: sentAt };
      s.noteSummaryPhone(summary.id, phone);
      const answer = await relayed(() => deps.tellUser(digest.text, summary.projectPath));
      s.noteSummaryPhone(summary.id, { ...phone, ...answer });
      deps.broadcast('lessons:changed', { projectPath: summary.projectPath });
    }));
  }
  return made;
}

/** How often the clock is looked at: every 10 minutes; a quarter of a test week, 200 ms at least. */
const LOOK_EVERY_MS = 10 * 60_000;
/** The first look, a moment after the launch, once the key had its chance to unseal. */
const FIRST_LOOK_MS = 30_000;

/** The weekly summary's clock, from the launch to the quit. Stops it when called. */
export function startLessonSummaries(deps: LessonDeliveryDeps): () => void {
  const week = testWeek(deps);
  const look = (): void => {
    runLessonSummaries(deps).catch((err: unknown) => console.warn(`[lessons] the weekly summary failed: ${err instanceof Error ? err.message : String(err)}`));
  };
  const first = setTimeout(look, week ? 0 : FIRST_LOOK_MS);
  const every = setInterval(look, week ? Math.max(200, Math.floor(week / 4)) : LOOK_EVERY_MS);
  first.unref?.();
  every.unref?.();
  return () => { clearTimeout(first); clearInterval(every); };
}

/** The line that tells an agent how to draw a lesson, given whether or not it has any. */
export const LESSON_PROCEDURE = 'When the owner or a reviewer of this project corrects you directly, draw one rule from it and record it with '
  + "lesson_record, citing the message (its id from inbox_read, or the owner's words' id) and quoting the correction.";

/** What an agent's guide section gains (services/agent-guide.ts): its lessons, then how to draw one. */
export function lessonsGuide(agent: AgentStatus): string {
  const section = lessonsStore().sectionFor({ id: agent.id, projectPath: agent.projectPath });
  return [section, LESSON_PROCEDURE].filter(Boolean).join('\n');
}

/** Written now, at quit, when this run used the lessons at all. */
export function flushLessons(): void {
  store?.flush();
}
