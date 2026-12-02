import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A packaged Tars's windows open no DevTools (the Audit's I-4 on #729).
 *
 * Without `webPreferences.devTools`, a second Tars started with Chromium's `--auto-open-devtools-for-tabs` opens
 * DevTools in its own windows, which run code with the window's `electronAPI`. Every window Tars makes sets
 * `devTools: !app.isPackaged`: off in a packaged build, on in a development run.
 *
 * How it fails, written before the code:
 *  1. The main window of a packaged build allows DevTools (the option unset, or true).
 *  2. The tray panel of a packaged build allows DevTools.
 *  3. A development run's windows lose DevTools.
 *  4. A window is added somewhere in electron/ that this file does not open and check.
 */

const state = vi.hoisted(() => ({ isPackaged: true, made: [] as Array<{ webPreferences?: { devTools?: boolean } }> }));
vi.mock('electron', () => {
  const webContents = () => ({
    on: vi.fn(), once: vi.fn(), setWindowOpenHandler: vi.fn(), openDevTools: vi.fn(),
    session: { webRequest: { onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() }, setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
  });
  class FakeWindow {
    webContents = webContents();
    constructor(options: { webPreferences?: { devTools?: boolean } }) { state.made.push(options); }
    loadURL() { return Promise.resolve(); }
    loadFile() { return Promise.resolve(); }
    on() { return this; }
    once() { return this; }
    show() {}
    showInactive() {}
    isDestroyed() { return false; }
    setWindowButtonVisibility() {}
  }
  return {
    app: { get isPackaged() { return state.isPackaged; }, getPath: () => '/tmp', getAppPath: () => '/tmp', on: vi.fn(), dock: { hide: vi.fn() } },
    BrowserWindow: FakeWindow,
    Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })), setApplicationMenu: vi.fn() },
    nativeTheme: { on: vi.fn(), shouldUseDarkColors: true },
    screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }), getPrimaryDisplay: () => ({ workAreaSize: { width: 1600, height: 1000 } }) },
    protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
    shell: { openExternal: vi.fn() },
    session: { defaultSession: { webRequest: { onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() }, setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() } },
    net: { fetch: vi.fn() },
    ipcMain: { on: vi.fn(), handle: vi.fn() },
  };
});

beforeEach(() => { state.made.length = 0; vi.resetModules(); });

async function windowsMade(packaged: boolean): Promise<Array<boolean | undefined>> {
  state.isPackaged = packaged;
  const { createWindow } = await import('../../../electron/core/window-manager');
  const { createTrayPanel } = await import('../../../electron/core/tray-panel-manager');
  createWindow();
  createTrayPanel();
  return state.made.map(o => o.webPreferences?.devTools);
}

describe('DevTools in Tars\'s windows', () => {
  it('1 and 2. a packaged build\'s main window and tray panel allow none', async () => {
    expect(await windowsMade(true)).toEqual([false, false]);
  });

  it('3. a development run\'s windows keep them', async () => {
    expect(await windowsMade(false)).toEqual([true, true]);
  });

  it('4. every window electron/ makes is one this file opens', () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && e.name !== 'dist') walk(p);
        else if (e.isFile() && e.name.endsWith('.ts') && /new BrowserWindow\(/.test(fs.readFileSync(p, 'utf8'))) found.push(path.relative(path.join(__dirname, '../../..'), p));
      }
    };
    walk(path.join(__dirname, '../../../electron'));
    expect(found.sort()).toEqual(['electron/core/tray-panel-manager.ts', 'electron/core/window-manager.ts']);
  });
});
