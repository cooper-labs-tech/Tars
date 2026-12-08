import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The IPC guard (electron/core/ipc.ts, M1 of the artifacts plan), in the real app. Every app channel answers the main
 * window and the tray panel only: the artifacts view is about to be the first renderer that runs an agent's code, and
 * an exploit of its process reaches the IPC pipe.
 *
 * Asserted:
 * 1. The main window calls an app channel (keepAwake:state) and gets its answer.
 * 2. A second window, made in the main process with the very same preload and on the very same page, calls the same
 *    channel and is refused: the call rejects, naming the channel. Its electronAPI is there; only the sender differs.
 * 3. Every listener and handler on Electron's own ipcMain, once the app has started, went through the guard (its
 *    mark), but the two Electron registers itself, named in ELECTRON_OWN; there are more than 200 handlers, so the
 *    check reads the real table. Error reports are on, against a stand-in DSN that answers nothing (the Audit's S-a
 *    on #854): the real Sentry SDK's renderer channels are in the table, its envelope channel guarded, and its one
 *    handle (feedback) gone.
 * 4. The main window still answers after the refusal, and the window shows no page error.
 * Red on main (58f2863b44): step 2 gets the state, and step 3 finds every handler unmarked.
 * The artefact: values.json (both windows' answers, the refusal, the counts of guarded and unguarded channels).
 * Reproduce: npx playwright test e2e/ipc-sender-guard.spec.ts
 */

/**
 * What Electron itself registers on its public ipcMain, outside any code of Tars or of node_modules (measured on
 * Electron 44.10, 2026-12-08): the sharedTexture module's release of a texture imported from the main process, by id
 * (Tars imports none), and the no-op 'error' listener that keeps a renderer sending on a channel named "error" from
 * throwing in main. Anything else unguarded fails the spec.
 */
const ELECTRON_OWN = { handlers: ['IMPORT_SHARED_TEXTURE_RELEASE_RENDERER_TO_MAIN'], listeners: ['error'] };

type Api = { electronAPI: { keepAwake: { state(): Promise<{ mode: string }> } } };

test('only the main window is answered on an app channel; another window with the same preload is refused', async () => {
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-ipc-guard-'));
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', errorReportsEnabled: true }));
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31526), DOROTHY_E2E: '1', DOROTHY_ERROR_REPORTS_DSN: 'http://e2e@127.0.0.1:9/1' },
  });
  const values: Record<string, unknown> = { home };
  const errors: string[] = [];
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI, undefined, { timeout: 60_000 });

    // 1. The main window is answered.
    const mainAnswer = await page.evaluate(() => (window as unknown as Api).electronAPI.keepAwake.state());
    values.mainAnswer = mainAnswer;
    expect(mainAnswer).toHaveProperty('mode');

    // 2. Another window, same preload, same page: refused.
    const preload = path.resolve('electron/dist/preload.js');
    const stranger = await app.evaluate(async ({ BrowserWindow }, { preload, url }) => {
      const win = new BrowserWindow({ show: false, webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true } });
      try {
        await win.loadURL(url);
        return await win.webContents.executeJavaScript(`(async () => {
          const api = window.electronAPI;
          if (!api) return { bridge: false };
          try { return { bridge: true, answer: await api.keepAwake.state() }; }
          catch (error) { return { bridge: true, refused: String(error && error.message) }; }
        })()`);
      } finally {
        win.destroy();
      }
    }, { preload, url: `${DEV_URL}/agents` });
    values.stranger = stranger;
    expect(stranger.bridge).toBe(true);
    expect(stranger.answer).toBeUndefined();
    expect(stranger.refused).toMatch(/keepAwake:state/);

    // 3. Nothing on Electron's own ipcMain skipped the guard: the SDK's channels registered first.
    if (process.platform !== 'win32') {
      await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.eventNames().filter((c) => typeof c === 'string' && c.startsWith('sentry-ipc.')).length), { timeout: 30_000 }).toBeGreaterThan(0);
    }
    const table = await app.evaluate(({ ipcMain }) => {
      const mark = Symbol.for('tars.ipc.guarded');
      const marked = (fn: unknown) => typeof fn === 'function' && (fn as unknown as Record<symbol, unknown>)[mark] === true;
      const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, unknown> })._invokeHandlers;
      const listenerChannels = ipcMain.eventNames().filter((c): c is string => typeof c === 'string');
      return {
        handlers: handlers ? handlers.size : -1,
        unguardedHandlers: handlers ? [...handlers].filter(([, fn]) => !marked(fn)).map(([c]) => c) : ['(no handler table)'],
        listeners: listenerChannels.length,
        unguardedListeners: listenerChannels.filter((c) => ipcMain.listeners(c).some((fn) => !marked(fn))),
        sentryListeners: listenerChannels.filter((c) => c.startsWith('sentry-ipc.')).sort(),
        sentryHandlers: handlers ? [...handlers.keys()].filter((c) => c.startsWith('sentry-ipc.')) : [],
      };
    });
    values.table = table;
    expect(table.handlers).toBeGreaterThan(200);
    expect(table.unguardedHandlers).toEqual(ELECTRON_OWN.handlers);
    expect(table.unguardedListeners).toEqual(ELECTRON_OWN.listeners);
    // Error reports are not started on Windows (platform/error-reports.ts).
    if (process.platform !== 'win32') expect(table.sentryListeners).toContain('sentry-ipc.envelope');
    expect(table.sentryHandlers).toEqual([]);

    // 4. The main window is still answered, and showed no page error.
    expect(await page.evaluate(() => (window as unknown as Api).electronAPI.keepAwake.state())).toEqual(mainAnswer);
    values.errors = errors;
    expect(errors).toEqual([]);
  } finally {
    recordValues(values);
    await app.close().catch(() => undefined);
    await removeHome(home);
  }
});
