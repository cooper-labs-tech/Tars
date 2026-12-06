import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A project's panel on /projects, by the keyboard alone (board 10 of the
 * design review, gap 1, which blocks): it slides over the page on a scrim, so
 * it is a dialog and a layer (`lib/layer-stack`), as `ui/DialogShell` is.
 * With it, gaps 3, 7 and 11: Remove asks first, the disabled Remove says why,
 * the folder button says the platform's word, and the slide honours reduced
 * motion.
 *
 * How it can fail, written before the code:
 * 1. the panel has no dialog role or no name: `getByRole('dialog', { name })`
 *    finds nothing;
 * 2. focus stays on the card's Open under the scrim when the panel opens;
 * 3. Tab, or Shift+Tab, walks out of the panel onto the page behind it;
 * 4. Escape does nothing, or closes the panel under a dialog opened from it
 *    (the confirmation of Remove) instead of that dialog;
 * 5. after Escape, focus is lost (on the body) instead of back on Open, or on
 *    Remove project once its confirmation is gone;
 * 6. Remove takes the project away at once, without asking, or the question
 *    does not name the project; Cancel removes it anyway;
 * 7. the confirmed Remove leaves the project in ~/.tars/projects.json or on
 *    the page;
 * 8. Remove on a folder Tars found by itself is not reachable by the keyboard
 *    (disabled), says why only in a title, or does something when pressed;
 * 9. the folder button says "Finder" where there is none (Windows, Linux);
 * 10. with reduced motion asked for, the panel still slides in: its first
 *     frame is not where it rests. Without it, it does slide (the witness
 *     that the measure can see a slide);
 * 11. a page error on the way.
 * The artefact: values.json (where focus was after each key, the panel's
 * first and resting x with and without reduced motion, projects.json at the
 * end) and a screenshot at each step.
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';
const REASON = 'Only folders you added yourself can be removed';
const SHOW = process.platform === 'darwin' ? 'Show in Finder' : process.platform === 'win32' ? 'Show in Explorer' : 'Show in folder';

/** Claude Code's folder name for a path, written out here rather than imported from the app. */
const claudeFolder = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');

/** The name of the dialog focus is in (its labelledby text, or its label), and what holds focus. */
async function focusIn(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    const dialog = active?.closest('[role="dialog"]') as HTMLElement | null;
    const ids = dialog?.getAttribute('aria-labelledby');
    const name = ids
      ? ids.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim()
      : dialog?.getAttribute('aria-label') ?? null;
    const what = active ? (active.getAttribute('aria-label') || active.textContent || active.tagName).trim().slice(0, 60) : null;
    return { dialog: dialog ? name : null, what };
  });
}

/**
 * Presses Enter on the focused Open and reads, frame by frame, the x of the
 * dialog that appears: its first frame, and where it rests 1.5 s later.
 */
async function openAndMeasure(page: import('@playwright/test').Page, name: string) {
  return page.evaluate(async (name) => {
    const find = () => Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find(d => (d.getAttribute('aria-labelledby') ?? '').split(/\s+/)
        .map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim() === name) ?? null;
    (document.activeElement as HTMLElement | null)?.click();
    const frame = () => new Promise<number>(r => requestAnimationFrame(() => r(performance.now())));
    let first: number | null = null;
    for (let i = 0; i < 120 && first === null; i++) {
      await frame();
      const d = find();
      if (d) first = d.getBoundingClientRect().x;
    }
    await new Promise(r => setTimeout(r, 1500));
    const d = find();
    return { first, rest: d ? d.getBoundingClientRect().x : null, width: window.innerWidth };
  }, name);
}

