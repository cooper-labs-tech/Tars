import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EventEmitter } from 'node:events';

/**
 * The Sentry SDK's renderer channels behind the IPC guard (core/ipc.ts, M1 of
 * the artifacts plan, the Audit's precision on revision 2). The SDK registers
 * them on Electron's own ipcMain, from node_modules, where the lint rule does
 * not reach; guardRendererBridge lifts them and registers them again.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. An envelope from a sender that is not a trusted window (the artifacts
 *    view, any other renderer) reaches the SDK's listener.
 * 2. The SDK's `sentry-ipc.feedback` handler, an `ipcMain.handle` that
 *    guardRendererBridge does not lift, stays registered unguarded. Tars's
 *    preload never sends feedback (its sendFeedback answers {} locally), so
 *    the handler is removed, not wrapped.
 * 3. A listener of the SDK is left on Electron's ipcMain unguarded once the
 *    reports have started (unguardedChannels names it).
 * 4. Over-correction: the trusted window's envelope no longer reaches the SDK.
 */

const init = vi.hoisted(() => vi.fn());
vi.mock('@sentry/electron/main', () => {
  const integration = (name: string) => () => ({ name });
  return {
    init,
    IPCMode: { Classic: 1, Protocol: 2, Both: 3 },
    onUncaughtExceptionIntegration: integration('OnUncaughtException'),
    onUnhandledRejectionIntegration: integration('OnUnhandledRejection'),
    linkedErrorsIntegration: integration('LinkedErrors'),
    makeElectronTransport: vi.fn(() => ({ send: vi.fn(), flush: vi.fn() })),
  };
});
const electron = vi.hoisted(() => ({ ipcMain: undefined as (EventEmitter & { handlers: Map<string, unknown> }) | undefined }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  if (!electron.ipcMain) {
    const emitter = new EventEmitter() as EventEmitter & { handlers: Map<string, unknown>; handle: unknown; handleOnce: unknown; removeHandler: unknown };
    emitter.handlers = new Map();
    emitter.handle = (channel: string, fn: unknown) => { emitter.handlers.set(channel, fn); };
    emitter.handleOnce = emitter.handle;
    emitter.removeHandler = (channel: string) => { emitter.handlers.delete(channel); };
    electron.ipcMain = emitter;
  }
  return {
    app: { getVersion: () => '2.0.6', isReady: () => false, getPath: () => '/tmp', isPackaged: false },
    ipcMain: electron.ipcMain,
  };
});
vi.unmock('../../../electron/core/ipc');

import { startErrorReports } from '../../../electron/services/error-reports';
import { trustAppRenderer, unguardedChannels } from '../../../electron/core/ipc';

const frame = (url: string) => ({ processId: 3, routingId: 1, url });
const contents = (url: string) => ({ mainFrame: frame(url) });

beforeEach(() => {
  electron.ipcMain!.removeAllListeners();
  electron.ipcMain!.handlers.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

describe('the SDK\'s renderer channels', () => {
  it('1 to 4. answer the trusted window only, and the feedback handler is gone', async () => {
    const received: unknown[] = [];
    init.mockImplementation(() => {
      electron.ipcMain!.on('sentry-ipc.start', () => undefined);
      electron.ipcMain!.on('sentry-ipc.envelope', (_event: unknown, env: unknown) => { received.push(env); });
      (electron.ipcMain as unknown as { handle: (c: string, f: unknown) => void }).handle('sentry-ipc.feedback', () => ({}));
    });
    await startErrorReports(() => true, 'darwin').sync();

    const win = contents('app://-/index.html');
    trustAppRenderer(win as never, (url) => url.startsWith('app://'));
    const view = contents('tars-artifact://art-0123456789ab/v1/index.html');
    const good = '{}\n{"type":"event"}\n{"exception":{"values":[{"type":"Error","value":"x"}]}}';

    electron.ipcMain!.emit('sentry-ipc.envelope', { sender: view, senderFrame: view.mainFrame }, good);
    expect(received).toEqual([]);
    electron.ipcMain!.emit('sentry-ipc.envelope', { sender: win, senderFrame: win.mainFrame }, good);
    expect(received).toEqual([good]);
    expect(electron.ipcMain!.handlers.has('sentry-ipc.feedback')).toBe(false);
    expect(unguardedChannels()).toEqual([]);
  });
});
