import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, stepShot, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * External links open only as web pages (`electron/utils/external-url.ts`). The real app on a sandbox HOME, its
 * shell.openExternal stood in for in the main process, so the run records what Tars would have handed the system and
 * opens nothing. Asserted:
 * 1. The window's channel (`updates.openExternal`, app:openExternal), as Settings and the update banner call it: an
 *    https: page opens and answers success; a file: URL, another app's scheme, a script, an http: download and a URL
 *    with a user and a password answer no success and reach nothing.
 * 2. A window the page opens (window.open, as a link with target _blank does: the vault's and the reports' links):
 *    an https: or http: page goes to the browser, nothing else does, and no window opens.
 * 3. A link the window itself follows: the same, and the window stays on Tars.
 * In 2 and 3 a last https: page follows the others, and the run waits for it: the main process takes them in order,
 * so every one before it was decided by then.
 * Red at 58f2863b44, the build before this change, from step 1.
 * The artefact: values.json (what each call answered, what reached the system, the window's address after), the
 * screenshots, and with E2E_TRACE=on the app's trace.
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';
const REFUSED = ['file:///etc/hosts', 'tars-e2e-scheme://open?x=1', 'https://user:secret@example.com/', 'javascript:void(0)'];

async function standInForOpenExternal(app: ElectronApplication) {
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __e2eExternal: string[] };
    g.__e2eExternal = [];
    shell.openExternal = (async (u: string) => { g.__e2eExternal.push(u); }) as typeof shell.openExternal;
  });
}
const reached = (app: ElectronApplication) => app.evaluate(() => [...(globalThis as unknown as { __e2eExternal: string[] }).__e2eExternal]);

/** Every URL of `urls` through `way`, then a last https: page, waited for; what reached the system meanwhile. */
async function inOrder(app: ElectronApplication, way: (url: string) => Promise<void>, urls: string[], last: string) {
  const before = (await reached(app)).length;
  for (const url of [...urls, last]) await way(url);
  await expect.poll(async () => (await reached(app)).includes(last), { timeout: 15_000 }).toBe(true);
  return (await reached(app)).slice(before);
}

const windowOpen = (page: Page) => (url: string) => page.evaluate((u) => { window.open(u, '_blank'); }, url);
const follow = (page: Page) => (url: string) => page.evaluate((u) => {
  const a = document.createElement('a');
  a.href = u;
  document.body.appendChild(a);
  a.click();
  a.remove();
}, url);

test('external links open only as web pages: the channel takes https:, the window https: and http:, nothing else reaches the system', async () => {
  test.setTimeout(180_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-external-links-'));
  fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tars', 'projects.json'), '[]');
  fs.writeFileSync(path.join(home, '.tars', 'agents.json'), '[]');
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31571), DOROTHY_E2E: '1' },
  });
  const errors: string[] = [];
  try {
    await standInForOpenExternal(app);
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/settings`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 60_000 });
    await stepShot(page, '01-settings');

    // 1. The channel.
    const page1 = 'https://example.com/releases/latest';
    const answered: Record<string, unknown> = {};
    for (const url of [page1, 'http://example.com/Tars.dmg', ...REFUSED]) {
      answered[url] = await page.evaluate((u) => window.electronAPI!.updates.openExternal(u), url);
    }
    const channel = await reached(app);
    keep({ channel: { answered, reached: channel } });
    expect(channel, 'the channel hands the system the https: page alone').toEqual([page1]);
    expect(answered[page1]).toEqual({ success: true });
    for (const url of ['http://example.com/Tars.dmg', ...REFUSED]) expect(answered[url], url).toEqual({ success: false });

    // 2. A window the page opens.
    const opens = await inOrder(app, windowOpen(page), ['https://example.com/page', 'http://example.com/plain', ...REFUSED], 'https://example.com/after-open');
    keep({ windowOpen: opens });
    expect(opens, 'a new window hands the system the web pages alone').toEqual(['https://example.com/page', 'http://example.com/plain', 'https://example.com/after-open']);
    expect(app.windows().length, 'no window opened').toBe(1);

    // 3. A link the window follows.
    const follows = await inOrder(app, follow(page), ['https://example.com/link', 'http://example.com/link', ...REFUSED.filter(u => !u.startsWith('javascript:'))], 'https://example.com/after-link');
    keep({ follow: follows, windowUrlAfter: page.url() });
    expect(follows, 'a link the window follows hands the system the web pages alone').toEqual(['https://example.com/link', 'http://example.com/link', 'https://example.com/after-link']);
    expect(page.url().startsWith(DEV_URL), 'the window stays on Tars').toBe(true);
    await stepShot(page, '02-after');

    keep({ pageErrors: errors });
    // Chromium itself refuses a file: URL from a web page, before the main process sees it, and says so here.
    expect(errors.filter((e) => e !== 'console.error: Not allowed to load local resource: file:///etc/hosts'), errors.join('\n')).toEqual([]);
  } finally {
    await app.close().catch(() => { /* gone */ });
    await removeHome(home);
  }
});
