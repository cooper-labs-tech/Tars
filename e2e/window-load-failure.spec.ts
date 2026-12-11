import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, stepShot } from './fixture.mjs';
import { apiPort } from './ports.mjs';

/**
 * When the window's page does not load, Tars says what failed in one line, with Reload (the owner's decision of 11/12,
 * "Une ligne et Reload", frame 68-72 of the chapter 1 board; core/load-failure.ts). On main the window stayed blank.
 *
 * A test build is not packaged, so it loads its page from the dev server's address, not from app://. That address is
 * made to fail the way app:// fails in a shipped build: nothing answers on it (did-fail-load, as for a missing or
 * unreadable archive), and Reload fails again; then it serves a page, the app's, which Reload must bring back in the
 * same window. app://'s own error statuses (404, 403) are the unit's (__tests__/electron/core/load-failure.test.ts): a
 * test build never serves app://, and the dev server's error pages are left to it.
 *
 * How it can fail, written before the code:
 * W1. A window whose page does not load stays blank.
 * W2. The page does not say the address and Chromium's error.
 * W3. Reload is not a 32 px control, or asks anything but the app's own address.
 * W4. Reload while nothing answers yet does not load again, or leaves the window blank this time.
 * W5. Once the app's address answers, Reload does not bring the app's page back in the same window.
 * W6. The failure page runs a script, or a page error is thrown.
 * Red on main: W1 (the window stays blank, nothing says why). The artefact: values.json (each step's address, line
 * and Reload's box, the requests the address received) and the three screenshots.
 */

async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

test("a window whose page does not load says what failed, and Reload brings the app's page back", async () => {
  test.setTimeout(180_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-load-failure-'));
  fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));

  const port = await freePort();
  const appUrl = `http://127.0.0.1:${port}/`;
  // The main window's page is the address itself; the tray panel's (/tray-panel) and a favicon are kept apart.
  const asked: string[] = [];
  const others: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.url !== '/') { others.push(`${req.method} ${req.url}`); res.writeHead(404); res.end(); return; }
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Tars</title><h1 id="the-app">The app\'s page</h1>');
  });

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: appUrl, DOROTHY_API_PORT: apiPort(31671), DOROTHY_E2E: '1' },
  });
  const errors: string[] = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(String(error)));
    const failure = async () => ({
      address: page.url().slice(0, 30),
      line: (await page.locator('p').first().textContent())?.trim() ?? null,
      reload: await page.getByText('Reload', { exact: true }).evaluate((el) => {
        const box = el.closest('a')!.getBoundingClientRect();
        return { href: el.closest('a')!.getAttribute('href'), height: box.height };
      }),
      scripts: await page.evaluate(() => document.scripts.length),
    });

    // 1. Nothing answers on the app's address: the window says so.
    await expect(page.getByText('Tars could not open its window.')).toBeVisible({ timeout: 60_000 });
    const refused = await failure();
    await stepShot(page, '1-refused');
    recordValues({ appUrl, refused });
    expect(refused.address).toMatch(/^data:text\/html/);
    expect(refused.line).toBe(`${appUrl} · ERR_CONNECTION_REFUSED`);
    expect(refused.reload).toEqual({ href: appUrl, height: 32 });
    expect(refused.scripts).toBe(0);

    // 2. Still nothing answers: Reload loads again (a new document) and the window says so again.
    await page.evaluate(() => { (window as unknown as { __before?: boolean }).__before = true; });
    await page.getByText('Reload', { exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __before?: boolean }).__before === true).catch(() => true), { timeout: 30_000 }).toBe(false);
    await expect(page.getByText('Tars could not open its window.')).toBeVisible({ timeout: 30_000 });
    const again = await failure();
    await stepShot(page, '2-refused-again');
    recordValues({ again });
    expect(again.line).toBe(`${appUrl} · ERR_CONNECTION_REFUSED`);

    // 3. The address serves the app's page: Reload asks it, and brings it, in the same window.
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    await page.getByText('Reload', { exact: true }).click();
    await expect(page.locator('#the-app')).toBeVisible({ timeout: 30_000 });
    await stepShot(page, '3-reloaded');
    const back = { url: page.url(), windows: app.windows().length };
    recordValues({ back, asked: [...asked], others: [...others], errors });
    expect(back.url).toBe(appUrl);
    expect(asked).toEqual(['GET /']);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await removeHome(home);
  }
});
