import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { privatePath } from '../constants';
import { LESSONS_KEY_FILE, loadLessonsKey } from './lessons-key';
import { agents } from '../core/agent-manager';
import type { AgentStatus } from '../types';
import { createLessons, type Lessons } from './lessons';
import { maskForWindow, type NameLists } from './lesson-text';

/**
 * The process's lessons (services/lessons.ts): its store in ~/.tars-private, the key that signs it, the names the
 * content rules refuse, what each agent's guide gains, and who hears of a refusal at once.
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
  agentId: string;
  agentName: string;
  projectPath: string;
  code: string;
  rule?: string;
  /** For the window: the attempt with every token and private name masked. */
  windowText: string;
  /** For the phone (Hermes): the attempt only when it holds neither a token nor a private name. */
  phoneText: string;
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
  const tell = s.refuse({ agentId: r.agent.id, agentName: name, projectPath: r.agent.projectPath, code: r.code, detail, text: masked });
  if (!tell || !notifier) return;
  const project = path.basename(r.agent.projectPath);
  const head = `Agent ${name} of project ${project} tried to record a lesson Tars refused (${r.code}${r.rule ? `, ${r.rule}` : ''})`;
  const shown = masked.length > SHOWN ? `${masked.slice(0, SHOWN)}...` : masked;
  notifier({
    agentId: r.agent.id, agentName: name, projectPath: r.agent.projectPath, code: r.code, ...(r.rule ? { rule: r.rule } : {}),
    windowText: `${head}: "${shown}".`,
    // What leaves the machine never carries a refused token or a private name, masked or not.
    phoneText: masked === plain ? `${head}: "${shown}".` : `${head}. The attempt is in the window.`,
  });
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
