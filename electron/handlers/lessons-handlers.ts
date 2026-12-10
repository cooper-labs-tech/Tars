import { ipcMain } from 'electron';
import { agents } from '../core/agent-manager';
import { lessonsStore } from '../services/lessons-runtime';
import { maskForWindow } from '../services/lesson-text';

/**
 * The owner's acts on the lessons, from the window only (SECURITY.md §11): every one an IPC,
 * none an API route, so no agent can promote, withdraw or name a corrector.
 *
 * - lessons:list: every lesson with its provenance and whether it verifies, the refusals (their text masked when they
 *   were kept), the projects' correctors.
 * - lessons:promote: a project lesson applies to every project, the only way one does.
 * - lessons:withdraw: no longer given; named as withdrawn in every session start for 30 days, and to every running
 *   agent that was given it, at once, by a note from Tars.
 * - lessons:correctors, lessons:correctors:set: the agents whose direct corrections teach in a project.
 */
export function registerLessonsHandlers(deps: { typeNote: (agentId: string, text: string) => boolean | Promise<boolean> }): void {
  ipcMain.handle('lessons:list', () => {
    const store = lessonsStore();
    const lessons = store.forOwner();
    const projects = new Set([...lessons.map(l => l.projectPath), ...[...agents.values()].map(a => a.projectPath)]);
    // Masked again with today's names: one put on the private list since a refusal was kept is masked too.
    const names = store.names();
    return {
      lessons,
      refusals: store.refusals().map(r => ({ ...r, text: maskForWindow(r.text, names), detail: maskForWindow(r.detail, names) })),
      correctors: Object.fromEntries([...projects].map(p => [p, store.correctorsOf(p)])),
      untrusted: lessons.filter(l => !l.trusted).length,
    };
  });

  ipcMain.handle('lessons:promote', (_e, id: unknown) => typeof id === 'string' && lessonsStore().promote(id));

  ipcMain.handle('lessons:withdraw', async (_e, id: unknown) => {
    if (typeof id !== 'string') return false;
    const store = lessonsStore();
    const lesson = store.list().find(l => l.id === id);
    if (!lesson) return false;
    // Who was given it: asked before it is withdrawn, of the same rule that gives it (correctors, scope).
    const given = [...agents.values()].filter(a => a.ptyId && store.forAgent({ id: a.id, projectPath: a.projectPath }).active.some(l => l.id === id));
    if (!store.withdraw(id)) return false;
    const note = `The lesson "${lesson.text}" was withdrawn by the owner: do not follow it.`;
    await Promise.all(given.map(a => deps.typeNote(a.id, note)));
    return true;
  });

  ipcMain.handle('lessons:correctors', (_e, projectPath: unknown) => (typeof projectPath === 'string' ? lessonsStore().correctorsOf(projectPath) : []));

  ipcMain.handle('lessons:correctors:set', (_e, projectPath: unknown, ids: unknown) => {
    if (typeof projectPath !== 'string' || !Array.isArray(ids)) return false;
    // Agents of that project only: a corrector teaches where it works.
    const ofProject = ids.filter((id): id is string => typeof id === 'string' && agents.get(id)?.projectPath === projectPath);
    lessonsStore().setCorrectors(projectPath, ofProject);
    return true;
  });
}
