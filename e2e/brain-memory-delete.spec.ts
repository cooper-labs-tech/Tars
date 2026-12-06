import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A project's memory files on Brain, by the keyboard (board 16 of the design
 * review): deleting a file asks first, naming it (the blocking gap: one press
 * deleted it, for good); the editor is named and shows its focus; MEMORY.md's
 * delete, which cannot run, says why to a screen reader.
 *
 * How it can fail, written before the code:
 * 1. delete takes the file away at once, without asking, or the question does
 *    not name the file;
 * 2. focus does not move into the question, or Escape closes the Brain card
 *    under it instead of the question, or leaves focus lost instead of back on
 *    delete;
 * 3. Cancel deletes the file anyway;
 * 4. the confirmed delete leaves the file on disk or in the list;
 * 5. the editor has no name: no textbox named "Contents of debugging.md";
 * 6. focused, the editor shows nothing: its border is the same as at rest, or
 *    not the accent every field takes;
 * 7. MEMORY.md's delete is out of the Tab order, or says why only in a title,
 *    or asks to delete it when pressed;
 * 8. a page error on the way.
 * The artefact: values.json (where focus was after each key, the editor's
 * border at rest and focused, the files on disk after each step) and a
 * screenshot at each step.
 */

const REASON = 'The entrypoint file cannot be deleted';

test('deleting a memory file asks first, the editor is named with a visible focus, and MEMORY.md\'s delete says why', async () => {
  test.setTimeout(300_000);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-brain-delete-')));
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const harbor = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(harbor, { recursive: true });
  const memoryDir = path.join(home, '.claude', 'projects', harbor.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.writeFileSync(path.join(memoryDir, 'MEMORY.md'), '- [Debugging](debugging.md): how the build breaks\n');
  fs.writeFileSync(path.join(memoryDir, 'debugging.md'), 'The build breaks when the cache is stale.\n');
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([harbor]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const onDisk = () => fs.readdirSync(memoryDir).sort();
  const seen: Record<string, unknown> = {};
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31599), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/chats`, { waitUntil: 'domcontentloaded' });
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar.getByRole('navigation', { name: 'Main menu' })).toBeVisible({ timeout: 90_000 });
    await sidebar.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Brain' }).click();
    const brain = page.getByRole('dialog', { name: 'Brain' });
    await expect(brain).toBeVisible({ timeout: 30_000 });
    await brain.locator('[data-memory-row="harbor"]').click();

    /** The name of the dialog focus is in, and what holds focus. */
    const focusIn = () => page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      const dialog = active?.closest('[role="dialog"]') as HTMLElement | null;
      const ids = dialog?.getAttribute('aria-labelledby');
      const name = ids
        ? ids.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim()
        : dialog?.getAttribute('aria-label') ?? null;
      const what = active ? (active.getAttribute('aria-label') || active.textContent || active.tagName).trim().slice(0, 60) : null;
      return { dialog: dialog ? name : null, what };
    });

    // 7. MEMORY.md: its delete is reachable, says why, and asks nothing.
    await brain.getByRole('button', { name: /^MEMORY\.md/ }).first().click();
    const deleteButton = brain.getByRole('button', { name: 'delete', exact: true });
    await expect(deleteButton).toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
    await expect(deleteButton).toHaveAccessibleDescription(new RegExp(REASON));
    await deleteButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: /^Delete MEMORY\.md/ })).toHaveCount(0);
    seen.entrypointDelete = await focusIn();

    // 5, 6. debugging.md's editor: named, and its focus shows as every field's.
    await brain.getByRole('button', { name: /^debugging\.md/ }).first().click();
    const editor = brain.getByRole('textbox', { name: 'Contents of debugging.md' });
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const border = () => editor.evaluate(el => getComputedStyle(el).borderTopColor);
    seen.editorAtRest = await border();
    await editor.focus();
    await page.waitForTimeout(400);
    seen.editorFocused = await border();
    seen.accent = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.borderTopColor = 'var(--primary)';
      probe.style.borderTopStyle = 'solid';
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).borderTopColor;
      probe.remove();
      return color;
    });
    expect(seen.editorFocused).not.toBe(seen.editorAtRest);
    expect(seen.editorFocused).toBe(seen.accent);
    await stepShot(page, '01-editor-focused');

    // 1, 2. delete asks, naming the file; Escape closes the question only, focus back on delete.
    await expect(deleteButton).not.toHaveAttribute('aria-disabled', 'true');
    await deleteButton.focus();
    await page.keyboard.press('Enter');
    const ask = page.getByRole('dialog', { name: 'Delete debugging.md?' });
    await expect(ask).toBeVisible({ timeout: 10_000 });
    await expect.poll(async () => (await focusIn()).dialog, { timeout: 10_000 }).toBe('Delete debugging.md?');
    expect(onDisk()).toEqual(['MEMORY.md', 'debugging.md']);
    await stepShot(page, '02-delete-asks');
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(brain).toBeVisible();
    seen.afterEscape = await focusIn();
    expect(seen.afterEscape).toEqual({ dialog: 'Brain', what: 'delete' });

    // 3. Cancel keeps it.
    await page.keyboard.press('Enter');
    await expect(ask).toBeVisible({ timeout: 10_000 });
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
    expect(onDisk()).toEqual(['MEMORY.md', 'debugging.md']);

    // 4. Confirmed, it goes, from the disk and from the list.
    await deleteButton.focus();
    await page.keyboard.press('Enter');
    await expect(ask).toBeVisible({ timeout: 10_000 });
    await ask.getByRole('button', { name: 'Delete debugging.md', exact: true }).click();
    await expect.poll(onDisk, { timeout: 10_000 }).toEqual(['MEMORY.md']);
    await expect(brain.getByRole('button', { name: /^debugging\.md/ })).toHaveCount(0, { timeout: 10_000 });
    seen.afterDelete = onDisk();
    await stepShot(page, '03-deleted');

    // 8.
    seen.errors = errors;
    recordValues(seen);
    expect(errors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
