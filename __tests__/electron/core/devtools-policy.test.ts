import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import type { MenuItemConstructorOptions } from 'electron';

const set: unknown[] = [];
vi.mock('electron', () => ({
  app: { isPackaged: false },
  Menu: {
    setApplicationMenu: (menu: unknown) => { set.push(menu); },
    buildFromTemplate: (template: unknown) => ({ template }),
  },
}));

import { devToolsAllowed, appMenuTemplate, appMenuFor, applyAppMenu, type AppMenuActions } from '../../../electron/core/devtools-policy';

/**
 * No Developer Tools in a shipped Tars (the Audit's sign-off of the design review's chapter 1, C5 on Q7): on main,
 * Electron's default menu opens them in the packaged app (⌥⌘I on macOS, Ctrl+Shift+I on Linux, View, Toggle Developer
 * Tools), and nothing turns them off, so a console with the whole `electronAPI` in reach is one shortcut away.
 *
 * How it can fail, written before the code:
 * D1. A packaged build allows them (webPreferences.devTools true or unset), so any code path can open them.
 * D4. A development or test build loses them: `npm run electron:dev` opens them, the E2E suite keeps the rule it had.
 * D6. The test switch widens: DOROTHY_E2E_PACKAGED may only turn them off, and only with DOROTHY_E2E.
 * D7. A window Tars creates does not take the rule: every `new BrowserWindow(`, `new WebContentsView(` and
 *     `new BrowserView(` under electron/ passes `devTools: devToolsAllowed()` in its webPreferences. (The Audit's M1 on
 *     #861: D7 looked for BrowserWindow alone, so #854's artifacts view, a WebContentsView, escaped it.)
 *
 * Tars's menu (the owner's decision of 11/12, "Le menu de Tars", frame 68-69b of the chapter 1 board), written before
 * its code:
 * M1. macOS's menu is not the frame's: Tars, Edit, View, Window, Help, in that order; Tars's own items About Tars,
 *     Settings... on Cmd+comma, Services, Hide Tars, Hide Others, Show All, Quit Tars, with the frame's separators.
 * M2. A build without Developer Tools (packaged, or a test build under the packaged rule) has Reload, Force Reload or
 *     Toggle Developer Tools anywhere in its menu, or one of their shortcuts (Cmd+R, Shift+Cmd+R, Alt+Cmd+I).
 * M3. The macOS menu loses what people use: Edit's undo, redo, cut, copy, paste, paste and match style, delete and
 *     select all (a text field on macOS takes its shortcuts from the menu, so without Edit nothing can be pasted);
 *     View's actual size, zoom in, zoom out and full screen; Window's minimize, zoom, close and bring all to front;
 *     Quit as the quit role (before-quit runs, and every terminal is ended).
 * M4. Settings... does anything but open Settings through the action Tars gives, or sits on another key than
 *     Cmd+comma (Command+, and not CmdOrCtrl, which would bind Ctrl+comma where a menu exists).
 * M5. Help's two items open anything but the repository and its new issue page, through the actions Tars gives.
 * M6. A development build on macOS loses Reload, Force Reload or Toggle Developer Tools (`npm run electron:dev`).
 * M7. Windows or Linux gets a menu, in any build (the parity decision: none on either; Windows's has been none since
 *     core/desktop-lifecycle.ts).
 * M8. applyAppMenu leaves Electron's default menu where Tars sets none (it must set null, or the default comes back with
 *     its Developer Tools), or builds macOS's menu without the actions it was given.
 */

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? flatten(i.submenu as MenuItemConstructorOptions[]) : [])]);
}
const roles = (items: MenuItemConstructorOptions[]) => flatten(items).map((i) => String(i.role ?? '').toLowerCase());
const accelerators = (items: MenuItemConstructorOptions[]) => flatten(items).map((i) => String(i.accelerator ?? '').toLowerCase());
/** A menu as its words: a label, else its role, '-' for a separator. */
const words = (items: MenuItemConstructorOptions[]) => items.map((i) => (i.type === 'separator' ? '-' : String(i.label ?? i.role)));
const submenu = (items: MenuItemConstructorOptions[], label: string) =>
  (items.find((i) => i.label === label)?.submenu ?? []) as MenuItemConstructorOptions[];
const item = (items: MenuItemConstructorOptions[], label: string) => flatten(items).find((i) => i.label === label);

const calls: string[] = [];
const actions: AppMenuActions = {
  openSettings: () => calls.push('settings'),
  openRepository: () => calls.push('repository'),
  reportIssue: () => calls.push('issue'),
};
const click = (i: MenuItemConstructorOptions | undefined) => (i?.click as unknown as (() => void) | undefined)?.();

beforeEach(() => {
  calls.length = 0;
  set.length = 0;
});

describe('Developer Tools by build', () => {
  it('D1. a packaged build allows none', () => {
    expect(devToolsAllowed({ isPackaged: true, env: {} })).toBe(false);
  });
  it('D4. a development or test build keeps them', () => {
    expect(devToolsAllowed({ isPackaged: false, env: {} })).toBe(true);
    expect(devToolsAllowed({ isPackaged: false, env: { DOROTHY_E2E: '1' } })).toBe(true);
  });
  it('D6. the test switch only turns them off, and only in a test build', () => {
    expect(devToolsAllowed({ isPackaged: false, env: { DOROTHY_E2E: '1', DOROTHY_E2E_PACKAGED: '1' } })).toBe(false);
    expect(devToolsAllowed({ isPackaged: false, env: { DOROTHY_E2E_PACKAGED: '1' } })).toBe(true);
    expect(devToolsAllowed({ isPackaged: true, env: { DOROTHY_E2E: '1', DOROTHY_E2E_PACKAGED: '0' } })).toBe(false);
  });
});

