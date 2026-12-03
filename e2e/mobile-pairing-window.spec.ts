import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { FakePhone } from './fake-phone.mjs';

/**
 * Settings, Integrations, Remote access: the window's side of a phone's pairing (reports/mobile/PLAN.md, PR 2; frames
 * `Remote access · Settings, Integrations` and its states in design/tars-redesign.pen).
 *
 * The real app on a sandbox HOME, driven through the page only, as the owner would; the phone's side through
 * `e2e/fake-phone.mjs` over HTTP to the sandbox's API port. Pairing windows last 20 s here (DOROTHY_PAIR_WINDOW_MS).
 *
 * Asserted:
 * 1. the three rights are ticked by default; with none ticked, "show a code" is off and says why;
 * 2. with read and answer ticked, "show a code" shows the code to type (XXXX-XXXX-XXXX) and the QR the main process
 *    drew, in an <img> whose source is a data:image/svg+xml URL, and no inline <svg> beside it; and the limit's
 *    words, as Tars gives them;
 * 3. a phone that types that code and reveals its keys opens the approval sheet, which shows the phone's name, the
 *    comparison code the phone computes, and the limit's words; approve pairs it, the phone is told so, and the list
 *    shows it with read and answer, which is what the registry holds;
 * 4. revoke asks once, then the phone leaves the list and is told it is revoked (410);
 * 5. a second phone refused in the sheet is told so, and nothing pairs;
 * 6. forget all asks once, then the list is empty.
 * The artefact: values.json (every code, status and right asserted) and a screenshot per step, in the test's output
 * folder; the app's trace with E2E_TRACE=on.
 * Red before the code: Settings has no Remote access section.
 */

type Device = { id: string; name: string; rights: string[] };
const devices = (page: Page) => page.evaluate(() =>
  (window as unknown as { electronAPI: { mobile: { devices: () => Promise<{ ok: boolean; devices?: Device[] }> } } }).electronAPI.mobile.devices());

