import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hideDevIndicator, launchSandboxed, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Tars opens on Home at launch (JeanBrasse, 06/12, the launch page board), and
 * the Workspace, the terminals grid, stays at `/`, one icon or Cmd+1 away.
 * Frames: `B · Home` and `B · Workspace` (design/modern-a.pen).
 *
 * The main process picks the window's first page, so that is where this reads
 * it. DOROTHY_DEV_URL, when set, is loaded as given, as every other spec relies
 * on; this one leaves it unset in its first test, so the window takes the app's
 * own launch page, and reads the address the main process gave it. That page
 * is on the default dev server, port 3000, where a developer's
 * `npm run electron:dev` or an agent's `next dev` may be answering: the test
 * preloads e2e/block-dev-port.cjs, which cancels every request to port 3000
 * before the app's code runs, so nothing from there renders in the sandbox,
 * and the window keeps the address it was given.
 *
 * What can fail, written before the code:
 * 1. the window opens on `/`, the Workspace, as before 06/12 (red on #774's
 *    3690e9d3ed: its address ends in `/`);
 * 2. the window opens on some other page, or on none;
 * 3. opened on Home, the Home icon is not the current page;
 * 4. Cmd+1 (Ctrl+1 on Windows) no longer reaches the Workspace at `/`;
 * 5. the Workspace icon no longer opens `/`, or does not become current;
 * 6. a page error on the way.
 *
 * The artefact: values.json with the launch address and each address reached,
 * and a screenshot of Home at launch and of the Workspace after Cmd+1.
 */

/** The launch splash, over the page on every document load until its checks answer (4 s at most). */
const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';

/** A home with nothing in it: no agents, no projects, nothing started at launch. */
function emptyHome(prefix: string): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), '[]');
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  return home;
}

test('the window opens on Home at launch, its address /home, as the main process gives it', async () => {
  test.setTimeout(120_000);
  const home = emptyHome('dorothy-e2e-launch-home-');
  // No DOROTHY_DEV_URL: the app's own launch page (the fixture passes none of the runner's on).
  // Port 3000 blocked from the first request on, whatever serves it on this machine.
  const block = `--require ${JSON.stringify(path.resolve('e2e/block-dev-port.cjs'))}`;
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_API_PORT: apiPort(31586), DOROTHY_E2E: '1', NODE_OPTIONS: block },
  });
  try {
    await app.firstWindow();
    const address = () => app.evaluate(({ BrowserWindow }) => {
      // The main window, not the tray's panel, which loads /tray-panel of the same server.
      const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL() !== '' && !w.webContents.getURL().includes('/tray-panel'));
      return win ? win.webContents.getURL() : '';
    });
    // 1, 2: the address the main process loaded, read once it has one (a failed load keeps it).
    await expect.poll(address, { timeout: 30_000 }).toMatch(/^http:\/\/localhost:\d+\//);
    const launched = await address();
    const blocked = await app.evaluate(() => (globalThis as { __blockedDevPort?: string[] }).__blockedDevPort ?? null);
    recordValues({ launched, blocked });
    expect(new URL(launched).pathname, 'the launch page is Home').toMatch(/^\/home\/?$/);
    // The page was asked for and never loaded: nothing serving port 3000 rendered in the sandbox.
    expect(blocked, 'the port 3000 block was armed').not.toBeNull();
    expect(blocked, 'the launch page request was cancelled').toContain(launched);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});

test('opened on Home, Home is current, and Cmd+1 and the Workspace icon still reach the Workspace at /', async () => {
  test.setTimeout(300_000);
  const home = emptyHome('dorothy-e2e-launch-home-ui-');
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: `${DEV_URL}/home`, DOROTHY_API_PORT: apiPort(31588), DOROTHY_E2E: '1' },
  });
  const pageErrors: string[] = [];
  const seen: Record<string, unknown> = {};
  try {
    const page = await app.firstWindow();
    await hideDevIndicator(page);
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 60_000 });

    // 3. Home, its icon the current page.
    const menu = page.getByRole('complementary', { name: 'Sidebar' }).getByRole('navigation', { name: 'Main menu' });
    const homeIcon = menu.getByRole('link', { name: 'Home', exact: true });
    const workspaceIcon = menu.getByRole('link', { name: 'Workspace', exact: true });
    await expect(page).toHaveURL(/\/home\/?$/, { timeout: 60_000 });
    await expect(homeIcon).toHaveAttribute('aria-current', 'page', { timeout: 90_000 });
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
    seen.atLaunch = new URL(page.url()).pathname;
    await stepShot(page, '01-home-at-launch');

    // 4. Cmd+1 (Ctrl+1 is the same digit on every system: pageShortcutDigit), from the page, not a field.
    await main.getByRole('heading', { level: 1 }).click();
    await page.keyboard.press('Control+1');
    await expect(page).toHaveURL(new RegExp('^' + DEV_URL + '/?$'), { timeout: 30_000 });
    await expect(workspaceIcon).toHaveAttribute('aria-current', 'page');
    await expect(homeIcon).not.toHaveAttribute('aria-current', 'page');
    seen.afterDigit = new URL(page.url()).pathname;
    await stepShot(page, '02-workspace-after-digit');

    // 5. Home again from its icon, then the Workspace from its own.
    await homeIcon.click();
    await expect(page).toHaveURL(/\/home\/?$/);
    await workspaceIcon.click();
    await expect(page).toHaveURL(new RegExp('^' + DEV_URL + '/?$'));
    await expect(workspaceIcon).toHaveAttribute('aria-current', 'page');
    seen.afterIcon = new URL(page.url()).pathname;

    recordValues(seen);
    // 6.
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