describe("Tars's menu", () => {
  it('M1. macOS: the frame\'s five menus, and Tars\'s own items in its order', () => {
    const t = appMenuTemplate('darwin', false, actions)!;
    expect(t.map((m) => m.label)).toEqual(['Tars', 'Edit', 'View', 'Window', 'Help']);
    expect(words(submenu(t, 'Tars'))).toEqual(['About Tars', '-', 'Settings…', '-', 'Services', '-', 'Hide Tars', 'Hide Others', 'Show All', '-', 'Quit Tars']);
    expect(words(submenu(t, 'Help'))).toEqual(['Tars on GitHub', 'Report an Issue']);
  });

  for (const allow of [false, true]) {
    it(`M2, M6. macOS, ${allow ? 'a development build: Reload, Force Reload and Developer Tools are in View' : 'no Developer Tools: no Reload, no Force Reload, no Developer Tools, nor their keys'}`, () => {
      const t = appMenuTemplate('darwin', allow, actions)!;
      const devRoles = ['reload', 'forcereload', 'toggledevtools'];
      if (allow) {
        for (const role of devRoles) expect(roles(submenu(t, 'View')), role).toContain(role);
      } else {
        for (const role of devRoles) expect(roles(t), role).not.toContain(role);
        expect(accelerators(t).filter((a) => /(cmd|command|cmdorctrl)\+r$|shift\+(cmd|command|cmdorctrl)\+r|alt\+(cmd|command)\+i|ctrl\+shift\+i|f12/.test(a))).toEqual([]);
        expect(JSON.stringify(t)).not.toMatch(/devtools|reload/i);
      }
    });
  }

  it('M3. macOS: what people use is kept, each in its menu', () => {
    const t = appMenuTemplate('darwin', false, actions)!;
    expect(roles(submenu(t, 'Edit')).filter(Boolean)).toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteandmatchstyle', 'delete', 'selectall']);
    expect(roles(submenu(t, 'View')).filter(Boolean)).toEqual(['resetzoom', 'zoomin', 'zoomout', 'togglefullscreen']);
    expect(roles(submenu(t, 'Window')).filter(Boolean)).toEqual(['minimize', 'zoom', 'close', 'front']);
    expect(roles(submenu(t, 'Tars')).filter(Boolean)).toEqual(['about', 'services', 'hide', 'hideothers', 'unhide', 'quit']);
    expect(item(t, 'Quit Tars')?.role).toBe('quit');
  });

  it('M4. Settings... opens Settings through the action, on Cmd+comma', () => {
    const t = appMenuTemplate('darwin', false, actions)!;
    const settings = item(t, 'Settings…');
    expect(settings?.accelerator).toBe('Command+,');
    expect(settings?.role).toBeUndefined();
    click(settings);
    expect(calls).toEqual(['settings']);
  });

  it('M5. Help opens the repository and its new issue page through the actions', () => {
    const t = appMenuTemplate('darwin', false, actions)!;
    click(item(t, 'Tars on GitHub'));
    click(item(t, 'Report an Issue'));
    expect(calls).toEqual(['repository', 'issue']);
  });

  it('M7. Windows and Linux get no menu, in any build', () => {
    for (const platform of ['win32', 'linux'] as const) {
      for (const allow of [false, true]) expect(appMenuTemplate(platform, allow, actions), `${platform} ${allow}`).toBeNull();
    }
  });

  it('M8. applyAppMenu sets none on Windows and Linux, and macOS\'s menu with the actions it was given', () => {
    applyAppMenu(actions, 'linux');
    applyAppMenu(actions, 'win32');
    expect(set).toEqual([null, null]);
    applyAppMenu(actions, 'darwin');
    expect(set).toHaveLength(3);
    const built = (set[2] as { template: MenuItemConstructorOptions[] }).template;
    expect(built.map((m) => m.label)).toEqual(['Tars', 'Edit', 'View', 'Window', 'Help']);
    click(item(built, 'Settings…'));
    click(item(appMenuFor('darwin')!, 'Report an Issue'));
    expect(calls).toEqual(['settings', 'issue']);
    expect(appMenuFor('linux')).toBeNull();
  });
});

describe('D7. every window takes the rule', () => {
  it('each new BrowserWindow, WebContentsView and BrowserView under electron/ sets devTools from devToolsAllowed()', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'dist' || e.name === 'node_modules') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(path.resolve('electron'));
    const windows: Array<{ file: string; ok: boolean }> = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/new (BrowserWindow|WebContentsView|BrowserView)\(/g)) {
        const at = m.index ?? 0;
        // The options object of this call: up to its closing `});`.
        const body = src.slice(at, src.indexOf('});', at) + 3);
        windows.push({ file: `${path.relative(process.cwd(), file)} (${m[1]})`, ok: /webPreferences:\s*\{[^}]*devTools:\s*devToolsAllowed\(\)/s.test(body) });
      }
    }
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(windows.filter((w) => !w.ok)).toEqual([]);
  });
});
