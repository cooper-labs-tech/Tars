import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, splashGone, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Tars's menu (the owner's decision of 11/12, "Le menu de Tars", frame 68-69b of the chapter 1 board;
 * core/devtools-policy.ts): on macOS Tars, Edit, View, Window and Help, Settings... on Cmd+comma, and no Reload nor
 * Developer Tools in a build without them; on Windows and Linux no menu at all, in any build (the parity decision, in
 * devtools-policy.ts). A test build reaches the published rule with DOROTHY_E2E_PACKAGED=1.
 *
 * macOS's menu is read twice: the one the app shows, where the spec runs on macOS, and, on every system, the one the
 * running app builds for macOS with its own actions (appMenuFor), through Electron's Menu.buildFromTemplate. Its
 * Settings... item is clicked in the real app either way, and the window must open Settings in the same document.
 *
 * How it can fail, written before the code:
 * A1. The menu on screen is not this system's: on macOS not the frame's list, on Windows or Linux a menu at all.
 * A2. macOS's menu, as the running app builds it, is not the frame's: its five menus, Tars's own items and their order,
 *     Settings... on Command+comma; or Electron refuses to build it.
 * A3. Under the published rule, Reload, Force Reload or Toggle Developer Tools is in it, or Developer Tools open when
 *     code asks; in a development build, macOS's View lost them.
 * A4. Settings... does not open Settings, or opens it by loading the window again (the terminals' screens and every
 *     draft would go with it).
 * A5. A page error is thrown.
 * Red on main: A1 on Linux (a File, Edit, View, Window menu under the published rule, Electron's default otherwise),
 * A2 (main's macOS menu has File and no Settings..., Help or Services; a development build builds none) and A4 (nothing
 * opens Settings). The artefact: values.json (each menu as read, what Settings... did) and the screenshots.
 */

type Shape = { label: string; role: string; accelerator: string; type: string; submenu?: Shape[] };

const MAC_MENUS = ['Tars', 'Edit', 'View', 'Window', 'Help'];
const TARS_ITEMS = ['About Tars', '-', 'Settings…', '-', 'Services', '-', 'Hide Tars', 'Hide Others', 'Show All', '-', 'Quit Tars'];
const words = (items: Shape[]) => items.map((i) => (i.type === 'separator' ? '-' : i.label));
const rolesOf = (items: Shape[]) => items.map((i) => i.role).filter(Boolean);

for (const publishedRule of [true, false]) {
  test(`the application menu ${publishedRule ? 'of a build without developer tools' : 'of a development build'}`, async () => {
    test.setTimeout(240_000);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-app-menu-'));
    fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
    fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
    const app = await launchSandboxed(electron, home, {
      env: {
        NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(publishedRule ? 31672 : 31673), DOROTHY_E2E: '1',
        ...(publishedRule ? { DOROTHY_E2E_PACKAGED: '1' } : {}),
      },
    });
    const errors: string[] = [];
    try {
      const page = await app.firstWindow();
      page.on('pageerror', (error) => errors.push(String(error)));
      await splashGone(page);

      // A1. The menu this system shows.
      const shown = await app.evaluate(({ Menu }) => {
        const shape = (i: import('electron').MenuItem): Shape => ({
          label: i.label, role: String(i.role ?? '').toLowerCase(), accelerator: String(i.accelerator ?? ''), type: i.type,
          submenu: i.submenu ? i.submenu.items.map(shape) : undefined,
        });
        const menu = Menu.getApplicationMenu();
        return menu ? menu.items.map(shape) : null;
      });

      // A2. macOS's, as the running app builds it with its own actions.
      const dist = path.resolve('electron', 'dist');
      const mac = await app.evaluate(({ Menu }, { dist, allow }) => {
        const shape = (i: import('electron').MenuItem): Shape => ({
          label: i.label, role: String(i.role ?? '').toLowerCase(), accelerator: String(i.accelerator ?? ''), type: i.type,
          submenu: i.submenu ? i.submenu.items.map(shape) : undefined,
        });
        const policy = process.mainModule!.require(`${dist}/core/devtools-policy.js`);
        const template = policy.appMenuFor ? policy.appMenuFor('darwin') : policy.appMenuTemplate('darwin', allow);
        if (!template) return null;
        return Menu.buildFromTemplate(template).items.map(shape);
      }, { dist, allow: !publishedRule });

      // A3. Developer Tools, asked for by code.
      const devTools = await app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith('http') && !w.webContents.getURL().includes('tray-panel'));
        win?.webContents.openDevTools({ mode: 'detach' });
        await new Promise((r) => setTimeout(r, 2_000));
        const opened = win?.webContents.isDevToolsOpened() ?? null;
        win?.webContents.closeDevTools();
        return opened;
      });

      // A4. Settings..., clicked in the menu: macOS's own where it shows, the one built for macOS elsewhere.
      await page.evaluate(() => { (window as unknown as { __sameDocument: boolean }).__sameDocument = true; });
      const before = new URL(page.url()).pathname;
      const clicked = await app.evaluate(({ Menu }, { dist, onMac }) => {
        const policy = process.mainModule!.require(`${dist}/core/devtools-policy.js`);
        const template = onMac ? null : (policy.appMenuFor ? policy.appMenuFor('darwin') : null);
        const menu = onMac ? Menu.getApplicationMenu() : (template ? Menu.buildFromTemplate(template) : null);
        const flat = (items: import('electron').MenuItem[]): import('electron').MenuItem[] => items.flatMap((i) => [i, ...(i.submenu ? flat(i.submenu.items) : [])]);
        const settings = menu ? flat(menu.items).find((i) => i.label === 'Settings…') : undefined;
        if (!settings) return false;
        settings.click();
        return true;
      }, { dist, onMac: process.platform === 'darwin' });
      let after = before;
      if (clicked) {
        await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).toMatch(/^\/settings\/?$/);
        after = new URL(page.url()).pathname;
      }
      const sameDocument = await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true);
      await stepShot(page, 'settings-from-the-menu');
      recordValues({ publishedRule, platform: process.platform, shown, mac, devTools, settings: { clicked, before, after, sameDocument }, errors });

      if (process.platform === 'darwin') {
        expect(shown?.map((m) => m.label)).toEqual(MAC_MENUS);
      } else {
        expect(shown).toBeNull();
      }
      expect(mac?.map((m) => m.label)).toEqual(MAC_MENUS);
      const menu = (label: string) => mac!.find((m) => m.label === label)!.submenu!;
      expect(words(menu('Tars'))).toEqual(TARS_ITEMS);
      expect(menu('Tars').find((i) => i.label === 'Settings…')?.accelerator).toBe('Command+,');
      expect(rolesOf(menu('Edit'))).toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteandmatchstyle', 'delete', 'selectall']);
      expect(words(menu('Help'))).toEqual(['Tars on GitHub', 'Report an Issue']);
      const viewRoles = rolesOf(menu('View'));
      if (publishedRule) {
        expect(devTools).toBe(false);
        expect(viewRoles).toEqual(['resetzoom', 'zoomin', 'zoomout', 'togglefullscreen']);
        expect(JSON.stringify([shown, mac])).not.toMatch(/devtools|reload/i);
      } else {
        expect(devTools).toBe(true);
        expect(viewRoles).toEqual(['resetzoom', 'zoomin', 'zoomout', 'togglefullscreen', 'reload', 'forcereload', 'toggledevtools']);
      }
      expect(clicked).toBe(true);
      expect(after).toMatch(/^\/settings\/?$/);
      expect(sameDocument).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      await removeHome(home);
    }
  });
}
