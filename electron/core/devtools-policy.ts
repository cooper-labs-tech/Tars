import { app, Menu, type MenuItemConstructorOptions } from 'electron';

/**
 * No Developer Tools in a shipped Tars (the Audit's sign-off of the design review's chapter 1, C5 on Q7). They are a
 * console with the whole `electronAPI` in reach: every secret the window may set, every agent it may start.
 *
 * - Off in a packaged build, in every window Tars creates (`webPreferences.devTools`), so no code path, shortcut or
 *   menu can open them; on in a development build (`npm run electron:dev`) and in the E2E suite, as before.
 * - The menu, Tars's own (the owner's decision of 11/12, "Le menu de Tars", frame 68-69b; `App menu · macOS (2.0.8)` in
 *   design/tars-redesign.pen), on macOS only: Tars (About, Settings... on Cmd+comma, Services, Hide, Hide Others, Show
 *   All, Quit), Edit, View (actual size, zoom, full screen), Window and Help. No Reload, Force Reload or Toggle
 *   Developer Tools where Developer Tools are off; a development build adds the three to View.
 * - Windows and Linux: no menu, in any build. The frame draws macOS's menu bar, which is the system's and sits outside
 *   the window; on Windows and Linux a menu is a bar inside the window, above the shell's 84 px header, which no frame
 *   draws. Its keys there are Ctrl keys, the terminals' own (Ctrl+W erases a word, Ctrl+R searches the history, Ctrl+-
 *   and Ctrl+Shift+I were Electron's default, measured on Windows, core/desktop-lifecycle.ts). And what it would offer
 *   is in the window already: Settings in the sidebar, Quit in the tray's menu and by closing the window, cut, copy,
 *   paste and select all in a text field by Chromium itself. Until 2.0.8 Linux had Electron's default menu, minus
 *   Developer Tools in a packaged build.
 * - DOROTHY_E2E_PACKAGED=1, read only with DOROTHY_E2E, gives a test build the packaged rule, so the E2E can see it
 *   (e2e/devtools-packaged.spec.ts). It can only turn them off.
 * Its failures: __tests__/electron/core/devtools-policy.test.ts.
 */

export function devToolsAllowed(opts: { isPackaged: boolean; env: NodeJS.ProcessEnv } = { isPackaged: app.isPackaged, env: process.env }): boolean {
  if (opts.isPackaged) return false;
  return !(opts.env.DOROTHY_E2E && opts.env.DOROTHY_E2E_PACKAGED === '1');
}

/** What the menu's own items do, given by main.ts. */
export interface AppMenuActions {
  /** Settings...: the main window, made again if it was closed, on its Settings page (window-manager.ts). */
  openSettings(): void;
  /** Help, Tars on GitHub: the repository's page, in the browser. */
  openRepository(): void;
  /** Help, Report an Issue: the repository's new issue page, in the browser. */
  reportIssue(): void;
}

const SEPARATOR: MenuItemConstructorOptions = { type: 'separator' };

/**
 * Tars's application menu for `platform`, or null where Tars sets none (Windows and Linux). `allowDevTools`: a
 * development build, whose View keeps Reload, Force Reload and Toggle Developer Tools.
 */
export function appMenuTemplate(platform: NodeJS.Platform, allowDevTools: boolean, actions: AppMenuActions): MenuItemConstructorOptions[] | null {
  if (platform !== 'darwin') return null;
  return [
    { label: 'Tars', submenu: [
      { role: 'about', label: 'About Tars' }, SEPARATOR,
      // Command, not CmdOrCtrl: the key is macOS's Cmd+comma, and this menu is macOS's alone.
      { id: 'settings', label: 'Settings…', accelerator: 'Command+,', click: () => actions.openSettings() }, SEPARATOR,
      { role: 'services', label: 'Services' }, SEPARATOR,
      { role: 'hide', label: 'Hide Tars' }, { role: 'hideOthers', label: 'Hide Others' }, { role: 'unhide', label: 'Show All' }, SEPARATOR,
      // The quit role: before-quit runs, and every terminal is ended (main.ts).
      { role: 'quit', label: 'Quit Tars' },
    ] },
    { label: 'Edit', submenu: [
      { role: 'undo' }, { role: 'redo' }, SEPARATOR,
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, SEPARATOR,
      { role: 'selectAll' },
    ] },
    { label: 'View', submenu: [
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, SEPARATOR,
      { role: 'togglefullscreen' },
      ...(allowDevTools ? [SEPARATOR, { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[] : []),
    ] },
    { label: 'Window', role: 'window', submenu: [
      { role: 'minimize' }, { role: 'zoom' }, SEPARATOR, { role: 'close' }, SEPARATOR, { role: 'front' },
    ] },
    { label: 'Help', role: 'help', submenu: [
      { label: 'Tars on GitHub', click: () => actions.openRepository() },
      { label: 'Report an Issue', click: () => actions.reportIssue() },
    ] },
  ];
}

/** The actions main.ts gave applyAppMenu. */
let given: AppMenuActions | null = null;

/** The menu this build sets for `platform`, with the actions main.ts gave (e2e/app-menu.spec.ts builds macOS's). */
export function appMenuFor(platform: NodeJS.Platform): MenuItemConstructorOptions[] | null {
  if (!given) return null;
  return appMenuTemplate(platform, devToolsAllowed(), given);
}

/** Sets Tars's menu on macOS, and none on Windows and Linux (main.ts, before the first window). */
export function applyAppMenu(actions: AppMenuActions, platform: NodeJS.Platform = process.platform): void {
  given = actions;
  const template = appMenuFor(platform);
  // null where Tars sets none: left unset, Electron's default would stay, Developer Tools and Ctrl+R included.
  Menu.setApplicationMenu(template ? Menu.buildFromTemplate(template) : null);
}
