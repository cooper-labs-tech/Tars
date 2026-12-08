import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The guard every app IPC channel goes through (electron/core/ipc.ts, M1 of the
 * artifacts plan, U3.8 and U3.9). Until now every renderer was Tars's own code;
 * the artifacts view is the first that runs an agent's, and an exploit of its
 * process reaches the IPC pipe, and through it every channel.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. A channel answers a sender that is not the main window's or the tray
 *    panel's webContents (the artifacts view, a print or export window, any
 *    other window): the listener runs. For `handle` the call must reject,
 *    naming the channel; for `on` it must be dropped; in both, the listener is
 *    never called.
 * 2. A trusted window's subframe (not its top frame) is answered.
 * 3. A trusted window's top frame off app:// is answered: https:, file:,
 *    tars-artifact:, or a loopback http in a packaged build (the window's own
 *    rule, hardenWindow's isOurs, decides).
 * 4. A sender with no frame (navigated away, gone), or one whose frame throws
 *    when read (disposed), is answered, or throws out of main for `on`.
 * 5. Over-correction: the main window's top frame on app:// (or the dev
 *    server's loopback in a development build) is refused, or its arguments,
 *    its answer (sync or async) or its error do not pass through as they were.
 * 6. `handleOnce` and `once` are not guarded.
 * 7. The guard hides what the error-report bridge needs from Electron's own
 *    ipcMain: `eventNames`, `listeners`, `removeAllListeners`, `removeHandler`.
 * 8. A listener registered straight on Electron's ipcMain is not told apart
 *    from a guarded one (`unguardedChannels` must name its channel), or a
 *    guarded one is named.
 * 9. A file of electron/ other than core/ipc.ts takes `ipcMain` from
 *    'electron', in any form (named import, renamed import, a namespace's
 *    `.ipcMain`, `require('electron').ipcMain`), so it would skip the guard.
 * 10. hardenWindow, which both the main window and the tray panel go through,
 *    does not trust the window it hardens; or a window it never hardened is
 *    trusted.
 * 11. (QA's N1 on #854, 2026-12-08) The suite's passthrough of core/ipc.ts
 *    (__tests__/setup/ipc-passthrough-module.ts) exports other names than
 *    core/ipc.ts: a name core/ipc.ts gains would be undefined in every
 *    handler's test.
 */

type Listener = (event: unknown, ...args: unknown[]) => unknown;
const raw = vi.hoisted(() => ({
  handlers: new Map<string, Listener>(),
  listeners: new Map<string, Listener[]>(),
  packaged: true,
}));

vi.mock('electron', () => {
  const ipcMain = {
    handle: (channel: string, fn: Listener) => { raw.handlers.set(channel, fn); },
    handleOnce: (channel: string, fn: Listener) => { raw.handlers.set(channel, fn); },
    removeHandler: (channel: string) => { raw.handlers.delete(channel); },
    on: (channel: string, fn: Listener) => { raw.listeners.set(channel, [...(raw.listeners.get(channel) ?? []), fn]); return ipcMain; },
    once: (channel: string, fn: Listener) => { raw.listeners.set(channel, [...(raw.listeners.get(channel) ?? []), fn]); return ipcMain; },
    eventNames: () => [...raw.listeners.keys()],
    listeners: (channel: string) => raw.listeners.get(channel) ?? [],
    removeAllListeners: (channel?: string) => { if (channel) raw.listeners.delete(channel); else raw.listeners.clear(); return ipcMain; },
  };
  return {
    app: { get isPackaged() { return raw.packaged; }, getAppPath: () => '/mock/app', getPath: () => '/mock' },
    BrowserWindow: vi.fn(),
    Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
    protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
    shell: { openExternal: vi.fn() },
    ipcMain,
  };
});

// The suite's setup passes core/ipc.ts through for every other file (their
// fake events have no frame); this file tests the guard itself.
vi.unmock('../../../electron/core/ipc');

import { ipcMain, trustAppRenderer, unguardedChannels } from '../../../electron/core/ipc';
import { ipcMain as electronIpcMain } from 'electron';
import { hardenWindow } from '../../../electron/core/window-manager';
import * as guardModule from '../../../electron/core/ipc';
import { ipcPassthrough } from '../../setup/ipc-passthrough-module';

const APP_URL = 'app://-/index.html';
const isOursPackaged = (url: string) => url.startsWith('app://');

/** A webContents as Electron hands it: its main frame, and frames by process and routing id. */
function contents(url = APP_URL) {
  const mainFrame = { processId: 7, routingId: 1, url, parent: null as unknown };
  return { mainFrame, isDestroyed: () => false, on: vi.fn(), setWindowOpenHandler: vi.fn() };
}
const subframeOf = (wc: ReturnType<typeof contents>, url = APP_URL) => ({ processId: 7, routingId: 2, url, parent: wc.mainFrame });
const eventFrom = (wc: unknown, frame: unknown) => ({ sender: wc, senderFrame: frame });

function registerHandle(channel: string, fn: Listener) {
  ipcMain.handle(channel, fn as never);
  return raw.handlers.get(channel)!;
}
function registerOn(channel: string, fn: Listener) {
  ipcMain.on(channel, fn as never);
  const list = raw.listeners.get(channel)!;
  return list[list.length - 1];
}

beforeEach(() => {
  raw.handlers.clear();
  raw.listeners.clear();
  raw.packaged = true;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('who may call an app channel', () => {
  it('1. refuses any sender that is not a trusted window, and never calls the listener', async () => {
    const win = contents();
    trustAppRenderer(win as never, isOursPackaged);
    const view = contents('tars-artifact://art-0123456789ab/v1/index.html');
    const exportWindow = contents();
    const fn = vi.fn(() => 'answer');
    const handled = registerHandle('agent:list', fn);
    const heard = registerOn('sentry-ipc.envelope', fn);

    for (const other of [view, exportWindow]) {
      await expect(Promise.resolve().then(() => handled(eventFrom(other, other.mainFrame)))).rejects.toThrow(/agent:list/);
      expect(() => heard(eventFrom(other, other.mainFrame), 'x')).not.toThrow();
    }
    await expect(Promise.resolve().then(() => handled({ sender: null, senderFrame: null }))).rejects.toThrow(/agent:list/);
    expect(fn).not.toHaveBeenCalled();
  });

  it('2. refuses a trusted window\'s subframe', async () => {
    const win = contents();
    trustAppRenderer(win as never, isOursPackaged);
    const fn = vi.fn();
    const handled = registerHandle('agent:list', fn);
    const heard = registerOn('agent:ping', fn);

    await expect(Promise.resolve().then(() => handled(eventFrom(win, subframeOf(win))))).rejects.toThrow(/agent:list/);
    heard(eventFrom(win, subframeOf(win)));
    expect(fn).not.toHaveBeenCalled();
  });

  it('3. refuses a trusted window\'s top frame off its own origins', async () => {
    const fn = vi.fn();
    const handled = registerHandle('agent:list', fn);
    for (const url of ['https://attacker.example/', 'file:///etc/passwd', 'tars-artifact://art-0123456789ab/v1/index.html', 'http://localhost:3000/', 'about:blank', 'data:text/html,x']) {
      const win = contents(url);
      trustAppRenderer(win as never, isOursPackaged);
      await expect(Promise.resolve().then(() => handled(eventFrom(win, win.mainFrame))), url).rejects.toThrow(/agent:list/);
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it('4. refuses a sender with no frame, or one whose frame throws when read, without throwing out of main for on', async () => {
    const win = contents();
    trustAppRenderer(win as never, isOursPackaged);
    const fn = vi.fn();
    const handled = registerHandle('agent:list', fn);
    const heard = registerOn('agent:ping', fn);
    const disposed = { get processId(): number { throw new Error('Render frame was disposed'); }, routingId: 1, url: APP_URL };

    for (const frame of [null, undefined, disposed]) {
      await expect(Promise.resolve().then(() => handled(eventFrom(win, frame)))).rejects.toThrow(/agent:list/);
      expect(() => heard(eventFrom(win, frame))).not.toThrow();
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it('5. answers the trusted window\'s top frame, and passes its arguments, answers and errors through', async () => {
    const win = contents();
    trustAppRenderer(win as never, isOursPackaged);
    const event = eventFrom(win, win.mainFrame);

    expect(await registerHandle('a:sync', (_e, x, y) => [x, y])(event, 1, 'two')).toEqual([1, 'two']);
    expect(await registerHandle('a:async', async (_e, x) => ({ got: x }))(event, 3)).toEqual({ got: 3 });
    await expect(Promise.resolve().then(() => registerHandle('a:throws', () => { throw new Error('its own error'); })(event))).rejects.toThrow('its own error');
    const fn = vi.fn();
    registerOn('a:on', fn)(event, 'payload');
    expect(fn).toHaveBeenCalledWith(event, 'payload');

    // A development build: the window's own rule lets its loopback dev server through.
    const dev = contents('http://localhost:3100/agents');
    trustAppRenderer(dev as never, (url) => url.startsWith('app://') || url.startsWith('http://localhost:'));
    expect(await registerHandle('a:dev', () => 'dev')(eventFrom(dev, dev.mainFrame))).toBe('dev');
  });

  it('6. guards handleOnce and once as well', async () => {
    const view = contents('tars-artifact://art-0123456789ab/v1/index.html');
    const fn = vi.fn();
    ipcMain.handleOnce('a:once', fn as never);
    ipcMain.once('a:on-once', fn as never);
    await expect(Promise.resolve().then(() => raw.handlers.get('a:once')!(eventFrom(view, view.mainFrame)))).rejects.toThrow(/a:once/);
    raw.listeners.get('a:on-once')![0](eventFrom(view, view.mainFrame));
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('what the error-report bridge reads', () => {
  it('7. reaches Electron\'s own ipcMain for eventNames, listeners, removeAllListeners and removeHandler', () => {
    const sdk = () => undefined;
    electronIpcMain.on('sentry-ipc.start', sdk);
    electronIpcMain.handle('sentry-ipc.feedback', sdk);
    expect(ipcMain.eventNames()).toContain('sentry-ipc.start');
    expect(ipcMain.listeners('sentry-ipc.start')).toEqual([sdk]);
    ipcMain.removeAllListeners('sentry-ipc.start');
    expect(electronIpcMain.listeners('sentry-ipc.start')).toEqual([]);
    ipcMain.removeHandler('sentry-ipc.feedback');
    expect(raw.handlers.has('sentry-ipc.feedback')).toBe(false);
  });

  it('8. names a channel whose listener went straight to Electron\'s ipcMain, and only that one', () => {
    ipcMain.on('guarded:on', () => undefined);
    electronIpcMain.on('raw:on', () => undefined);
    expect(unguardedChannels()).toEqual(['raw:on']);
  });
});

describe('no file skips the guard', () => {
  const root = path.join(__dirname, '../../../electron');
  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === 'dist' || entry.name === 'node_modules' ? [] : sources(full);
      return /\.(ts|js|cjs|mjs)$/.test(entry.name) ? [full] : [];
    });
  }
  /** Each way a file can reach Electron's own ipcMain. */
  const RAW = [
    /import\s*(type\s+)?\{[^}]*\bipcMain\b[^}]*\}\s*from\s*['"]electron(\/main)?['"]/,
    /\belectron\s*\.\s*ipcMain\b/,
    /require\(\s*['"]electron(\/main)?['"]\s*\)\s*\.\s*ipcMain\b/,
    /\{[^}]*\bipcMain\b[^}]*\}\s*=\s*require\(\s*['"]electron(\/main)?['"]\s*\)/,
  ];

  it('9. finds the patterns it looks for (the check itself)', () => {
    for (const line of [
      "import { app, ipcMain } from 'electron';",
      "import { ipcMain as m } from 'electron';",
      'electron.ipcMain.handle("x", f)',
      "require('electron').ipcMain.on('x', f)",
      "const { ipcMain } = require('electron');",
    ]) expect(RAW.some((re) => re.test(line)), line).toBe(true);
    expect(RAW.some((re) => re.test("import { ipcMain } from '../core/ipc';"))).toBe(false);
  });

  it('9. no file of electron/ but core/ipc.ts takes ipcMain from electron', () => {
    const offenders = sources(root)
      .filter((file) => path.relative(root, file) !== path.join('core', 'ipc.ts'))
      .filter((file) => RAW.some((re) => re.test(fs.readFileSync(file, 'utf8'))))
      .map((file) => path.relative(root, file));
    expect(offenders).toEqual([]);
  });
});

describe('hardenWindow', () => {
  it('10. trusts the window it hardens, by that window\'s own rule, and no other', async () => {
    const win = contents();
    hardenWindow({ webContents: win } as never);
    const stranger = contents();
    const fn = vi.fn(() => 'ok');
    const handled = registerHandle('agent:list', fn);

    expect(await handled(eventFrom(win, win.mainFrame))).toBe('ok');
    await expect(Promise.resolve().then(() => handled(eventFrom(stranger, stranger.mainFrame)))).rejects.toThrow(/agent:list/);
    // A packaged build: the window's own rule keeps it on app://.
    win.mainFrame.url = 'http://localhost:3000/';
    await expect(Promise.resolve().then(() => handled(eventFrom(win, win.mainFrame)))).rejects.toThrow(/agent:list/);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('the suite\'s passthrough', () => {
  it('11. exports the names core/ipc.ts exports', () => {
    expect(Object.keys(ipcPassthrough({ ipcMain: {} })).sort()).toEqual(Object.keys(guardModule).sort());
  });
});
