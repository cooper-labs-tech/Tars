import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CHANGELOG, LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * What's New, as a screen reader moves through it (board 21 of the design
 * review): each release's version is a heading of level 2, so the releases
 * are landmarks to jump between, and the page looks as it did.
 *
 * How it can fail, written before the code:
 * 1. a version is not a heading (a span), or a heading of another level;
 * 2. a release has no heading, or a heading names something else than its
 *    version (the "new" mark or the date folded into it);
 * 3. the heading looks different from the version it was: the base style of
 *    an h2 (its size, weight, family, spacing or margins) wins over the
 *    version's own classes. Measured against a span with the same classes,
 *    put beside it in the page;
 * 4. a page error on the way.
 * The artefact: values.json (the headings read, and each style property of
 * the heading against the span's) and a screenshot.
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';
const PROPS = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'color', 'marginTop', 'marginBottom', 'display'] as const;

test('each What\'s New release is a level 2 heading that looks as the version did', async () => {
  test.setTimeout(240_000);
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-whats-new-'));
  const home = process.platform === 'win32' ? fs.realpathSync(made) : made;
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const seen: Record<string, unknown> = { releases: CHANGELOG.length };
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31597), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/whats-new`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'What\'s New', exact: true })).toBeVisible({ timeout: 60_000 });

    // 1, 2: one level 2 heading per release, named by its version, in order.
    // The window holds level 2 headings of its own: count those named as a version.
    const headings = page.getByRole('heading', { level: 2 }).filter({ hasText: /^\s*\d+\.\d+\.\d+\s*$/ });
    await expect(headings).toHaveCount(CHANGELOG.length, { timeout: 30_000 });
    seen.headings = (await headings.allTextContents()).map(t => t.trim());
    expect(seen.headings).toEqual(CHANGELOG.map(r => r.version));

    // 3: the newest release's heading against a span of the same classes, beside it.
    seen.style = await page.evaluate(([props, newest]) => {
      const h = Array.from(document.querySelectorAll('h2')).find(el => el.textContent?.trim() === newest) as HTMLElement;
      const span = document.createElement('span');
      span.className = h.className;
      span.textContent = h.textContent;
      h.parentElement!.insertBefore(span, h.nextSibling);
      const a = getComputedStyle(h);
      const b = getComputedStyle(span);
      const out: Record<string, [string, string]> = {};
      for (const p of props) out[p] = [a[p as keyof CSSStyleDeclaration] as string, b[p as keyof CSSStyleDeclaration] as string];
      const box = [h.getBoundingClientRect().height, span.getBoundingClientRect().height];
      span.remove();
      return { props: out, heights: box };
    }, [[...PROPS], CHANGELOG[0].version] as const);
    const style = seen.style as { props: Record<string, [string, string]>; heights: [number, number] };
    for (const p of PROPS) {
      // An inline span and the heading differ in display by nature; the rest must match.
      if (p === 'display') continue;
      expect(style.props[p][0], `${p} of the heading`).toBe(style.props[p][1]);
    }
    expect(style.heights[0]).toBe(style.heights[1]);
    await stepShot(page, '01-whats-new');

    // 4.
    seen.errors = errors;
    recordValues(seen);
    expect(errors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
