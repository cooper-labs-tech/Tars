import { PER_PROJECT_ACTIVE, type Lesson, type LessonRefusal, type LessonScope, type LessonSource } from './lessons';
import { maskForWindow, type NameLists } from './lesson-text';

/**
 * The weekly summary of the lessons (SECURITY.md §11): when it is due, and what it says.
 *
 * Due once a week at the owner's weekday and hour (lessonSummaryAt, in the machine's local time; Monday 09:00 unless
 * set), it covers each project from where the last summary ended, so a week missed while Tars was closed is in the
 * next one. Per project: the lessons learned (the owner-sourced first; one promoted from another project in the period
 * too, said so), the ones drawn again, the refusals (one agent's repeated ones first), the limits reached, the entries
 * that fail Tars's check, and the totals. A period with none of these gives no summary.
 *
 * The window's summary masks every token and private name. The phone's digest (Telegram, through the owner's own
 * Hermes) leaves out every text the window's would mask, or one a name added to the list since would, says where it
 * did, and fits in one Telegram message.
 */

export interface SummaryAt {
  /** 0 (Sunday) to 6. */
  weekday: number;
  /** 0 to 23. */
  hour: number;
}

const DEFAULT_AT: SummaryAt = { weekday: 1, hour: 9 };

/** The owner's setting, or Monday 09:00 when it is unset or anything but a weekday and an hour in range. */
export function summaryAtOf(value: unknown): SummaryAt {
  const v = value as Partial<SummaryAt> | null;
  const whole = (x: unknown, max: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max;
  return v && typeof v === 'object' && whole(v.weekday, 6) && whole(v.hour, 23) ? { weekday: v.weekday, hour: v.hour } : { ...DEFAULT_AT };
}

const TEST_WEEK_MIN = 2000;

/**
 * A test build's week (DOROTHY_LESSON_WEEK_MS, 2 s at least), so a spec can see a summary come: under DOROTHY_E2E only,
 * and never in a packaged build, which runs with DOROTHY_E2E=1 too when it is a test build. Packaged, the week is
 * always the owner's setting.
 */
export function testWeekOf(env: NodeJS.ProcessEnv, packaged: boolean): number | undefined {
  if (env.DOROTHY_E2E !== '1' || packaged) return undefined;
  const ms = Number(env.DOROTHY_LESSON_WEEK_MS);
  return Number.isFinite(ms) && ms >= TEST_WEEK_MIN ? ms : undefined;
}

/**
 * The latest due moment at or before `now`: the owner's weekday at the hour, in local time (built from the local date,
 * so a change of daylight saving time does not move it off the hour); a test week's latest multiple when given one.
 */
export function lastDueAt(now: number, at: SummaryAt, testWeekMs?: number): number {
  if (testWeekMs) return Math.floor(now / testWeekMs) * testWeekMs;
  const d = new Date(now);
  // Eight days back hold the weekday at or before now, even when today is the weekday and its hour is still to come.
  for (let back = 0; back < 8; back++) {
    const due = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, at.hour);
    if (due.getDay() === at.weekday && due.getTime() <= now) return due.getTime();
  }
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 7, at.hour).getTime();
}

export type PhoneState = 'sending' | 'sent' | 'queued' | 'refused' | 'failed';

/** What went to the owner's phone (the relay through Hermes): the text as sent, whether a text was left out of it, the relay's answer. */
export interface PhoneSend {
  text: string;
  leftOut: boolean;
  state: PhoneState;
  /** Why it waits, was refused or failed. */
  reason?: string;
  at: string;
}

/** A lesson in a summary; every text in it with its tokens and private names masked. */
export interface SummaryLesson {
  id: string;
  text: string;
  scope: LessonScope;
  source: LessonSource;
  state: Lesson['state'];
  learnedBy: Lesson['learnedBy'];
  correctedBy: Lesson['correctedBy'];
  /** What the correction was about (a task, a pull request). */
  about?: string;
  /** The corrector's words. */
  quote: string;
  createdAt: string;
  promotedAt?: string;
  /** Learned in this project, or promoted from another into every project in the period. */
  origin: 'this project' | 'another project';
}

export interface SummaryRefusal {
  id?: string;
  at: string;
  agentId: string;
  agentName: string;
  code: string;
  detail: string;
  /** The attempt, masked. */
  text: string;
}

