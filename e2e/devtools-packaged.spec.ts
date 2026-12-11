import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Developer Tools are off in a shipped Tars and on in a development one (the Audit's sign-off of the design review's
 * chapter 1, C5 on Q7). A test build cannot be packaged, so the packaged rule is reached with DOROTHY_E2E_PACKAGED=1,
 * which only a test build reads and which can only turn them off (core/devtools-policy.ts, D6).
 *
 * How it can fail, written before the code:
 * W1. In a build that takes the packaged rule, the main window opens Developer Tools when any code asks
 *     (webContents.openDevTools), or the application menu (macOS, Linux) still has Toggle Developer Tools.
 * W2. In a development build they no longer open, or the menu lost them.
 * W3. On Windows or Linux a menu appears, in any build (Tars's menu is macOS's alone since 2.0.8, core/devtools-policy.ts).
 * W4. The macOS menu lost Edit's Paste (text fields on macOS take their shortcuts from it).
 * Red on main 58f2863b44: W1 (they open, and the default menu has the item). The artefact: values.json (the menu's
 * roles and whether Developer Tools opened, for each launch).
 */

type MenuItemShape = { role?: string; label?: string; submenu?: MenuItemShape[] };

for (const packagedRule of [true, false]) {
  test(`developer tools ${packagedRule ? 'stay closed in a build that takes the packaged rule' : 'open in a development build'}`, async () => {
    test.setTimeout(180_000);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-devtools-'));
    fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
    fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
    const app = await launchSandboxed(electron, home, {
      env: {
        NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(packagedRule ? 31652 : 31653), DOROTHY_E2E: '1',
        ...(packagedRule ? { DOROTHY_E2E_PACKAGED: '1' } : {}),
      },
    });
    try {
      await app.firstWindow();
      const seen = await app.evaluate(async ({ BrowserWindow, Menu }) => {
        const flat = (items: MenuItemShape[]): MenuItemShape[] => items.flatMap((i) => [i, ...(i.submenu ? flat(i.submenu) : [])]);
        const menu = Menu.getApplicationMenu();
        const items = menu ? flat(menu.items.map(function toShape(i: import('electron').MenuItem): MenuItemShape {
          return { role: i.role ?? undefined, label: i.label, submenu: i.submenu ? i.submenu.items.map(toShape) : undefined };
        })) : [];
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith('http') && !w.webContents.getURL().includes('tray-panel'));
        win?.webContents.openDevTools({ mode: 'detach' });
        await new Promise((r) => setTimeout(r, 2_000));
        const opened = win?.webContents.isDevToolsOpened() ?? null;
        win?.webContents.closeDevTools();
        return { hasMenu: !!menu, roles: items.map((i) => String(i.role ?? '').toLowerCase()).filter(Boolean), labels: items.map((i) => i.label), opened };
      });
      recordValues({ packagedRule, platform: process.platform, ...seen });

      if (packagedRule) {
        expect(seen.opened).toBe(false);
        expect(seen.roles).not.toContain('toggledevtools');
        expect(seen.labels.join('|')).not.toMatch(/developer tools/i);
      } else {
        expect(seen.opened).toBe(true);
        if (process.platform === 'darwin') expect(seen.roles).toContain('toggledevtools');
      }
      if (process.platform === 'darwin') expect(seen.roles).toContain('paste');
      else expect(seen.hasMenu).toBe(false);
    } finally {
      await app.close();
      await removeHome(home);
    }
  });
}
