import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';
import { GITHUB_REPO } from '../constants';
import { openExternalUrl, OPENS_HTTPS } from '../utils/external-url';
import { isDevBuild, resolveDevUrl } from './window-manager';

/**
 * Tars's own application menu on macOS, in place of the one Electron sets when
 * an app sets none. That one held View's Reload, Force Reload and Toggle
 * Developer Tools in a shipped build too: Cmd+R reloaded the window over every
 * terminal. Here they are a dev build's only (isDevBuild: the build decides).
 *
 * Edit stays whole: on macOS a field and a terminal undo, cut, copy and paste
 * through the menu's key equivalents, and without them Cmd+C and Cmd+V do
 * nothing. Window keeps what the default had, Cmd+W included (on macOS a
 * closed window leaves Tars and its agents running; the dock makes it again).
 *
 * macOS only: Windows has no application menu (desktop-lifecycle.ts), and
 * Linux's is decided with its tray (#443).
 */

/** The channel that tells the window which page to open (preload: app.onOpenPage). */
export const OPEN_PAGE_CHANNEL = 'app:open-page';

const REPOSITORY_URL = `https://github.com/${GITHUB_REPO}`;
const NEW_ISSUE_URL = `${REPOSITORY_URL}/issues/new`;

export function appMenuTemplate(opts: { appName: string; openSettings: () => void }): MenuItemConstructorOptions[] {
  const devOnly: MenuItemConstructorOptions[] = isDevBuild()
    ? [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }]
    : [];
  return [
    {
      label: opts.appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { id: 'settings', label: 'Settings…', accelerator: 'Command+,', click: () => opts.openSettings() },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        ...devOnly,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      role: 'window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
    {
      label: 'Help',
      role: 'help',
      submenu: [
        { label: `${opts.appName} on GitHub`, click: () => { openExternalUrl(REPOSITORY_URL, OPENS_HTTPS, 'app menu'); } },
        { label: 'Report an Issue', click: () => { openExternalUrl(NEW_ISSUE_URL, OPENS_HTTPS, 'app menu'); } },
      ],
    },
  ];
}

/** Sets Tars's menu on macOS, once the app is ready; elsewhere does nothing. */
export function installAppMenu(opts: { platform?: NodeJS.Platform; openSettings: () => void }): void {
  if ((opts.platform ?? process.platform) !== 'darwin') return;
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate({ appName: app.getName(), openSettings: opts.openSettings })));
}

/**
 * Opens one of the app's pages in the window. A window showing a page is told
 * which (its own router opens it, so the terminals keep their screens); one
 * still loading, just made or at the launch, has nothing listening yet, and
 * loads the page itself, off the server the window uses.
 */
export function openPage(win: BrowserWindow, page: string): void {
  if (!win.webContents.isLoading()) {
    win.webContents.send(OPEN_PAGE_CHANNEL, page);
    return;
  }
  const url = isDevBuild() ? `${new URL(resolveDevUrl()).origin}${page}` : `app://-${page}/index.html`;
  void win.loadURL(url);
}
