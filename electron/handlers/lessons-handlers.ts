import { ipcMain } from '../core/ipc';
import { agents } from '../core/agent-manager';
import { lessonsStore } from '../services/lessons-runtime';
import { defaultsBoundIn, suggestedCorrectors } from '../services/default-correctors';
import { maskForWindow } from '../services/lesson-text';

/**
 * The owner's acts on the lessons, from the window only (SECURITY.md §11): every one an IPC,
 * none an API route, so no agent can promote, withdraw or name a corrector.
 *
 * - lessons:list: every lesson with its provenance, whether it verifies and whether the rules still allow it, the
 *   refusals, every text of both masked with today's names, the projects' correctors; and why the lessons file could not be loaded, when it could not (by its
 *   copy's name, none of its content), the file read again first, which is the window's Retry.
 * - lessons:promote: a project lesson applies to every project, the only way one does.
 * - lessons:withdraw: no longer given; named as withdrawn in every session start for 30 days, and to every running
 *   agent that was given it, at once, by a note from Tars.
 * - lessons:correctors, lessons:correctors:set: the agents whose direct corrections teach in a project. A list naming
 *   an agent that is not one of the project is refused whole, and nothing changes (the window says "Not named").
 *   While the correctors file cannot be read, none is named and naming answers false: lessons:correctors and
 *   lessons:list say why (`loadFailure`, `correctorsLoadFailure`), by the copy's name, and read it again at each call.
 *   lessons:correctors also answers `suggested`: the project's agents whose name is a reviewer's (Audit, QA, Design
 *   Reviewer) that the owner has neither bound nor removed, which a name an agent gave leaves to his click
 *   (services/default-correctors.ts); none while the file cannot be read.
 * - lessons:thread: what the window shows in a project's inbox chat: the refusals the owner was told of at once, and the
 *   weekly summaries (services/lessons-runtime.ts). No agent receives them. With `defaultsBound` once the version's
 *   migration made some of the project's agents correctors: whom, and when, each with the owner's Remove.
 */
export function registerLessonsHandlers(deps: { typeNote: (agentId: string, text: string) => boolean | Promise<boolean> }): void {
  ipcMain.handle('lessons:list', () => {
    const store = lessonsStore();
    store.retryLoad();
    const failure = store.loadFailure();
    const lessons = store.forOwner();
    const projects = new Set([...lessons.map(l => l.projectPath), ...[...agents.values()].map(a => a.projectPath)]);
    // Masked again with today's names: one put on the private list since a lesson was accepted, or a refusal kept, is
    // masked too. Such a lesson says it is no longer given (`allowed: false`).
    const names = store.names();
    // A text missing or not a string (a file edited by hand, which the load lets through) shows empty, never throws.
    const mask = (text: unknown) => (typeof text === 'string' ? maskForWindow(text, names) : '');
    const correctorsFailure = store.correctorsLoadFailure();
    return {
      lessons: lessons.map(l => ({
        ...l, text: mask(l.text),
        correction: { ...l.correction, quote: mask(l.correction.quote), ...(l.correction.about !== undefined ? { about: mask(l.correction.about) } : {}) },
      })),
      refusals: store.refusals().map(r => ({ ...r, text: mask(r.text), detail: mask(r.detail) })),
      correctors: Object.fromEntries([...projects].map(p => [p, store.correctorsOf(p)])),
      untrusted: lessons.filter(l => !l.trusted).length,
      ...(failure ? { loadFailure: failure } : {}),
      ...(correctorsFailure ? { correctorsLoadFailure: correctorsFailure } : {}),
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

  ipcMain.handle('lessons:correctors', (_e, projectPath: unknown) => {
    if (typeof projectPath !== 'string') return { correctors: [], suggested: [] };
    const store = lessonsStore();
    const failure = store.correctorsLoadFailure();
    return {
      correctors: store.correctorsOf(projectPath),
      // Its reviewers an agent named, offered for the owner's click, never bound (services/default-correctors.ts).
      suggested: suggestedCorrectors(projectPath, agents.values()),
      ...(failure ? { loadFailure: failure } : {}),
    };
  });

  ipcMain.handle('lessons:thread', (_e, projectPath: unknown) => {
    if (typeof projectPath !== 'string') return { notices: [], summaries: [] };
    // The version's migration told the owner, once, whom it made a corrector here (services/default-correctors.ts).
    const defaultsBound = defaultsBoundIn(projectPath);
    return { ...lessonsStore().thread(projectPath), ...(defaultsBound ? { defaultsBound } : {}) };
  });

  ipcMain.handle('lessons:correctors:set', (_e, projectPath: unknown, ids: unknown) => {
    if (typeof projectPath !== 'string' || !Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string')) return false;
    const store = lessonsStore();
    // Agents of that project only: a corrector teaches where it works. One named before its agent left may stay or
    // go; any other id refuses the whole list, and nothing changes.
    const named = new Set(store.correctorsOf(projectPath));
    if (!ids.every(id => named.has(id) || agents.get(id)?.projectPath === projectPath)) return false;
    // False, and nothing written, while the correctors file cannot be read.
    return store.setCorrectors(projectPath, ids);
  });
}