test('a project\'s panel by keyboard: a dialog that keeps focus, asks before Remove, and honours reduced motion', async () => {
  test.setTimeout(300_000);
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-projects-panel-'));
  const home = process.platform === 'win32' ? fs.realpathSync(made) : made;
  // Added by the user: in projects.json, removable.
  const harbor = path.join(home, 'projects', 'harbor');
  // Found by Tars: a folder Claude Code ran in, not removable.
  const lantern = path.join(home, 'projects', 'lantern');
  fs.mkdirSync(harbor, { recursive: true });
  fs.mkdirSync(lantern, { recursive: true });
  const claude = path.join(home, '.claude', 'projects', claudeFolder(lantern));
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(path.join(claude, '4c1d9e2a-7b3f-4a8e-9d21-6f5e0c3b8a17.jsonl'), `${JSON.stringify({
    type: 'user', sessionId: '4c1d9e2a-7b3f-4a8e-9d21-6f5e0c3b8a17', cwd: lantern, timestamp: '2026-12-01T10:00:00.000Z',
    message: { role: 'user', content: 'hello' },
  })}\n`);
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([harbor]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const seen: Record<string, unknown> = { platform: process.platform };
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31591), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/projects`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 90_000 });
    const card = (name: string) => page.locator('div.bg-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
    await expect(card('harbor')).toHaveCount(1, { timeout: 90_000 });
    await expect(card('lantern')).toHaveCount(1, { timeout: 60_000 });
    await stepShot(page, '01-projects');

    // 8. Remove on a found folder: reachable, says why to a screen reader, does nothing.
    const found = card('lantern').getByRole('button', { name: /^remove$/i });
    await expect(found).toHaveAttribute('aria-disabled', 'true');
    await expect(found).toHaveAccessibleDescription(new RegExp(REASON));
    await found.focus();
    seen.foundRemoveFocused = await focusIn(page);
    expect((seen.foundRemoveFocused as { what: string }).what.toLowerCase()).toBe('remove');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 10, the witness: without reduced motion, the panel slides in.
    await card('lantern').getByRole('button', { name: /^open$/i }).focus();
    seen.motion = await openAndMeasure(page, 'lantern');
    const moved = seen.motion as { first: number | null; rest: number | null };
    expect(moved.first, 'the panel opened as a dialog named lantern').not.toBeNull();
    expect(moved.first! - moved.rest!).toBeGreaterThan(100);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'lantern' })).toHaveCount(0);

    // 10: with reduced motion, its first frame is where it rests.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await card('lantern').getByRole('button', { name: /^open$/i }).focus();
    seen.reducedMotion = await openAndMeasure(page, 'lantern');
    const still = seen.reducedMotion as { first: number | null; rest: number | null };
    expect(still.first).toBe(still.rest);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'lantern' })).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // 1, 2: harbor's panel from its Open, by Enter: a dialog named harbor, focus inside.
    const open = card('harbor').getByRole('button', { name: /^open$/i });
    await open.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByRole('dialog', { name: 'harbor' });
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await focusIn(page)).dialog, { timeout: 10_000 }).toBe('harbor');
    seen.panelOpened = await focusIn(page);
    await stepShot(page, '02-panel');

    // 9. The platform's word for the folder button.
    await expect(panel.getByRole('button', { name: SHOW, exact: true })).toBeVisible();
    if (process.platform !== 'darwin') await expect(panel.getByRole('button', { name: /Finder/ })).toHaveCount(0);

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
    seen.panelTab = await walk('harbor', 25, 'Tab');
    seen.panelShiftTab = await walk('harbor', 25, 'Shift+Tab');

    // 6, 4, 5: Remove project asks, naming harbor; Escape closes the question only, focus back on Remove project.
    const removeProject = panel.getByRole('button', { name: 'Remove project' });
    await removeProject.focus();
    await page.keyboard.press('Enter');
    const ask = page.getByRole('dialog', { name: 'Remove harbor?' });
    await expect(ask).toBeVisible({ timeout: 10_000 });
    await expect.poll(async () => (await focusIn(page)).dialog, { timeout: 10_000 }).toBe('Remove harbor?');
    await stepShot(page, '03-remove-asks');
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(panel).toBeVisible();
    seen.afterAskEscape = await focusIn(page);
    expect(seen.afterAskEscape).toEqual({ dialog: 'harbor', what: 'Remove project' });

    // 4, 5: Escape closes the panel, and focus is back on harbor's Open.
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    seen.afterPanelEscape = await focusIn(page);
    expect((seen.afterPanelEscape as { dialog: string | null }).dialog).toBeNull();
    expect(await open.evaluate(el => el === document.activeElement)).toBe(true);

    // 6. The card's Remove asks too; Cancel keeps harbor.
    const rowRemove = card('harbor').getByRole('button', { name: /^remove$/i });
    await rowRemove.focus();
    await page.keyboard.press('Enter');
    await expect(ask).toBeVisible({ timeout: 10_000 });
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
    await expect(card('harbor')).toHaveCount(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'projects.json'), 'utf8'))).toEqual([harbor]);

    // 7. Confirmed, harbor goes, from the page and from projects.json.
    await rowRemove.focus();
    await page.keyboard.press('Enter');
    await expect(ask).toBeVisible({ timeout: 10_000 });
    await ask.getByRole('button', { name: 'Remove harbor', exact: true }).click();
    await expect(card('harbor')).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => JSON.parse(fs.readFileSync(path.join(dir, 'projects.json'), 'utf8')), { timeout: 10_000 }).toEqual([]);
    seen.projectsJson = JSON.parse(fs.readFileSync(path.join(dir, 'projects.json'), 'utf8'));
    await stepShot(page, '04-removed');

    // 11.
    seen.errors = errors;
    recordValues(seen);
    expect(errors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