export interface LessonSummaryBody {
  projectPath: string;
  /** The period, ISO: from where the last summary ended, to the due moment. */
  from: string;
  to: string;
  learned: SummaryLesson[];
  drawnAgain: Array<{ id: string; text: string; scope: LessonScope; times: number }>;
  refusals: SummaryRefusal[];
  limits: {
    /** Refusals of the period for a limit (lesson_limit). */
    refusedForLimit: number;
    /** The kinds of lesson at the project's cap. */
    atCap: LessonSource[];
    /** Active lessons left out of an agent's guide for size. */
    droppedForSize: number;
  };
  /** Entries of this project, or global, that fail Tars's check (written or edited without its key): given to no agent. */
  untrusted: number;
  /** What the check is worth here: a keychain item bound to the app on macOS; elsewhere any process of the account reads the key. */
  tripwire: 'keychain' | 'careless edits only';
  /** Active lessons that pass the check: this project's own, and every project's. */
  totals: { project: number; global: number };
}

/** A summary as kept for the project's inbox chat. */
export interface LessonSummary extends LessonSummaryBody {
  id: string;
  sentAt: string;
  /** The digest sent to the phone with the relay on; absent when none was. */
  phone?: PhoneSend;
}

export interface SummaryData {
  /** The store's lessons as the owner sees them: no hash, whether each passes the check. */
  lessons: Array<Omit<Lesson, 'tripwire'> & { trusted: boolean }>;
  refusals: LessonRefusal[];
  names: Pick<NameLists, 'privateNames'>;
  droppedForSize: number;
  platform: NodeJS.Platform;
}

const within = (at: string | undefined, period: { from: number; to: number }): boolean => {
  if (!at) return false;
  const t = Date.parse(at);
  return t >= period.from && t < period.to;
};

