import { ipcMain } from '../core/ipc';
import { artifactStore } from '../services/artifacts';
import { artifactUrl } from '../services/artifacts/view-protocol';
import { ARTIFACT_KINDS, type ArtifactRecord } from '../services/artifacts/store';

/**
 * The window's artifacts channels (§9.2 of the artifacts plan, A1). Registered through core/ipc.ts, so they answer
 * the main window and the tray panel only. The window reads every artifact on the machine, across projects (the
 * gallery); a page is shown in the view (services/artifacts/view.ts), over the rectangle the window reports.
 *
 * Each channel answers { success: true, ... } or { success: false, error }, with a sentence the window shows as it
 * is; none throws.
 */

export interface Bounds { x: number; y: number; width: number; height: number }

/** What the channels ask of the view: services/artifacts/view.ts, or a stand-in in a test. */
export interface ArtifactViewControl {
  show(url: string, artifactId: string, bounds: Bounds): Promise<void>;
  setBounds(bounds: Bounds): void;
  /** Hides the view, and answers its last capture as a data URL for the placeholder, or null. */
  hide(): Promise<string | null>;
  zoom(factor: number): void;
}

const MAX_PAGE = 100;
const DEFAULT_PAGE = 50;
const NO_STORE = 'The artifacts store is not open in this run of Tars: its log says why.';

type Answer = Record<string, unknown> & { success: boolean };
const refuse = (error: string): Answer => ({ success: false, error });

function boundsOf(value: unknown): Bounds | null {
  if (!value || typeof value !== 'object') return null;
  const b = value as Record<string, unknown>;
  const whole = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return whole(b.x) && whole(b.y) && whole(b.width) && whole(b.height)
    ? { x: b.x as number, y: b.y as number, width: b.width as number, height: b.height as number }
    : null;
}

function guarded(run: (arg: unknown) => Answer | Promise<Answer>) {
  return async (_event: unknown, arg: unknown): Promise<Answer> => {
    try {
      return await run(arg);
    } catch (error) {
      console.error('[artifacts] a window call failed:', error instanceof Error ? error.message : error);
      return refuse('The artifacts could not be read: Tars\'s log says why.');
    }
  };
}

export function registerArtifactsHandlers(deps: { view: ArtifactViewControl }): void {
  ipcMain.handle('artifacts:list', guarded((arg) => {
    const store = artifactStore();
    if (!store) return refuse(NO_STORE);
    const q = (arg && typeof arg === 'object' ? arg : {}) as Record<string, unknown>;
    const limit = q.limit === undefined ? DEFAULT_PAGE : q.limit;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE) return refuse(`limit is a whole number from 1 to ${MAX_PAGE}.`);
    const sort = q.sort ?? 'updated';
    if (sort !== 'updated' && sort !== 'opened') return refuse('sort is updated or opened.');
    let offset = 0;
    if (q.cursor !== undefined && q.cursor !== null) {
      const m = typeof q.cursor === 'string' ? /^o:(\d{1,9})$/.exec(q.cursor) : null;
      if (!m) return refuse('That cursor is not one artifacts:list gave.');
      offset = Number(m[1]);
    }
    const query = typeof q.query === 'string' ? q.query.trim().toLowerCase() : '';
    let items: ArtifactRecord[] = store.list({
      projectPath: typeof q.projectPath === 'string' ? q.projectPath : undefined,
      publisherId: typeof q.agentId === 'string' ? q.agentId : undefined,
    });
    const kind = q.kind;
    if (typeof kind === 'string') items = items.filter(a => a.kind === kind && (ARTIFACT_KINDS as readonly string[]).includes(kind));
    if (typeof q.chatId === 'string') items = items.filter(a => a.chatId === q.chatId);
    if (query) items = items.filter(a => a.title.toLowerCase().includes(query));
    if (sort === 'opened') {
      items = [...items].sort((a, b) => (b.lastOpened ?? '').localeCompare(a.lastOpened ?? '') || b.updated.localeCompare(a.updated));
    }
    const page = items.slice(offset, offset + limit);
    return { success: true, items: page, next: offset + limit < items.length ? `o:${offset + limit}` : null };
  }));

  ipcMain.handle('artifacts:get', guarded((arg) => {
    const store = artifactStore();
    if (!store) return refuse(NO_STORE);
    const q = (arg && typeof arg === 'object' ? arg : {}) as Record<string, unknown>;
    const artifact = typeof q.id === 'string' ? store.get(q.id) : null;
    if (!artifact || artifact.deleted) return refuse('No such artifact.');
    const versions = store.history(artifact.id);
    const n = q.version === undefined ? artifact.head : q.version;
    const version = versions.find(v => v.version === n);
    if (!version) return refuse(`This artifact has no version ${String(n)}: its head is ${artifact.head}.`);
    if (q.open === true) store.markOpened(artifact.id);
    return { success: true, artifact: q.open === true ? store.get(artifact.id) : artifact, versions, version, files: store.versionFiles(artifact.id, version.version) };
  }));

  ipcMain.handle('artifacts:show', guarded(async (arg) => {
    const store = artifactStore();
    if (!store) return refuse(NO_STORE);
    const q = (arg && typeof arg === 'object' ? arg : {}) as Record<string, unknown>;
    const bounds = boundsOf(q.bounds);
    if (!bounds) return refuse('bounds are the view\'s x, y, width and height, in whole pixels.');
    const artifact = typeof q.id === 'string' ? store.get(q.id) : null;
    if (!artifact || artifact.deleted) return refuse('No such artifact.');
    if (artifact.kind !== 'page') return refuse('Only a page is shown in the view.');
    const version = store.history(artifact.id).find(v => v.version === q.version);
    if (!version) return refuse(`This artifact has no version ${String(q.version)}.`);
    await deps.view.show(artifactUrl(artifact.id, version.version, version.entry), artifact.id, bounds);
    return { success: true };
  }));

  ipcMain.handle('artifacts:setBounds', guarded((arg) => {
    const bounds = boundsOf(arg);
    if (!bounds) return refuse('bounds are the view\'s x, y, width and height, in whole pixels.');
    deps.view.setBounds(bounds);
    return { success: true };
  }));

  ipcMain.handle('artifacts:hide', guarded(async () => ({ success: true, capture: await deps.view.hide() })));

  ipcMain.handle('artifacts:zoom', guarded((arg) => {
    const factor = arg && typeof arg === 'object' ? (arg as { factor?: unknown }).factor : undefined;
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0.25 || factor > 5) return refuse('The zoom is a factor from 0.25 to 5.');
    deps.view.zoom(factor);
    return { success: true };
  }));
}
