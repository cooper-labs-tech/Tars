import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The page the window opens on (window-manager.ts, launchUrl): Home, the owner's choice of 2026-12-06 for direction
 * B. `/` stays the Workspace. About twenty specs reach the Workspace with goto(DEV_URL + '/'), so the choice is made
 * where the window is created, never by a redirect in the renderer, which cannot tell a launch from a spec's goto.
 *
 * How it fails, written before the code:
 * 1. A packaged build opens on the Workspace (app://-/index.html), not on Home.
 * 2. A packaged build takes its first page from the environment: NODE_ENV=development, or a DOROTHY_DEV_URL.
 * 3. A development run with no DOROTHY_DEV_URL (unset or empty) opens on the Workspace of the default dev server,
 *    not on its Home.
 * 4. A DOROTHY_DEV_URL the build honours is not loaded as given: /home added to it, its path replaced, or one that
 *    happens to be the default dev server's own address sent to Home. The specs point it at their own dev server
 *    and usage-speed.bench at /usage.
 * 5. A DOROTHY_DEV_URL the build ignores (not loopback http) is loaded, or leaves the window on the Workspace
 *    instead of the page a run with none opens on.
 * 6. The dev server's address moves with the page: resolveDevUrl answers /home, and the tray panel, which adds
 *    /tray-panel to it, loads /home/tray-panel.
 *
 * And from the Audit's N2 on #779 (2026-12-06), older than it and made visible by it:
 * 7. A DOROTHY_DEV_URL with a path (a spec's /home, usage-speed.bench's /usage) puts the tray panel under that path,
 *    /home/tray-panel, instead of the dev server's own /tray-panel.
 */

const state = vi.hoisted(() => ({ isPackaged: true, loaded: [] as string[] }));
vi.mock('electron', () => {
  class FakeWindow {
    webContents = {
      on: vi.fn(), setWindowOpenHandler: vi.fn(), openDevTools: vi.fn(),
      session: { webRequest: { onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() }, setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
    };
    loadURL(url: string) { state.loaded.push(url); return Promise.resolve(); }
    on() { return this; }
    isDestroyed() { return false; }
    showInactive() {}
    setAlwaysOnTop() {}
  }
  return {
    app: { get isPackaged() { return state.isPackaged; }, getPath: () => '/tmp', getAppPath: () => '/tmp', on: vi.fn() },
    BrowserWindow: FakeWindow,
    Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
    screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }) },
    protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
    shell: { openExternal: vi.fn() },
    session: { defaultSession: { webRequest: { onBeforeRequest: vi.fn() } } },
    net: { fetch: vi.fn() },
  };
});

const KEYS = ['NODE_ENV', 'DOROTHY_DEV_URL', 'DOROTHY_E2E'] as const;
const envBefore = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
beforeEach(() => {
  state.loaded.length = 0;
  vi.resetModules();
  delete process.env.DOROTHY_DEV_URL;
  delete process.env.DOROTHY_E2E;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  for (const [k, v] of Object.entries(envBefore)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.restoreAllMocks();
});

/** What the real createWindow hands the window's first loadURL. */
async function windowOpensOn(devUrl?: string): Promise<string> {
  if (devUrl !== undefined) process.env.DOROTHY_DEV_URL = devUrl;
  const { createWindow } = await import('../../../electron/core/window-manager');
  createWindow();
  expect(state.loaded).toHaveLength(1);
  return state.loaded[0];
}

describe('the page the window opens on', () => {
  it('1. a packaged build opens on Home', async () => {
    state.isPackaged = true;
    expect(await windowOpensOn()).toBe('app://-/home/index.html');
  });

  it('2. a packaged build opens on Home whatever the environment says', async () => {
    state.isPackaged = true;
    process.env.NODE_ENV = 'development';
    expect(await windowOpensOn('http://localhost:3100')).toBe('app://-/home/index.html');
  });

  it('3. a development run with no DOROTHY_DEV_URL opens on the default dev server\'s Home', async () => {
    state.isPackaged = false;
    expect(await windowOpensOn()).toBe('http://localhost:3000/home');
    vi.resetModules();
    state.loaded.length = 0;
    expect(await windowOpensOn('')).toBe('http://localhost:3000/home');
  });

  it('4. a DOROTHY_DEV_URL the build honours is loaded as given', async () => {
    state.isPackaged = false;
    for (const given of ['http://localhost:3100', 'http://localhost:3100/usage', 'http://127.0.0.1:3100/', 'http://localhost:3000']) {
      vi.resetModules();
      state.loaded.length = 0;
      expect(await windowOpensOn(given)).toBe(given);
    }
  });

  it('5. a DOROTHY_DEV_URL the build ignores is not loaded, and the window opens on Home', async () => {
    state.isPackaged = false;
    for (const ignored of ['https://example.com', 'http://example.com:3000/home', 'file:///etc/passwd', 'not a url']) {
      vi.resetModules();
      state.loaded.length = 0;
      expect(await windowOpensOn(ignored)).toBe('http://localhost:3000/home');
    }
  });

  it('6. the dev server\'s address stays its origin: the tray panel still loads /tray-panel on it', async () => {
    state.isPackaged = false;
    const { resolveDevUrl } = await import('../../../electron/core/window-manager');
    expect(resolveDevUrl(undefined)).toBe('http://localhost:3000');
    const { createTrayPanel } = await import('../../../electron/core/tray-panel-manager');
    createTrayPanel();
    expect(state.loaded.at(-1)).toBe('http://localhost:3000/tray-panel');
  });

  it('7. a DOROTHY_DEV_URL with a path leaves the tray panel at its server\'s own /tray-panel', async () => {
    state.isPackaged = false;
    for (const [given, tray] of [
      ['http://localhost:3100/home', 'http://localhost:3100/tray-panel'],
      ['http://127.0.0.1:3100/usage/', 'http://127.0.0.1:3100/tray-panel'],
      ['http://localhost:3100/', 'http://localhost:3100/tray-panel'],
    ]) {
      vi.resetModules();
      process.env.DOROTHY_DEV_URL = given;
      const { createTrayPanel } = await import('../../../electron/core/tray-panel-manager');
      createTrayPanel();
      expect(state.loaded.at(-1)).toBe(tray);
    }
  });
});
