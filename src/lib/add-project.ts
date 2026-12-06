/**
 * Add a project from the sidebar (direction B, #759; frame `B · Home, a folder
 * refused`, design/modern-a.pen). The person picks a folder; Tars adds it, or
 * refuses it with a sentence written for them (fs:add-custom-project: "Folder
 * not found", a folder of credentials or of Tars's own). The sidebar says the
 * refusal under its brand row, and a Projects page already open hears that its
 * list changed, through PROJECTS_CHANGED, an event inside this window: no
 * channel to the main process.
 */

import { ipcReason } from '@/lib/ipc-error';

/** Heard by a Projects page already on screen, which then reads its list again. */
export const PROJECTS_CHANGED = 'tars:projects-changed';

/**
 * Asked of the sidebar by another Add a project (Home with no agent yet): the sidebar runs its own, so a refusal
 * is said in the one place B draws it, under its brand row (`B · Home, a folder refused`).
 */
export const ADD_PROJECT_REQUEST = 'tars:add-project';

export type AddProjectOutcome =
  | { kind: 'cancelled' }
  | { kind: 'added'; path: string }
  | { kind: 'refused'; reason: string };

type Answer = { success: boolean; error?: string } | undefined;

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
    // Main's own refusal, Electron's words taken off (ipcReason, #417's rule).
    return { kind: 'refused', reason: sentence(ipcReason(err, 'Tars could not add it')) };
  }
  if (!answer) return { kind: 'refused', reason: OUTSIDE_THE_APP };
  if (!answer.success) return { kind: 'refused', reason: sentence(ipcReason(answer.error, 'Tars could not add it')) };
  target.dispatchEvent(new Event(PROJECTS_CHANGED));
  return { kind: 'added', path };
}
