import * as fs from 'fs';
import { privatePath } from '../constants';
import { writeSecretFileSync } from '../utils/secret-file';
import { lessonsStore } from './lessons-runtime';

/**
 * The default correctors (reports/self-learning/PLAN.md §12 Q2, the owner's answer and the Audit's binding of
 * 07/12): a project's Audit, QA and Design Reviewer teach its agents without the owner's confirmation.
 *
 * Bound on who set the name, never on a name read: create_agent and update_agent take a name from any caller, in
 * another project with allowCrossProject, and agents.json is in every agent's --add-dir. So a default is bound only
 *  - when the window names the agent (agent:create, which teams:deploy goes through, or agent:update changing its name
 *    to a reviewer's), in ipc-handlers.ts; and
 *  - once, by the version's migration at its first launch, for the agents named before it, when a name gave no power:
 *    main.ts runs it after the agents are loaded and before the API server starts, so nothing named over the API can
 *    be taken for an old name. Its record is the owner's notice, in each project's inbox thread.
 * An agent named so by an agent is only suggested, for the owner's "Make it a corrector". The owner's own acts hold
 * (lessons.ts bindDefaultCorrector): an agent he removed is never bound again, nor anything in a list he emptied.
 */

/** The migration's record: that it ran, and whom it bound in each project. In the private folder, never an agent's. */
export const DEFAULT_CORRECTORS_FILE = privatePath('lesson-default-correctors.json');

type Named = { id: string; name?: string; projectPath: string; kind?: string };
export interface BoundAgent { id: string; name: string }
export interface DefaultsBound { at: string; agents: BoundAgent[] }

/** "Audit" or "QA" as a whole word, or "Design Reviewer" as two, in any case: letters of any script make a word. */
export function isReviewerName(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const words = name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.some((w, i) => w === 'audit' || w === 'qa' || (w === 'design' && words[i + 1] === 'reviewer'));
}

/** A reviewer's name, on an agent that is not a chat's runner (its name is its chat's). */
const reviewer = (a: Named) => a.kind !== 'chat' && isReviewerName(a.name);

/**
 * The window named `agent` (created it: no previous name; or changed its name from `previousName`): bound when its new
 * name is a reviewer's. True when it is one of its project's correctors afterwards.
 */
export function bindOnWindowName(agent: Named, previousName: string | undefined): boolean {
  if (agent.name === previousName || !reviewer(agent)) return false;
  return lessonsStore().bindDefaultCorrector(agent.projectPath, agent.id);
}

/** The project's reviewers the owner has neither bound nor removed, for his click; none while the file cannot be read. */
export function suggestedCorrectors(projectPath: string, fleet: Iterable<Named>): string[] {
  const store = lessonsStore();
  if (store.correctorsLoadFailure()) return [];
  const decided = new Set([...store.correctorsOf(projectPath), ...store.removedOf(projectPath)]);
  return [...fleet].filter(a => a.projectPath === projectPath && reviewer(a) && !decided.has(a.id)).map(a => a.id);
}

/** Whether the migration ran: its record is there, or something is there Tars cannot tell is not (it fails closed). */
function migrated(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/**
 * Once, at the version's first launch: every reviewer of the fleet is bound to its project's correctors, and the
 * record of it written, which no later launch runs past. When the correctors file cannot be read, nothing is bound and
 * the migration still counts as run: the reviewers are then suggested, never bound by a later launch, when agents may
 * have taken names in between. A binding that cannot be saved is the same: said in the log, left out of the record,
 * the reviewer suggested, and the migration goes on. Nothing here throws: main.ts runs it before the window opens.
 */
export function migrateDefaultCorrectors(fleet: Iterable<Named>, opts: { file?: string; now?: number } = {}): { ran: boolean; bound: Record<string, BoundAgent[]> } {
  const file = opts.file ?? DEFAULT_CORRECTORS_FILE;
  if (migrated(file)) return { ran: false, bound: {} };
  const store = lessonsStore();
  const bound: Record<string, BoundAgent[]> = {};
  for (const a of fleet) {
    if (!reviewer(a) || store.correctorsOf(a.projectPath).includes(a.id)) continue;
    if (store.bindDefaultCorrector(a.projectPath, a.id)) (bound[a.projectPath] ??= []).push({ id: a.id, name: a.name as string });
  }
  const at = new Date(opts.now ?? Date.now()).toISOString();
  try {
    writeSecretFileSync(file, `${JSON.stringify({ version: 1, migratedAt: at, bound }, null, 2)}\n`);
  } catch (err) {
    console.warn(`[lessons] the default correctors' migration could not be recorded: ${(err as Error).message}`);
  }
  return { ran: true, bound };
}

/** What the migration bound in this project, for the owner's notice in its thread; undefined when it bound none. */
export function defaultsBoundIn(projectPath: string, file = DEFAULT_CORRECTORS_FILE): DefaultsBound | undefined {
  let record: unknown;
  try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
  if (typeof record !== 'object' || record === null) return undefined;
  const { migratedAt, bound } = record as { migratedAt?: unknown; bound?: unknown };
  if (typeof migratedAt !== 'string' || typeof bound !== 'object' || bound === null || !Object.hasOwn(bound, projectPath)) return undefined;
  const listed = (bound as Record<string, unknown>)[projectPath];
  const agents = (Array.isArray(listed) ? listed : [])
    .filter((a): a is BoundAgent => typeof a?.id === 'string' && typeof a?.name === 'string')
    .map(a => ({ id: a.id, name: a.name }));
  return agents.length ? { at: migratedAt, agents } : undefined;
}
