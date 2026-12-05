import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Three layers, driven by the keyboard alone once the first is open: the
 * Agents card (`NewShell/PageCard`), the templates manager over it, and its
 * New template over that, both `ui/DialogShell`. The review's gap 3: the one
 * dialog of the app serves twenty, and the keyboard and a screen reader must
 * be able to use each. The layer logic is pinned on its own in
 * __tests__/lib/layer-stack.test.ts and the dialog's part in
 * __tests__/components/dialog-shell.test.tsx; this spec reads what only the
 * window shows: where focus is, and what the dialog is called.
 *
 * How it can fail, written before the code:
 * 1. a dialog has no name a screen reader reads (`aria-labelledby` missing or
 *    pointing nowhere): `getByRole('dialog', { name })` finds nothing;
 * 2. focus stays on the page under the dialog when it opens;
 * 3. Tab, or Shift+Tab, walks out of the top layer (a dialog, or the card once
 *    nothing is over it) onto the layer under it or the page;
 * 4. Escape closes every layer at once, or the bottom one;
 * 5. after Escape, focus is lost (on the body) instead of back on the control
 *    that opened the dialog;
 * 6. once the top dialog has closed, Escape no longer closes the next one;
 * 7. a page error on the way;
 * 8. the card, closed, leaves focus nowhere: the More menu item that opened
 *    it went with the menu, and focus must be back on More (board 2).
 * Red on #774's 3690e9d3ed at 1: the dialogs have no name. The artefact:
 * values.json (the layer focus was in after each key, and what held it), and
 * a screenshot at each layer.
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';

/** The name of the dialog focus is in (its labelledby text, or its label), and what holds focus. */
async function focusIn(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    const dialog = active?.closest('[role="dialog"]') as HTMLElement | null;
    const ids = dialog?.getAttribute('aria-labelledby');
    const name = ids
      ? ids.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim()
      : dialog?.getAttribute('aria-label') ?? null;
    const what = active ? (active.getAttribute('aria-label') || active.textContent || active.getAttribute('placeholder') || active.tagName).trim().slice(0, 60) : null;
    return { dialog: dialog ? name : null, what, tag: active?.tagName ?? null };
  });
}

test('stacked dialogs by keyboard: focus moves in, stays in, comes back, and Escape closes the top one only', async () => {
  test.setTimeout(300_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-dialog-keyboard-'));
  const project = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(project, { recursive: true });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const seen: Record<string, unknown> = {};
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31590), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/home`, { waitUntil: 'domcontentloaded' });
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar.getByRole('navigation', { name: 'Main menu' })).toBeVisible({ timeout: 90_000 });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 30_000 });

    // The first layer: the Agents card.
    await sidebar.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Agents' }).click();
    const card = page.getByRole('dialog', { name: 'Agents' });
    const opener = card.getByRole('button', { name: 'Templates', exact: true });
    await expect(opener).toBeVisible({ timeout: 60_000 });

    // The second, from the keyboard. 1: named by its title. 2: focus inside it.
    await opener.focus();
    await page.keyboard.press('Enter');
    const manager = page.getByRole('dialog', { name: 'Agent templates' });
    await expect(manager).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await focusIn(page)).dialog, { timeout: 10_000 }).toBe('Agent templates');
    seen.managerOpened = await focusIn(page);
    await stepShot(page, '01-manager');

    // 3. Round its controls both ways, past each end: always inside it.
    const walk = async (expected: string, presses: number, k: string) => {
      const trail: Array<string | null> = [];
      for (let i = 0; i < presses; i++) {
        await page.keyboard.press(k);
        const at = await focusIn(page);
        trail.push(at.what);
        expect(at.dialog, `${k} ${i + 1}: focus left "${expected}" for ${at.what}`).toBe(expected);
      }
      return trail;
    };
    seen.managerTab = await walk('Agent templates', 25, 'Tab');
    seen.managerShiftTab = await walk('Agent templates', 25, 'Shift+Tab');

    // The third, from its own button, by the keyboard.
    const newTemplate = manager.getByRole('button', { name: '+ New template' });
    await newTemplate.focus();
    await page.keyboard.press('Enter');
    const form = page.getByRole('dialog', { name: 'New template' });
    await expect(form).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await focusIn(page)).dialog, { timeout: 10_000 }).toBe('New template');
    seen.formOpened = await focusIn(page);
    seen.formTab = await walk('New template', 40, 'Tab');
    seen.formShiftTab = await walk('New template', 40, 'Shift+Tab');
    await stepShot(page, '02-new-template');

    // 4, 5: Escape closes New template only, and focus is back on what opened it.
    await page.keyboard.press('Escape');
    await expect(form).toHaveCount(0);
    await expect(manager).toBeVisible();
    await expect(card).toBeVisible();
    const back1 = await focusIn(page);
    seen.afterFirstEscape = back1;
    expect(back1.dialog).toBe('Agent templates');
    expect(back1.what).toBe('+ New template');
    await stepShot(page, '03-back-on-manager');

    // 6: the next Escape closes the manager, and focus is back on Templates, in the card.
    await page.keyboard.press('Escape');
    await expect(manager).toHaveCount(0);
    await expect(card).toBeVisible();
    const back2 = await focusIn(page);
    seen.afterSecondEscape = back2;
    expect(back2.dialog).toBe('Agents');
    expect(back2.what).toBe('Templates');
    // 3, for the card: the top layer again, Tab and Shift+Tab stay in it.
    seen.cardTab = await walk('Agents', 30, 'Tab');
    seen.cardShiftTab = await walk('Agents', 30, 'Shift+Tab');

    // 8. The card closes on the last Escape, and focus is back on More: its menu item is gone with the menu.
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    const back3 = await focusIn(page);
    seen.afterThirdEscape = back3;
    expect(back3.dialog).toBeNull();
    expect(back3.what).toBe('More');
    await stepShot(page, '04-all-closed');

    // 7.
    seen.errors = errors;
    recordValues(seen);
    expect(errors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
