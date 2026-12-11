import * as path from 'path';
import { app } from 'electron';
import { openArtifactStore, type ArtifactStore } from './store';

/**
 * The run's artifacts store, in `<userData>/artifacts` (§4.1 of the artifacts plan): not under ~/.tars, which every
 * agent is handed, and refused as a folder handed to an agent (main registers it with utils/handed-folder.ts before
 * any agent starts). macOS ~/Library/Application Support/Tars/artifacts, Windows %APPDATA%\Tars\artifacts, Linux
 * ~/.config/Tars/artifacts; a test run's --user-data-dir moves it with the rest.
 */
export function artifactsStoreDir(): string {
  return path.join(app.getPath('userData'), 'artifacts');
}

let store: ArtifactStore | null = null;

/** Opens the store once for the run: what a crash left (uploads, orphan blobs) is swept as it opens. */
export function startArtifactStore(): ArtifactStore {
  store ??= openArtifactStore(artifactsStoreDir());
  return store;
}

/** The open store, or null before it opened, after the quit, or when it could not be opened. */
export function artifactStore(): ArtifactStore | null {
  return store;
}

export function stopArtifactStore(): void {
  store?.close();
  store = null;
}

/** What the window is told when an artifact changes (artifacts:changed): published is its version 1. */
export interface ArtifactChange {
  id: string;
  version: number;
  what: 'published' | 'version';
}

const changeListeners = new Set<(change: ArtifactChange) => void>();

/** main.ts listens, and tells every window. */
export function onArtifactChanged(listener: (change: ArtifactChange) => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

export function artifactChanged(change: ArtifactChange): void {
  for (const listener of changeListeners) {
    try {
      listener(change);
    } catch (error) {
      console.error('[artifacts] a change listener failed:', error instanceof Error ? error.message : error);
    }
  }
}
