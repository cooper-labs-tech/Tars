import { ipcMain } from 'electron';
import { mobileService } from '../services/mobile/mobile-service';
import type { MobileDevice } from '../services/mobile/device-registry';

/**
 * The window's side of the phone's pairing (reports/mobile/PLAN.md § 2.2, PR 1; the Remote access page comes with PR 2).
 * Only the window starts, approves or refuses a pairing: no API route does, so no agent can.
 *
 * - `mobile:pair:start` (the rights ticked) opens a pairing window: the code, the QR's text and its image (a
 *   `data:image/svg+xml` URL for an `<img>`, services/mobile/pair-qr.ts), its end, and the limit's words while the
 *   system's store is no boundary against an agent;
 * - `mobile:pair:status` says what the window shows (open, the wrong codes, why it ended, the comparison code of a
 *   phone that waits); `mobile:pair:changed` is sent at each change;
 * - `mobile:pair:approve` (the comparison code the window showed), `mobile:pair:refuse`: the owner's decision on the
 *   phone that waits; an approval for another code pairs nothing;
 * - `mobile:devices`, `mobile:revoke`, `mobile:forgetAll`: the paired phones, never their keys.
 */

const view = (d: MobileDevice) => ({ id: d.id, name: d.name, platform: d.platform, rights: d.rights, pairedAt: d.pairedAt, lastSeenAt: d.lastSeenAt });

export function registerMobileHandlers(): void {
  const svc = mobileService();
  ipcMain.handle('mobile:pair:start', (_e, rights: unknown) => svc.windows.start(rights));
  ipcMain.handle('mobile:pair:status', () => svc.windows.status());
  ipcMain.handle('mobile:pair:approve', (_e, comparison: unknown) => svc.windows.approve(comparison));
  ipcMain.handle('mobile:pair:refuse', () => { svc.windows.refuse(); return { ok: true }; });
  ipcMain.handle('mobile:devices', () => {
    const active = svc.registry.active();
    return active.ok ? { ok: true, devices: active.devices.map(view) } : active;
  });
  ipcMain.handle('mobile:revoke', (_e, id: unknown) => (typeof id === 'string' ? svc.registry.revoke(id) : { ok: false, why: 'No such phone.' }));
  ipcMain.handle('mobile:forgetAll', () => {
    svc.windows.refuse();
    return svc.registry.forgetAll();
  });
}
