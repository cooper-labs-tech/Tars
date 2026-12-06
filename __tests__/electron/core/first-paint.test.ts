import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What a window paints before its page (platform/desktop-shell.ts LAUNCH_COLOURS).
 *
 * How it fails, written before the code (the Design Reviewer's gap 9, 2026-12-06):
 * 1. The main window paints a colour other than the page's own dark background
 *    until the page paints (#121212 against direction B's #0E0E0D): a dark-theme
 *    user sees one dark, then another. The window is shown at once, before its
 *    page, so this colour is on screen for the whole load.
 * 2. The tray panel the same.
 * 3. Windows: the caption buttons' first colours are not the dark theme's
 *    --bg-primary and --text-primary, which WindowsCaption sends once the page
 *    runs: the caption changes colour under the cursor.
 * 4. The colours are written down beside src/app/globals.css and drift from it:
 *    they are read from its `.dark` block here, so a token changed there turns
 *    this red.
 */

const state = vi.hoisted(() => ({ windows: [] as Array<Record<string, unknown>> }));
vi.mock('electron', () => {
  class FakeWindow {
    webContents = {
      on: vi.fn(), setWindowOpenHandler: vi.fn(), openDevTools: vi.fn(),
      session: { webRequest: { onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() }, setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
    };
    constructor(options: Record<string, unknown>) { state.windows.push(options); }
    loadURL() { return Promise.resolve(); }
    on() { return this; }
    isDestroyed() { return false; }
    showInactive() {}
    setAlwaysOnTop() {}
  }
  return {
    app: { isPackaged: true, getPath: () => '/tmp', getAppPath: () => '/tmp', on: vi.fn() },
    BrowserWindow: FakeWindow,
    Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
    screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }) },
    protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
    shell: { openExternal: vi.fn() },
    session: { defaultSession: { webRequest: { onBeforeRequest: vi.fn() } } },
    net: { fetch: vi.fn() },
  };
});

/** The `.dark` block's custom properties, as globals.css writes them. */
function darkTokens(): Record<string, string> {
  const css = readFileSync(join(__dirname, '../../../src/app/globals.css'), 'utf-8');
  const block = /^\.dark \{([\s\S]*?)^\}/m.exec(css);
  expect(block, 'a .dark block in globals.css').not.toBeNull();
  const tokens: Record<string, string> = {};
  for (const [, name, value] of block![1].matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) tokens[name] = value.trim();
  return tokens;
}

const dark = darkTokens();

beforeEach(() => {
  state.windows.length = 0;
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the colour a window paints before its page', () => {
  it('4. the dark theme paints one background and one text, read from globals.css', () => {
    expect(dark.background).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(dark['bg-primary']).toBe(dark.background);
    expect(dark['text-primary']).toBe(dark.foreground);
  });

  it('1. the main window paints the dark theme\'s background', async () => {
    const { createWindow } = await import('../../../electron/core/window-manager');
    createWindow();
    expect(state.windows).toHaveLength(1);
    expect(String(state.windows[0].backgroundColor).toLowerCase()).toBe(dark.background.toLowerCase());
  });

  it('2. the tray panel paints the dark theme\'s background', async () => {
    const { createTrayPanel } = await import('../../../electron/core/tray-panel-manager');
    createTrayPanel();
    expect(state.windows).toHaveLength(1);
    expect(String(state.windows[0].backgroundColor).toLowerCase()).toBe(dark.background.toLowerCase());
  });

  it('3. Windows: the caption buttons start in the dark theme\'s --bg-primary and --text-primary', async () => {
    const { titleBarOptions } = await import('../../../electron/platform/desktop-shell');
    const options = titleBarOptions('win32');
    expect(options.titleBarStyle).toBe('hidden');
    const overlay = (options as { titleBarOverlay: { color: string; symbolColor: string } }).titleBarOverlay;
    expect(overlay.color.toLowerCase()).toBe(dark['bg-primary'].toLowerCase());
    expect(overlay.symbolColor.toLowerCase()).toBe(dark['text-primary'].toLowerCase());
  });
});
