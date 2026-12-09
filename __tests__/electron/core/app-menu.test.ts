import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Tars's own application menu on macOS (core/app-menu.ts), in place of the one
 * Electron sets when an app sets none.
 *
 * How it fails, written before the code (the Design Reviewer's gap 9, 2026-12-06):
 * 1. macOS keeps Electron's default menu: View holds Reload, Force Reload and
 *    Toggle Developer Tools in a packaged build too, so Cmd+R reloads the
 *    window over every terminal and Cmd+Alt+I opens DevTools.
 * 2. A packaged build's menu holds reload, forceReload or toggleDevTools
 *    anywhere, or an item bound to their keys (Cmd+R, Cmd+Shift+R, Cmd+Alt+I).
 * 3. An unpackaged build lacks them: the dev loop reloads and inspects the
 *    renderer.
 * 4. Edit lacks a command a field needs: on macOS a field and a terminal copy,
 *    paste and undo only through the menu's key equivalents, so Cmd+C and
 *    Cmd+V do nothing without them.
 * 5. The app menu lacks About, Settings on Cmd+, , Hide, Hide Others or Quit,
 *    or Quit is not the quit role (the quit runs before-quit: save the fleet,
 *    end every terminal).
 * 6. Settings opens anything but the Settings page: a window showing a page
 *    is reloaded (losing the terminals' screens) instead of being told which
 *    page to open; a window still loading (just made again, or at the launch)
 *    is told while nothing listens yet, instead of loading the Settings page
 *    itself; or the dev build loads it off another server than the window's.
 * 7. View lacks zoom in, zoom out, actual size or full screen.
 * 8. Window loses what the default menu had: minimize (Cmd+M), zoom, close
 *    (Cmd+W, which on macOS leaves Tars and its agents running) and bring
 *    all to front.
 * 9. Help opens anything but its two web pages, or opens them other than
 *    through openExternalUrl's https guard.
 * 10. The menu is installed on anything but macOS: Windows has none
 *     (desktop-lifecycle.ts), and Linux's is #443's.
 */

const state = vi.hoisted(() => ({
  isPackaged: false,
  set: [] as unknown[],
  opened: [] as string[],
}));

vi.mock('electron', () => ({
  app: {
    getName: () => 'Tars',
    get isPackaged() { return state.isPackaged; },
  },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => ({ template }),
    setApplicationMenu: (menu: unknown) => { state.set.push(menu); },
  },
  shell: {
    openExternal: async (url: string) => { state.opened.push(url); },
  },
}));

beforeEach(() => {
  vi.resetModules();
  state.isPackaged = false;
  state.set = [];
  state.opened = [];
  delete process.env.DOROTHY_DEV_URL;
});

type Item = MenuItemConstructorOptions;

/** Every item of the menu, submenus included. */
function flat(items: Item[]): Item[] {
  return items.flatMap(item => [item, ...(Array.isArray(item.submenu) ? flat(item.submenu as Item[]) : [])]);
}

function submenuOf(template: Item[], label: string): Item[] {
  const top = template.find(item => item.label === label);
  expect(top, `a ${label} menu`).toBeDefined();
  return top!.submenu as Item[];
}

async function menu(opts: { packaged: boolean; openSettings?: () => void }) {
  state.isPackaged = opts.packaged;
  const { appMenuTemplate } = await import('../../../electron/core/app-menu');
  return appMenuTemplate({ appName: 'Tars', openSettings: opts.openSettings ?? (() => {}) });
}

const DEV_ROLES = ['reload', 'forcereload', 'toggledevtools'];
const DEV_KEYS = ['cmdorctrl+r', 'commandorcontrol+r', 'command+r', 'cmd+r', 'cmdorctrl+shift+r', 'commandorcontrol+shift+r',
  'command+shift+r', 'cmd+shift+r', 'cmdorctrl+alt+i', 'commandorcontrol+alt+i', 'command+alt+i', 'cmd+alt+i',
  'command+option+i', 'cmd+option+i', 'alt+cmdorctrl+i', 'alt+command+i'];

describe('the macOS application menu', () => {
  it('1, 10. on macOS Tars sets its own menu, and on Windows and Linux nothing', async () => {
    const { installAppMenu } = await import('../../../electron/core/app-menu');
    installAppMenu({ platform: 'win32', openSettings: () => {} });
    installAppMenu({ platform: 'linux', openSettings: () => {} });
    expect(state.set).toEqual([]);
    installAppMenu({ platform: 'darwin', openSettings: () => {} });
    expect(state.set).toHaveLength(1);
    const { template } = state.set[0] as { template: Item[] };
    expect(template.map(item => item.label)).toEqual(['Tars', 'Edit', 'View', 'Window', 'Help']);
  });

  it('2. a packaged build has no reload and no DevTools, by role or by key', async () => {
    const items = flat(await menu({ packaged: true }));
    expect(items.map(item => String(item.role ?? '').toLowerCase()).filter(role => DEV_ROLES.includes(role))).toEqual([]);
    expect(items.map(item => String(item.accelerator ?? '').toLowerCase()).filter(key => DEV_KEYS.includes(key))).toEqual([]);
  });

  it('1, 2. the menu installed on a packaged macOS build has no reload and no DevTools', async () => {
    state.isPackaged = true;
    const { installAppMenu } = await import('../../../electron/core/app-menu');
    installAppMenu({ platform: 'darwin', openSettings: () => {} });
    const { template } = state.set[0] as { template: Item[] };
    expect(flat(template).filter(item => DEV_ROLES.includes(String(item.role ?? '').toLowerCase()))).toEqual([]);
  });

  it('3. an unpackaged build reloads, force reloads and opens DevTools from View', async () => {
    const view = submenuOf(await menu({ packaged: false }), 'View');
    expect(view.map(item => String(item.role ?? '').toLowerCase()).filter(role => DEV_ROLES.includes(role)))
      .toEqual(['reload', 'forcereload', 'toggledevtools']);
  });

  it('4. Edit holds every command a field or a terminal needs', async () => {
    for (const packaged of [true, false]) {
      const edit = submenuOf(await menu({ packaged }), 'Edit');
      expect(edit.map(item => item.role).filter(Boolean))
        .toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll']);
    }
  });

  it('5. the app menu: About, Settings on Cmd+, , Hide, Hide Others, Show All and Quit, the quit role', async () => {
    const app = submenuOf(await menu({ packaged: true }), 'Tars');
    const named = app.filter(item => item.type !== 'separator');
    expect(named.map(item => item.role ?? item.label))
      .toEqual(['about', 'Settings…', 'services', 'hide', 'hideOthers', 'unhide', 'quit']);
    const settings = named.find(item => item.label === 'Settings…')!;
    expect(settings.accelerator).toBe('Command+,');
    expect(settings.id).toBe('settings');
  });

  it('5, 6. Settings calls what main.ts gives it, and nothing else does', async () => {
    const openSettings = vi.fn();
    const items = flat(await menu({ packaged: true, openSettings }));
    items.find(item => item.id === 'settings')!.click!(undefined as never, undefined as never, undefined as never);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('7. View zooms in, out and back, and goes full screen', async () => {
    for (const packaged of [true, false]) {
      const view = submenuOf(await menu({ packaged }), 'View');
      const roles = view.map(item => item.role).filter(role => role && !DEV_ROLES.includes(String(role).toLowerCase()));
      expect(roles).toEqual(['resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']);
    }
  });

  it('8. Window keeps minimize, zoom, close and bring all to front, as the window list menu', async () => {
    const template = await menu({ packaged: true });
    const window = template.find(item => item.label === 'Window')!;
    expect(window.role).toBe('window');
    expect((window.submenu as Item[]).map(item => item.role).filter(Boolean)).toEqual(['minimize', 'zoom', 'close', 'front']);
  });

  it('9. Help opens the repository and its new issue page through the https guard, and nothing else', async () => {
    const template = await menu({ packaged: true });
    const help = template.find(item => item.label === 'Help')!;
    expect(help.role).toBe('help');
    const items = (help.submenu as Item[]).filter(item => item.type !== 'separator');
    expect(items.map(item => item.label)).toEqual(['Tars on GitHub', 'Report an Issue']);
    for (const item of items) item.click!(undefined as never, undefined as never, undefined as never);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(state.opened).toEqual([
      'https://github.com/cooper-labs-tech/Tars',
      'https://github.com/cooper-labs-tech/Tars/issues/new',
    ]);
    // Through the guard, which is what the module names: never shell itself.
    const source = readFileSync(join(__dirname, '../../../electron/core/app-menu.ts'), 'utf-8');
    expect(source).toMatch(/openExternalUrl\(/);
    expect(source).not.toMatch(/\bshell\b/);
  });
});

describe('6. the page Settings opens', () => {
  function fakeWindow(loading: boolean) {
    const sent: unknown[][] = [];
    const loaded: string[] = [];
    return {
      sent, loaded,
      webContents: { isLoading: () => loading, send: (...args: unknown[]) => { sent.push(args); } },
      loadURL: async (url: string) => { loaded.push(url); },
    };
  }

  it('a window showing a page is told to open /settings, and is not reloaded', async () => {
    for (const packaged of [true, false]) {
      vi.resetModules();
      state.isPackaged = packaged;
      const { openPage } = await import('../../../electron/core/app-menu');
      const win = fakeWindow(false);
      openPage(win as never, '/settings');
      expect(win.sent).toEqual([['app:open-page', '/settings']]);
      expect(win.loaded).toEqual([]);
    }
  });

  it('a window still loading loads the Settings page itself, packaged off app://', async () => {
    state.isPackaged = true;
    const { openPage } = await import('../../../electron/core/app-menu');
    const win = fakeWindow(true);
    openPage(win as never, '/settings');
    expect(win.loaded).toEqual(['app://-/settings/index.html']);
    expect(win.sent).toEqual([]);
  });

  it('unpackaged, off the dev server the window uses, whatever page DOROTHY_DEV_URL names', async () => {
    for (const [given, want] of [
      [undefined, 'http://localhost:3000/settings'],
      ['http://localhost:3100/home', 'http://localhost:3100/settings'],
      ['https://example.com', 'http://localhost:3000/settings'],
    ] as const) {
      vi.resetModules();
      if (given) process.env.DOROTHY_DEV_URL = given; else delete process.env.DOROTHY_DEV_URL;
      const { openPage } = await import('../../../electron/core/app-menu');
      const win = fakeWindow(true);
      openPage(win as never, '/settings');
      expect(win.loaded).toEqual([want]);
    }
  });
});
