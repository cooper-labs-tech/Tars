import { app, Menu, type MenuItemConstructorOptions } from 'electron';

/**
 * No Developer Tools in a shipped Tars (the Audit's sign-off of the design review's chapter 1, C5 on Q7). They are a
 * console with the whole `electronAPI` in reach: every secret the window may set, every agent it may start.
 *
 * - Off in a packaged build, in every window Tars creates (`webPreferences.devTools`), so no code path, shortcut or
 *   menu can open them; on in a development build (`npm run electron:dev`) and in the E2E suite, as before.
 * - The menu: a packaged build on macOS and Linux gets Tars's own, Electron's default without Toggle Developer Tools
 *   (and its ⌥⌘I or Ctrl+Shift+I); a development build keeps Electron's default; Windows has none
 *   (core/desktop-lifecycle.ts).
 * - DOROTHY_E2E_PACKAGED=1, read only with DOROTHY_E2E, gives a test build the packaged rule, so the E2E can see it
 *   (e2e/devtools-packaged.spec.ts). It can only turn them off.
 * Its failures: __tests__/electron/core/devtools-policy.test.ts.
 */

export function devToolsAllowed(opts: { isPackaged: boolean; env: NodeJS.ProcessEnv } = { isPackaged: app.isPackaged, env: process.env }): boolean {
  if (opts.isPackaged) return false;
  return !(opts.env.DOROTHY_E2E && opts.env.DOROTHY_E2E_PACKAGED === '1');
}

const EDIT: MenuItemConstructorOptions[] = [
  { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
  { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'delete' }, { type: 'separator' },
  { role: 'selectAll' },
];

const VIEW: MenuItemConstructorOptions[] = [
  { role: 'reload' }, { role: 'forceReload' }, { type: 'separator' },
  { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
  { role: 'togglefullscreen' },
];

/** The application menu of a build without Developer Tools; null where Tars sets none of its own. */
export function appMenuTemplate(platform: NodeJS.Platform, allowDevTools: boolean): MenuItemConstructorOptions[] | null {
  if (platform === 'win32' || allowDevTools) return null;
  if (platform === 'darwin') {
    return [
      { label: 'Tars', submenu: [
        { role: 'about' }, { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ] },
      { label: 'File', submenu: [{ role: 'close' }] },
      { label: 'Edit', submenu: [...EDIT.slice(0, 6), { role: 'pasteAndMatchStyle' }, ...EDIT.slice(6)] },
      { label: 'View', submenu: VIEW },
      { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] },
    ];
  }
  return [
    { label: 'File', submenu: [{ role: 'quit' }] },
    { label: 'Edit', submenu: EDIT },
    { label: 'View', submenu: VIEW },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
  ];
}

/** Sets Tars's own menu where the build has no Developer Tools (main.ts, before the first window). */
export function applyAppMenu(platform: NodeJS.Platform = process.platform): void {
  const template = appMenuTemplate(platform, devToolsAllowed());
  if (template) Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
