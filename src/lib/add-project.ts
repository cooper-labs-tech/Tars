/**
 * Add a project from the sidebar (direction B, #759; frame `B · Home, a folder
 * refused`, design/modern-a.pen). The person picks a folder; Tars adds it, or
 * refuses it with a sentence written for them (fs:add-custom-project: "Folder
 * not found", a folder of credentials or of Tars's own). The sidebar says the
 * refusal under its brand row, and a Projects page already open hears that its
 * list changed, through PROJECTS_CHANGED, an event inside this window: no
 * channel to the main process.
 */

import { flat } from '@/lib/stop-line';

/** Heard by a Projects page already on screen, which then reads its list again. */
export const PROJECTS_CHANGED = 'tars:projects-changed';

/**
 * Asked of the sidebar by another Add a project (Home with no agent yet, the Projects page's "+ Project"): the sidebar runs its own, so a refusal
 * is said in the one place B draws it, under its brand row (`B · Home, a folder refused`).
 */
export const ADD_PROJECT_REQUEST = 'tars:add-project';

export type AddProjectOutcome =
  | { kind: 'cancelled' }
  | { kind: 'added'; path: string }
  | { kind: 'refused'; reason: string };

/** What main answers to an add or a remove of a project (`fs:add-custom-project`, `fs:remove-custom-project`). */
export type ProjectChangeAnswer = { success: boolean; error?: string } | undefined;
type Answer = ProjectChangeAnswer;

/**
 * Why main did not make a change to the projects, in its words on one line without their closing stop, so a caller
 * says "Not removed: <words>."; `fallback` when it gave none, or gave no answer at all (outside the desktop app, a call
 * that threw); null when the change was made. Every caller reads it: a refused remove that drops the card looks done.
 */
export function refusalWords(answer: Answer, fallback: string): string | null {
  if (answer?.success) return null;
  return flat(answer?.error).replace(/[.\s]+$/, '') || fallback;
}

/**
 * Moves the folders of the list the window once kept in localStorage into main's, one at a time, and answers those
 * main refused or could not be asked about, in order, to keep for another try: dropping them would lose them. Each
 * refusal goes to the console with main's words.
 */
export async function moveLegacyProjects<T extends { path?: string }>(
  legacy: T[],
  add: ((path: string) => Promise<Answer>) | undefined,
): Promise<T[]> {
  const kept: T[] = [];
  for (const project of legacy) {
    if (!project?.path) continue;
    let answer: Answer;
    try {
      answer = await add?.(project.path);
    } catch (err) {
      console.error(`Tars could not move ${project.path} into its list of projects:`, err);
      kept.push(project);
      continue;
    }
    const refused = refusalWords(answer, 'no answer');
    if (refused === null) continue;
    console.error(`Tars could not move ${project.path} into its list of projects: ${refused}.`);
    kept.push(project);
  }
  return kept;
}

/** Tars's own words, as a sentence. */
const sentence = (words: string) => (/[.!?]$/.test(words) ? words : `${words}.`);

const OUTSIDE_THE_APP = 'Adding a project takes the desktop app.';

export async function addProject(
  pick: () => Promise<string | null | undefined>,
  add: ((path: string) => Promise<Answer>) | undefined,
  target: EventTarget = window,
): Promise<AddProjectOutcome> {
  let chosen: string | null | undefined;
  try {
    chosen = await pick();
  } catch {
    // The dialog is the desktop app's: in a browser it throws.
    return { kind: 'refused', reason: OUTSIDE_THE_APP };
  }
  if (!chosen) return { kind: 'cancelled' };
  const path = chosen.replace(/\/+$/, '') || chosen;
  let answer: Answer;
  try {
    answer = await add?.(path);
  } catch (err) {
    return { kind: 'refused', reason: sentence(err instanceof Error && err.message ? err.message : 'Tars could not add it') };
  }
  if (!answer) return { kind: 'refused', reason: OUTSIDE_THE_APP };
  const refused = refusalWords(answer, 'Tars could not add it');
  if (refused !== null) return { kind: 'refused', reason: sentence(refused) };
  target.dispatchEvent(new Event(PROJECTS_CHANGED));
  return { kind: 'added', path };
}
