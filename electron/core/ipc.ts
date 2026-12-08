import { ipcMain as electronIpcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';

/**
 * The one ipcMain every app channel is registered through (M1 of the artifacts
 * plan, SECURITY.md).
 *
 * Until the artifacts view, every renderer was Tars's own code: the main
 * window and the tray panel. The view runs an agent's page, and an exploit of
 * its renderer process reaches the IPC pipe, where none of the 262 channels
 * checked who was calling. So each listener registered here is wrapped: it
 * runs only for an event whose sender is a webContents hardenWindow trusted
 * (the main window, the tray panel), from that webContents' top frame, on an
 * origin that window's own rule calls ours (app://, or the dev server's
 * loopback in a development build). Anything else is refused: an `invoke`
 * rejects with an error naming the channel, a `send` is dropped, and the
 * listener is never called. Both are logged.
 *
 * eslint's no-restricted-imports keeps `ipcMain` from 'electron' to this file,
 * so a new file cannot register past the guard. What registers from
 * node_modules (the Sentry SDK's renderer channels) is lifted and registered
 * again through here by services/error-reports.
 *
 * A refused call on a channel registered with `once` or `handleOnce` uses it
 * up: Electron removes the listener before the guard runs (the Audit's N2 on
 * #854). None is registered so today; a channel that would be must expect it.
 *
 * Every function registered on Electron's ipcMain from here carries the mark
 * `Symbol.for('tars.ipc.guarded')`, so unguardedChannels() and the E2E can
 * tell a listener that skipped the guard.
 */

const GUARDED = Symbol.for('tars.ipc.guarded');

/** The trusted renderers, each with its window's rule for what is ours. Weak: a closed window's contents go with it. */
const appRenderers = new WeakMap<object, (url: string) => boolean>();

/**
 * Trust a webContents of Tars's own (hardenWindow calls it for the main window
 * and the tray panel), with the rule its window navigates by.
 */
export function trustAppRenderer(contents: WebContents, isOurs: (url: string) => boolean): void {
  appRenderers.set(contents, isOurs);
}

type SenderEvent = { sender?: unknown; senderFrame?: unknown };
type Frame = { processId: number; routingId: number; url: string };

/** Why this event is refused, or null when its sender may call. Never throws. */
function refusal(event: SenderEvent | null | undefined): string | null {
  try {
    const sender = event?.sender;
    const isOurs = sender && typeof sender === 'object' ? appRenderers.get(sender) : undefined;
    if (!isOurs) return 'its sender is not the main window or the tray panel';
    const frame = event?.senderFrame as Frame | null | undefined;
    if (!frame) return 'its frame is gone';
    const top = (sender as { mainFrame?: Frame }).mainFrame;
    if (!top || frame.processId !== top.processId || frame.routingId !== top.routingId) return 'it is not the window\'s top frame';
    if (!isOurs(frame.url)) return 'its frame is not on Tars\'s own page';
    return null;
  } catch {
    // A disposed frame throws when read.
    return 'its frame could not be read';
  }
}

function refused(channel: string, why: string): string {
  const line = `${channel} answers only Tars's window: refused, ${why}`;
  console.warn(`[ipc] ${line}`);
  return line;
}

function mark<T extends (...args: never[]) => unknown>(fn: T): T {
  Object.defineProperty(fn, GUARDED, { value: true });
  return fn;
}

type InvokeListener = (event: IpcMainInvokeEvent, ...args: any[]) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
type EventListener = (event: IpcMainEvent, ...args: any[]) => void; // eslint-disable-line @typescript-eslint/no-explicit-any

function guardInvoke(channel: string, listener: InvokeListener): InvokeListener {
  return mark((event: IpcMainInvokeEvent, ...args: unknown[]) => {
    const why = refusal(event);
    if (why) throw new Error(refused(channel, why));
    return listener(event, ...args);
  });
}

function guardEvent(channel: string, listener: EventListener): EventListener {
  return mark((event: IpcMainEvent, ...args: unknown[]) => {
    const why = refusal(event);
    if (why) { refused(channel, why); return; }
    listener(event, ...args);
  });
}

/** What the app uses of Electron's ipcMain. */
export interface GuardedIpcMain {
  handle(channel: string, listener: InvokeListener): void;
  handleOnce(channel: string, listener: InvokeListener): void;
  on(channel: string, listener: EventListener): GuardedIpcMain;
  once(channel: string, listener: EventListener): GuardedIpcMain;
  removeHandler(channel: string): void;
  eventNames(): Array<string | symbol>;
  listeners(channel: string): Function[]; // eslint-disable-line @typescript-eslint/no-unsafe-function-type
  removeAllListeners(channel?: string): GuardedIpcMain;
}

/** Electron's ipcMain, as the app uses it, every listener behind the guard. */
export const ipcMain: GuardedIpcMain = {
  handle(channel: string, listener: InvokeListener): void {
    electronIpcMain.handle(channel, guardInvoke(channel, listener));
  },
  handleOnce(channel: string, listener: InvokeListener): void {
    electronIpcMain.handleOnce(channel, guardInvoke(channel, listener));
  },
  on(channel: string, listener: EventListener): GuardedIpcMain {
    electronIpcMain.on(channel, guardEvent(channel, listener));
    return ipcMain;
  },
  once(channel: string, listener: EventListener): GuardedIpcMain {
    electronIpcMain.once(channel, guardEvent(channel, listener));
    return ipcMain;
  },
  removeHandler(channel: string): void {
    electronIpcMain.removeHandler(channel);
  },
  /** For the error-report bridge, which lifts the SDK's listeners off Electron's ipcMain. */
  eventNames(): Array<string | symbol> {
    return electronIpcMain.eventNames();
  },
  listeners(channel: string): Function[] { // eslint-disable-line @typescript-eslint/no-unsafe-function-type
    return electronIpcMain.listeners(channel);
  },
  removeAllListeners(channel?: string): GuardedIpcMain {
    // Node reads an explicit undefined as a channel named "undefined".
    if (channel === undefined) electronIpcMain.removeAllListeners();
    else electronIpcMain.removeAllListeners(channel);
    return ipcMain;
  },
};

/** The channels with a listener on Electron's ipcMain that did not come through here. */
export function unguardedChannels(): string[] {
  return electronIpcMain.eventNames()
    .filter((channel): channel is string => typeof channel === 'string')
    .filter(channel => electronIpcMain.listeners(channel).some(fn => (fn as unknown as Record<symbol, unknown>)[GUARDED] !== true));
}
