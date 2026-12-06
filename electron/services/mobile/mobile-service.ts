import * as crypto from 'crypto';
import * as os from 'os';
import { app } from 'electron';
import { PRIVATE_DIR, privatePath } from '../../constants';
import { getMainWindow } from '../../core/window-manager';
import { sealBackend, sealedStore } from '../sealed-store';
import { proofVerifier } from './device-auth';
import { deviceRegistry, STORE_LIMIT_WORDS } from './device-registry';
import { HEARTBEAT_MS, mobileEvents } from './mobile-events';
import { PairingWindows, pairWindowMs } from './pairing-window';
import { onPhoneNews } from './phone-news';
import { agentStatusEmitter } from '../agent-events';
import { allChats, runnerOf } from '../chat-runners';

/**
 * The phone's side of Tars, once per process (reports/mobile/PLAN.md, PR 1): the sealed registry of paired phones
 * (`~/.tars-private/mobile-devices.sealed`), the verifier of their proofs, the pairing window the Settings page
 * opens, and the phones' event streams (PR 3). Made when the IPC handlers are registered, at start, so `STARTED_AT` is
 * the process's start: a proof dated before it is refused (the Audit's M7).
 *
 * A phone ends here, never on the registry alone, so its streams end with it: `revoke` (the window's), `unpair` (the
 * phone's own), `forgetAll`.
 */

const STARTED_AT = Date.now();

/** The name a phone shows for this computer. */
const macName = (): string => os.hostname().replace(/\.local$/i, '');

function create() {
  const registry = deviceRegistry(sealedStore(privatePath('mobile-devices.sealed'), sealBackend(PRIVATE_DIR)), { now: Date.now });
  // Read once now, before the API answers: the registry keeps the highest generation it read, so an older copy put
  // back after Tars starts is refused from the start, not only after the first read (the Audit's N17 on #747). The
  // read is async, but first in the file's queue: every step a request asks for takes its turn after it.
  void registry.active().catch((err: unknown) => console.error('[mobile] the paired phones\' record was not read at start:', err));
  const verifier = proofVerifier({ now: Date.now, startedAt: STARTED_AT, find: (id) => registry.lookup(id) });
  const name = macName();
  const version = app.getVersion();
  const windows: PairingWindows = new PairingWindows({
    now: Date.now,
    randomBytes: crypto.randomBytes,
    windowMs: pairWindowMs(process.env, app.isPackaged),
    macName: name,
    version,
    // Until the fuses PR (#729) is in and measured on macOS, the system's store is no boundary anywhere.
    limit: () => STORE_LIMIT_WORDS,
    onChange: () => {
      const win = getMainWindow();
      if (win && !win.isDestroyed()) win.webContents.send('mobile:pair:changed', windows.status());
    },
    schedule: (fn, ms) => { setTimeout(fn, ms).unref?.(); },
    registry,
  });
  const events = mobileEvents({
    live: async (id) => (await registry.find(id)) !== undefined,
    after: (ms, fn) => { setTimeout(fn, ms).unref?.(); },
  });
  setInterval(() => { events.tick().catch((err: unknown) => console.error('[mobile] the event streams\' heartbeat failed:', err)); }, HEARTBEAT_MS).unref?.();
  // What the holders tell (the held asks, the owner's questions, a chat's events) goes to every open stream, as a name.
  onPhoneNews(what => events.announce(what));
  // A change in the fleet: its rows, and the thread of the chat the agent runs, as the fleet confirms it (runnerOf).
  agentStatusEmitter.on('fleet-change', (agentId: unknown) => {
    if (events.count() === 0) return;
    events.announce('state');
    const chat = allChats().find(c => runnerOf(c)?.id === agentId);
    if (chat) events.announce(`thread ${chat.id}`);
  });

  /** The window's revoke: every open stream is told, so the phones on it fetch and pin the new count (M14); then the phone's streams close. */
  const revoke = async (id: string) => {
    const done = await registry.revoke(id);
    if (done.ok) {
      events.announce('state');
      await events.check();
    }
    return done;
  };
  /** The phone's own unpair (`DELETE /device`): its streams close. The count stays, so no other phone is told. */
  const unpair = async (id: string) => {
    const done = await registry.unpair(id);
    if (done.ok) await events.check();
    return done;
  };
  const forgetAll = async () => {
    const done = await registry.forgetAll();
    if (done.ok) events.closeAll();
    return done;
  };
  return { registry, verifier, windows, events, revoke, unpair, forgetAll, macName: name, version };
}

let service: ReturnType<typeof create> | null = null;

export function mobileService(): ReturnType<typeof create> {
  if (!service) service = create();
  return service;
}
