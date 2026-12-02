import * as crypto from 'crypto';
import * as os from 'os';
import { app } from 'electron';
import { PRIVATE_DIR, privatePath } from '../../constants';
import { getMainWindow } from '../../core/window-manager';
import { sealBackend, sealedStore } from '../sealed-store';
import { proofVerifier } from './device-auth';
import { deviceRegistry, STORE_LIMIT_WORDS } from './device-registry';
import { PairingWindows, pairWindowMs } from './pairing-window';

/**
 * The phone's side of Tars, once per process (reports/mobile/PLAN.md, PR 1): the sealed registry of paired phones
 * (`~/.tars-private/mobile-devices.sealed`), the verifier of their proofs, and the pairing window the Settings page
 * opens. Made when the IPC handlers are registered, at start, so `STARTED_AT` is the process's start: a proof dated
 * before it is refused (the Audit's M7).
 */

const STARTED_AT = Date.now();

/** The name a phone shows for this computer. */
const macName = (): string => os.hostname().replace(/\.local$/i, '');

function create() {
  const registry = deviceRegistry(sealedStore(privatePath('mobile-devices.sealed'), sealBackend(PRIVATE_DIR)), { now: Date.now });
  // Read once now, before the API answers: the registry keeps the highest generation it read, so an older copy put
  // back after Tars starts is refused from the start, not only after the first read (the Audit's N17 on #747).
  registry.active();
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
  return { registry, verifier, windows, macName: name, version };
}

let service: ReturnType<typeof create> | null = null;

export function mobileService(): ReturnType<typeof create> {
  if (!service) service = create();
  return service;
}
