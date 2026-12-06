import { dialog, type BrowserWindow } from 'electron';
import { agentsLoadFailure, retryAgentsLoad, type AgentsLoadFailure } from './agent-manager';

/**
 * The owner told, on each load of the main window, that Tars could not read agents.json (agentsLoadFailure): one
 * dialog with the reason and where the copy is, Retry and Close. Retry reads the file again and, read, reloads the
 * window so every page lists the fleet; still unread, it asks again. Close leaves it: the pages that list agents say
 * it too, from agent:list's rejection. Nothing when the load did not fail.
 */
export function watchAgentsLoad(win: BrowserWindow): void {
  // One dialog at a time: a load while it is open (a reload after a crash, a dev reload) queues no second one.
  let asking = false;
  win.webContents.on('did-finish-load', () => {
    if (asking || !agentsLoadFailure()) return;
    asking = true;
    void ask(win)
      .catch((err) => console.warn('[agents] the dialog could not be shown:', err))
      .finally(() => { asking = false; });
  });
}

async function ask(win: BrowserWindow): Promise<void> {
  let failure = agentsLoadFailure();
  while (failure && !win.isDestroyed()) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'error',
      message: 'Tars could not read your agents',
      detail: detailOf(failure),
      buttons: ['Retry', 'Close'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return;
    failure = retryAgentsLoad();
    if (!failure && !win.isDestroyed()) win.webContents.reload();
  }
}

/** The reason as written, which starts with the file's own name (agents.json, never capitalised), then the copy. */
function detailOf(failure: AgentsLoadFailure): string {
  const copy = failure.copy ? ` A copy of it is kept at ${failure.copy}.` : '';
  return `${failure.reason}.${copy} Tars writes nothing over it until it can read it again.`;
}