test('the Remote access page pairs a phone with the rights ticked, approves it by its code, and revokes it', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-mobile-window-'));
  fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false }));
  const port = apiPort(31545);
  const base = `http://127.0.0.1:${port}`;
  const values: Record<string, unknown> = { home, port };
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };

  const app: ElectronApplication = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_PAIR_WINDOW_MS: '20000' },
  });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/settings?section=remote-access`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => fetch(`${base}/api/health`).then((r) => r.status).catch(() => 0), { timeout: 60_000 }).toBe(200);

    // 1. The rights: all three ticked by default; none ticked, no code.
    const read = page.getByRole('checkbox', { name: 'Read your chats' });
    const write = page.getByRole('checkbox', { name: 'Write to your agents' });
    const answer = page.getByRole('checkbox', { name: 'Answer asks and questions' });
    const show = page.getByRole('button', { name: 'show a code' });
    await expect(page.getByRole('heading', { name: 'Remote access' })).toBeVisible({ timeout: 60_000 });
    const byDefault = [await read.isChecked(), await write.isChecked(), await answer.isChecked()];
    keep({ byDefault });
    expect(byDefault).toEqual([true, true, true]);
    await stepShot(page, '1-rights-by-default');
    await read.uncheck(); await write.uncheck(); await answer.uncheck();
    await expect(show).toBeDisabled();
    await expect(page.getByText('Choose what the phone may do: read, write, answer.')).toBeVisible();
    await stepShot(page, '1-nothing-ticked');

    // 2. Read and answer: the code, the QR as an image, the limit's words.
    await read.check(); await answer.check();
    await show.click();
    const codeText = page.locator('[data-pair-code]');
    await expect(codeText).toHaveText(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    const code = (await codeText.textContent()) ?? '';
    const qr = page.locator('img[data-pair-qr]');
    await expect(qr).toBeVisible();
    const qrSrc = (await qr.getAttribute('src')) ?? '';
    const qrDrawn = await qr.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
    const inlineSvg = await page.locator('[data-pair-code-row] svg').count();
    const limitOnPage = (await page.locator('[data-pair-limit]').first().textContent()) ?? '';
    keep({ code, qrSrcStart: qrSrc.slice(0, 26), qrDrawn, inlineSvg, limitOnPage });
    expect(qrSrc.startsWith('data:image/svg+xml')).toBe(true);
    expect(qrDrawn).toBe(true);
    expect(inlineSvg).toBe(0);
    expect(limitOnPage).toMatch(/approve other agents' permission requests/);
    await stepShot(page, '2-code-shown');

    // 3. A phone types the code: the sheet, its comparison code, approve.
    const a = new FakePhone({ base, name: 'Studio iPhone' });
    const committed = await a.commit(code);
    const revealed = await a.reveal();
    const sheet = page.getByRole('dialog').filter({ hasText: 'A phone asks to pair' });
    await expect(sheet).toBeVisible();
    const shown = (await sheet.locator('[data-pair-comparison]').textContent()) ?? '';
    const limitInSheet = (await sheet.locator('[data-pair-limit]').textContent()) ?? '';
    keep({ a: { commit: committed.status, reveal: revealed.status, shown, onPhone: a.comparison() }, limitInSheet });
    expect(committed.status).toBe(200);
    expect(revealed.status).toBe(200);
    await expect(sheet.getByText('Studio iPhone')).toBeVisible();
    expect(shown).toBe(a.comparison());
    expect(limitInSheet).toMatch(/approve other agents' permission requests/);
    await stepShot(page, '3-sheet');
    await sheet.getByRole('button', { name: 'approve' }).click();
    const decided = await a.waitForDecision();
    await expect(sheet).toBeHidden();
    const row = page.locator('[data-phone-row]', { hasText: 'Studio iPhone' });
    await expect(row).toBeVisible();
    await expect(row).toContainText('may read, answer');
    const held = await devices(page);
    keep({ a: { ...(values.a as object), decision: decided.body }, held });
    expect(decided.body).toMatchObject({ state: 'approved' });
    expect(held.devices?.map((d) => [d.name, d.rights])).toEqual([['Studio iPhone', ['read', 'answer']]]);
    await stepShot(page, '3-paired');

    // 4. Revoke asks once; the phone is told.
    await row.getByRole('button', { name: 'revoke' }).click();
    await stepShot(page, '4-revoke-asks');
    await page.locator('[data-ask]').getByRole('button', { name: 'revoke' }).click();
    await expect(row).toBeHidden();
    // A proof dated in Tars's first minute is refused unsigned (401, the Audit's L2 on #747): asked until it is over.
    let afterRevoke = await a.request('GET', '/api/mobile/v1/state');
    await expect.poll(async () => (afterRevoke = await a.request('GET', '/api/mobile/v1/state')).status, { timeout: 90_000, intervals: [2_000] }).not.toBe(401);
    keep({ revoked: { status: afterRevoke.status, body: afterRevoke.body } });
    expect(afterRevoke.status).toBe(410);
    await stepShot(page, '4-revoked');

    // 5. A second phone refused in the sheet: told so, nothing pairs.
    await show.click();
    await expect(codeText).toHaveText(/^[2-9A-HJ-NP-Z]{4}-/);
    const b = new FakePhone({ base, name: 'Unknown phone', platform: 'android' });
    await b.commit((await codeText.textContent()) ?? '');
    await b.reveal();
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'refuse' }).click();
    const refused = await b.waitForDecision();
    await expect(page.getByText('You refused the phone: nothing paired.')).toBeVisible();
    const afterRefuse = await devices(page);
    keep({ b: { decision: refused.body }, afterRefuse });
    expect(refused.body).toMatchObject({ state: 'refused' });
    expect(afterRefuse.devices).toEqual([]);
    await stepShot(page, '5-refused');

    // 6. Forget all asks once.
    await page.getByRole('button', { name: 'forget all' }).click();
    await page.locator('[data-ask]').getByRole('button', { name: 'forget all' }).click();
    await expect(page.getByText('No phone is paired')).toBeVisible();
    await stepShot(page, '6-forgot-all');

    const unverified = [a, b].flatMap((p) => p.unverified.map((what) => `${p.name}: ${what}`));
    keep({ unverified });
    expect(unverified).toEqual([]);
  } finally {
    await app.close();
    await removeHome(home);
  }
});
