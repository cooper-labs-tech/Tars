import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * What's New, marked as seen. More carries a dot, and so does its What's New row, while the changelog has a release the
 * person has not opened (src/hooks/useWhatsNewBadge.ts reads `tars_whats_new_last_seen`); opening What's New writes the
 * latest release's id under that key and tells the sidebar (src/app/whats-new/page.tsx, the `whats-new-seen` event).
 * Every other spec writes the key itself before the page loads (markWhatsNewSeen in e2e/fixture.mjs), so none of them
 * reads what What's New writes. This one starts with the key unset.
 *
 * How it can fail:
 * 1. a profile that never opened What's New shows no dot on More, or none on its What's New row: nothing says a
 *    release came in (and the steps below would pass on a dot that was never there);
 * 2. opening What's New leaves the dot on More: the page does not write the key, writes another value than the latest
 *    release's id, or does not tell the sidebar, which keeps its dot until the page is read again;
 * 3. after a reload the dot is back: the key was not kept;
 * 4. an uncaught error in the page.
 * The dot is counted inside the sidebar's More button found by CSS, not by role: an open dialog may hide the sidebar from
 * the accessibility tree, and a role locator would then find no button and count no dot. The button itself is counted
 * at every step, so a dot can only be missing from a button that is there. More is the sidebar's one menu button that
 * is named "More" by its label (direction B) or has no label at all (#653's line, where its text names it): the chats'
 * Project filter and each chat's Actions are menu buttons too, both labelled.
 *
 * Red on a mutant of src/app/whats-new/page.tsx that never writes the key (step 2: the dot stays), and on one that never
 * sends the event (step 2: the dot stays until a reload).
 * The artefact: values.json (the key before, after and after the reload, the dots counted), a screenshot per step.
 * Re-run:
 *   npx tsc -p electron/tsconfig.json && npx playwright test e2e/whats-new-seen.spec.ts
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';

test(`opening what's new clears more's dot, and a reload keeps it cleared`, async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-whats-new-seen-'));
  const project = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(project, { recursive: true });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: 'wn-builder', name: 'Harbor Builder', character: 'robot', provider: 'claude', role: 'worker', projectPath: project,
    skills: [], status: 'idle', createdAt: '2026-12-06T08:00:00.000Z', lastActivity: '2026-12-06T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const seen: Record<string, unknown> = { key: WHATS_NEW_STORAGE_KEY, latest: LATEST_RELEASE.id };
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31588), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await page.setViewportSize({ width: 1440, height: 900 });
    const shellReady = async () => {
      await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByRole('navigation', { name: 'Main menu' }))
        .toBeVisible({ timeout: 90_000 });
      await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 30_000 });
    };
    await page.goto(`${DEV_URL}/chats`, { waitUntil: 'domcontentloaded' });
    await shellReady();
    const more = page.locator('aside[aria-label="Sidebar"] button[aria-haspopup="menu"]:is([aria-label="More"], :not([aria-label]))');
    const moreDot = more.locator('span.bg-primary');
    const stored = () => page.evaluate((k) => localStorage.getItem(k), WHATS_NEW_STORAGE_KEY);

    // 1. Never opened: the key is unset, More has its dot, and so has its What's New row.
    seen.keyBefore = await stored();
    expect(seen.keyBefore).toBeNull();
    await expect(more).toHaveCount(1);
    await expect(moreDot).toHaveCount(1, { timeout: 15_000 });
    await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'More' }).click();
    const row = page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: "What's New" });
    await expect(row.locator('span.bg-primary')).toHaveCount(1);
    seen.dots1 = { more: await moreDot.count(), row: await row.locator('span.bg-primary').count() };
    await stepShot(page, '1-dot-on-more');

    // 2. What's New opened: More's dot goes without the page read again, and the key holds the latest release's id.
    await row.click();
    await expect(page.getByRole('dialog', { name: "What's New" })).toBeVisible({ timeout: 30_000 });
    await expect(more).toHaveCount(1);
    await expect(moreDot).toHaveCount(0, { timeout: 10_000 });
    seen.keyAfter = await stored();
    expect(seen.keyAfter).toBe(String(LATEST_RELEASE.id));
    await stepShot(page, '2-whats-new-open');

    // 3. Read again: the key is kept, and More has no dot.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await shellReady();
    await expect(more).toHaveCount(1);
    seen.keyAfterReload = await stored();
    expect(seen.keyAfterReload).toBe(String(LATEST_RELEASE.id));
    await expect(moreDot).toHaveCount(0);
    seen.dots3 = { more: await moreDot.count() };
    await stepShot(page, '3-after-reload');

    // 4.
    seen.errors = errors;
    expect(errors).toEqual([]);
  } finally {
    recordValues(seen);
    await app.close().catch(() => {});
    removeHome(home);
  }
});
