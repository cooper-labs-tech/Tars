import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * No compiled-code cache in a packaged Tars (the Audit's M2 on #864 at 0cb65501c6). Node's compile cache
 * (core/compile-cache.ts, main.ts's second import, before the packaged guard) and Chromium's Code Cache for app://
 * (window-manager.ts, the codeCache privilege) both live in userData, which any process of the account writes, and
 * both are keyed by checks anyone can recompute: an entry planted there runs as Tars's main process, or in the window
 * that holds the whole electronAPI, at the next start, past the archive check and the manifest.
 *
 * How it can fail, written before the fix:
 * C1. A packaged build turns Node's compile cache on.
 * C2. A development build loses it (npm run electron:dev starts from it).
 * C3. The app:// scheme keeps the codeCache privilege in a packaged build (app:// is only served packaged).
 */

const enableCompileCache = vi.fn();
let isPackaged = false;

vi.mock('module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('module')>();
  return { ...actual, default: { ...actual, enableCompileCache }, enableCompileCache, flushCompileCache: vi.fn() };
});

const registered: Array<{ scheme: string; privileges: Record<string, unknown> }> = [];
vi.mock('electron', () => ({
  app: {
    get isPackaged() { return isPackaged; },
    getPath: () => '/tmp/userData',
    once: vi.fn(),
  },
  protocol: { registerSchemesAsPrivileged: (list: typeof registered) => { registered.push(...list); } },
}));

beforeEach(() => {
  vi.resetModules();
  enableCompileCache.mockClear();
  registered.length = 0;
});

describe('Node\'s compile cache', () => {
  it('C1. a packaged build does not turn it on', async () => {
    isPackaged = true;
    await import('../../../electron/core/compile-cache');
    expect(enableCompileCache).not.toHaveBeenCalled();
  });
  it('C2. a development build does, in userData', async () => {
    isPackaged = false;
    await import('../../../electron/core/compile-cache');
    expect(enableCompileCache).toHaveBeenCalledWith('/tmp/userData/compile-cache');
  });
});

describe('the window\'s code cache', () => {
  it('C3. app:// has no codeCache privilege in a packaged build', async () => {
    isPackaged = true;
    const { registerProtocolSchemes } = await import('../../../electron/core/window-manager');
    registerProtocolSchemes();
    const app = registered.find((r) => r.scheme === 'app');
    expect(app, 'app:// is registered').toBeTruthy();
    expect(app!.privileges.codeCache).toBeFalsy();
  });
});