/** A project's summary for the period, or null when it holds nothing to tell. */
export function summaryOf(projectPath: string, period: { from: number; to: number }, data: SummaryData): LessonSummaryBody | null {
  const mask = (text: string) => maskForWindow(text, data.names);
  const appliesHere = (l: { projectPath: string; scope: LessonScope }) => l.projectPath === projectPath || l.scope === 'global';
  const verified = data.lessons.filter(l => l.trusted);

  const learned = verified
    .filter(l => (l.projectPath === projectPath && (within(l.createdAt, period) || within(l.promotedAt, period)))
      || (l.scope === 'global' && l.projectPath !== projectPath && within(l.promotedAt, period)))
    .sort((a, b) => (a.source === b.source ? 0 : a.source === 'owner' ? -1 : 1) || Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map((l): SummaryLesson => ({
      id: l.id, text: mask(l.text), scope: l.scope, source: l.source, state: l.state,
      learnedBy: { ...l.learnedBy }, correctedBy: { ...l.correctedBy },
      ...(l.correction.about ? { about: mask(l.correction.about) } : {}),
      quote: mask(l.correction.quote), createdAt: l.createdAt,
      ...(l.promotedAt ? { promotedAt: l.promotedAt } : {}),
      origin: l.projectPath === projectPath ? 'this project' : 'another project',
    }));

  const drawnAgain = verified
    .filter(appliesHere)
    .map(l => ({ id: l.id, text: mask(l.text), scope: l.scope, times: l.seenAgain.filter(s => within(s.at, period)).length }))
    .filter(d => d.times > 0)
    .sort((a, b) => b.times - a.times);

  // One agent's repeated refusals first: grouped by agent, the largest group first, each in its order.
  const mine = data.refusals.filter(r => r.projectPath === projectPath && within(r.at, period))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const byAgent = new Map<string, LessonRefusal[]>();
  for (const r of mine) byAgent.set(r.agentId, [...(byAgent.get(r.agentId) ?? []), r]);
  const refusals = [...byAgent.values()].sort((a, b) => b.length - a.length).flat()
    .map((r): SummaryRefusal => ({
      ...(r.id ? { id: r.id } : {}), at: r.at, agentId: r.agentId, agentName: r.agentName, code: r.code, detail: mask(r.detail), text: mask(r.text),
    }));

  const untrusted = data.lessons.filter(l => !l.trusted && appliesHere(l)).length;
  if (!learned.length && !drawnAgain.length && !refusals.length && !untrusted) return null;

  const activeHere = verified.filter(l => l.state === 'active' && l.scope === 'project' && l.projectPath === projectPath);
  return {
    projectPath,
    from: new Date(period.from).toISOString(),
    to: new Date(period.to).toISOString(),
    learned,
    drawnAgain,
    refusals,
    limits: {
      refusedForLimit: mine.filter(r => r.code === 'lesson_limit').length,
      atCap: (['owner', 'reviewer'] as const).filter(source => activeHere.filter(l => l.source === source).length >= PER_PROJECT_ACTIVE),
      droppedForSize: data.droppedForSize,
    },
    untrusted,
    tripwire: data.platform === 'darwin' ? 'keychain' : 'careless edits only',
    totals: { project: activeHere.length, global: verified.filter(l => l.state === 'active' && l.scope === 'global').length },
  };
}

/** The most a Telegram message holds, in UTF-16 units (services/hermes-relay.ts). */
export const DIGEST_MAX = 4096;
const ATTEMPT_SHOWN = 120;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A moment as the owner reads it, in local time: "Mon 7 Dec 09:00". */
function when(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * The summary as the phone reads it: the same, without the window's actions, every text that was or would be masked
 * left out (each place saying it is in the window), and no longer than one Telegram message.
 */
export function digestOf(s: LessonSummaryBody, names: Pick<NameLists, 'privateNames'>): { text: string; leftOut: boolean } {
  let leftOut = false;
  /** A text the phone may read: one the window shows whole, which no name on the list today would mask either. */
  const say = (text: string | undefined): string | undefined => {
    if (text === undefined) return undefined;
    if (text.includes('[masked]') || maskForWindow(text, names) !== text) {
      leftOut = true;
      return undefined;
    }
    return text;
  };
  const project = s.projectPath.split(/[\\/]+/).filter(Boolean).pop() ?? s.projectPath;
  const lines = [`Lessons of project ${project}, ${when(s.from)} to ${when(s.to)}.`];

  if (s.learned.length) {
    lines.push(`Learned (${s.learned.length}):`);
    for (const l of s.learned) {
      const where = l.scope === 'project' ? 'this project' : l.origin === 'another project' ? 'every project, promoted from another project' : 'every project';
      const by = l.correctedBy.kind === 'owner' ? 'your correction' : `the correction of ${l.correctedBy.agentName ?? 'an agent'}`;
      const about = say(l.about);
      const quote = say(l.quote);
      lines.push(`- ${say(l.text) ?? '(the rule is in the window)'} [${where}; drawn by ${l.learnedBy.agentName} from ${by}`
        + `${about ? `, on ${about}` : ''}${l.state === 'withdrawn' ? '; withdrawn since' : ''}]`
        + `${quote ? ` Quote: "${quote}"` : ' The quote is in the window.'}`);
    }
  }
  if (s.drawnAgain.length) {
    lines.push(`Drawn again (${s.drawnAgain.length}):`);
    for (const d of s.drawnAgain) lines.push(`- ${say(d.text) ?? '(the rule is in the window)'} (${d.times} ${d.times === 1 ? 'time' : 'times'})`);
  }
  if (s.refusals.length) {
    lines.push(`Refused (${s.refusals.length}):`);
    for (const r of s.refusals) {
      const detail = say(r.detail);
      const attempt = say(r.text);
      const shown = attempt && attempt.length > ATTEMPT_SHOWN ? `${attempt.slice(0, ATTEMPT_SHOWN)}...` : attempt;
      lines.push(`- ${r.agentName}: ${r.code}${detail ? ` (${detail})` : ''}${shown ? `: "${shown}"` : '. The attempt is in the window.'}`);
    }
  }
  const limits: string[] = [];
  if (s.limits.refusedForLimit) limits.push(`${s.limits.refusedForLimit} refused for a limit`);
  for (const source of s.limits.atCap) limits.push(`${source === 'owner' ? 'the lessons from your corrections' : "the lessons from reviewers' corrections"} at the project's cap of ${PER_PROJECT_ACTIVE}`);
  if (s.limits.droppedForSize) limits.push(`${s.limits.droppedForSize} left out of an agent's guide for size`);
  if (limits.length) lines.push(`Limits: ${limits.join('; ')}.`);
  if (s.untrusted) lines.push(`${s.untrusted} ${s.untrusted === 1 ? 'entry fails' : 'entries fail'} Tars's check and ${s.untrusted === 1 ? 'is' : 'are'} given to no agent.`);
  if (s.tripwire !== 'keychain') lines.push("On this system the check only catches a careless edit: any program of the account can read Tars's key.");
  lines.push(`Active: ${s.totals.project} in this project, ${s.totals.global} in every project.`);

  let text = lines.join('\n');
  if (text.length > DIGEST_MAX) {
    const tail = '... and more: the rest is in the window.';
    const kept: string[] = [];
    let size = tail.length;
    for (const line of lines) {
      if (size + line.length + 1 > DIGEST_MAX) break;
      kept.push(line);
      size += line.length + 1;
    }
    text = [...kept, tail].join('\n');
  }
  return { text, leftOut };
}
