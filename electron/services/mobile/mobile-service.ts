import * as crypto from 'crypto';
import * as os from 'os';
import { app } from 'electron';
import { PRIVATE_DIR, privatePath } from '../../constants';
import { getMainWindow } from '../../core/window-manager';
import { sealBackend, sealedStore } from '../sealed-store';
import { proofVerifier } from './device-auth';
import { deviceRegistry, STORE_LIMIT_WORDS } from './device-registry';
import { PairingWindows } from './pairing-window';

/**
 * The phone's side of Tars, once per process (reports/mobile/PLAN.md, PR 1): the sealed registry of paired phones
 * (`~/.tars-private/mobile-devices.sealed`), the verifier of their proofs, and the pairing window the Settings page
 * opens. Made when the IPC handlers are registered, at start, so `STARTED_AT` is the process's start: a proof dated
 * before it is refused (the Audit's M7).
 */

const STARTED_AT = Date.now();

/** 5 minutes; an E2E run may shorten it (DOROTHY_PAIR_WINDOW_MS, under DOROTHY_E2E only, 2 s at least). */
export function pairWindowMs(env: Record<string, string | undefined>): number {
  const asked = Number(env.DOROTHY_PAIR_WINDOW_MS);
  return env.DOROTHY_E2E === '1' && env.DOROTHY_PAIR_WINDOW_MS?.trim() && Number.isFinite(asked) && asked >= 2_000 ? asked : 5 * 60_000;
}

/** The name a phone shows for this computer. */
const macName = (): string => os.hostname().replace(/\.local$/i, '');

function create() {
  const registry = deviceRegistry(sealedStore(privatePath('mobile-devices.sealed'), sealBackend(PRIVATE_DIR)), { now: Date.now });
  const verifier = proofVerifier({ now: Date.now, startedAt: STARTED_AT, find: (id) => registry.lookup(id) });
  const name = macName();
  const version = app.getVersion();
  const windows: PairingWindows = new PairingWindows({
    now: Date.now,
    randomBytes: crypto.randomBytes,
    windowMs: pairWindowMs(process.env),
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
