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
 *    Escape and a click on the scrim leave the sheet open and the phone waiting (the Audit's N3 on #749);
 * 4. revoke asks once: the first click alone changes nothing; then the phone leaves the list and is told it is
 *    revoked (410);
 * 5. a second phone refused in the sheet is told so, and nothing pairs;
 * 6. forget all asks once: the first click alone changes nothing; then the list is empty;
 * 7. a revoke the registry refuses (the phone was revoked behind the page) says why (the Audit's S1);
 * 8. the page ends any pairing window it cannot show, saying nothing (the Audit's M1): a code shown, another section
 *    and back, and the window has ended, its code refused; a window opened while the page was elsewhere ends as the
 *    page opens.
 * The artefact: values.json (every code, status and right asserted) and a screenshot per step, in the test's output
 * folder; the app's trace with E2E_TRACE=on.
 * Red before the code: Settings has no Remote access section.
 */

type Device = { id: string; name: string; rights: string[] };
const devices = (page: Page) => page.evaluate(() =>
  (window as unknown as { electronAPI: { mobile: { devices: () => Promise<{ ok: boolean; devices?: Device[] }> } } }).electronAPI.mobile.devices());
type Status = { open: boolean; phase?: string; ended?: string };
const pairStatus = (page: Page) => page.evaluate(() =>
  (window as unknown as { electronAPI: { mobile: { pairStatus: () => Promise<Status> } } }).electronAPI.mobile.pairStatus());
/** What an agent or another window could do behind the page: the IPC itself, never the page's controls. */
const behind = <T>(page: Page, call: string, arg?: unknown) => page.evaluate(([c, a]) => {
  const api = (window as unknown as { electronAPI: { mobile: Record<string, (x?: unknown) => Promise<unknown>> } }).electronAPI.mobile;
  return api[c as string](a);
}, [call, arg] as const) as Promise<T>;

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
    // Neither Escape nor a click outside decides.
    await page.keyboard.press('Escape');
    await page.mouse.click(8, 8);
    await expect(sheet).toBeVisible();
    const stillWaiting = await pairStatus(page);
    keep({ afterEscapeAndScrim: stillWaiting });
    expect(stillWaiting).toMatchObject({ open: true, phase: 'pending' });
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
    const afterFirstRevokeClick = await devices(page);
    keep({ afterFirstRevokeClick });
    expect(afterFirstRevokeClick.devices?.map((d) => d.name)).toEqual(['Studio iPhone']);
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

    /** A phone paired through the page, with the rights ticked. */
    const pairThroughPage = async (name: string) => {
      await show.click();
      await expect(codeText).toHaveText(/^[2-9A-HJ-NP-Z]{4}-/);
      const p = new FakePhone({ base, name });
      await p.commit((await codeText.textContent()) ?? '');
      await p.reveal();
      await expect(sheet).toBeVisible();
      await sheet.getByRole('button', { name: 'approve' }).click();
      await p.waitForDecision();
      await expect(page.locator('[data-phone-row]', { hasText: name })).toBeVisible();
      return p;
    };

    // 6. Forget all asks once: the first click alone changes nothing.
    const c = await pairThroughPage('Phone C');
    await page.getByRole('button', { name: 'forget all' }).click();
    const afterFirstForgetClick = await devices(page);
    keep({ afterFirstForgetClick });
    expect(afterFirstForgetClick.devices?.map((d) => d.name)).toEqual(['Phone C']);
    await page.locator('[data-ask]').getByRole('button', { name: 'forget all' }).click();
    await expect(page.getByText('No phone is paired')).toBeVisible();
    expect((await devices(page)).devices).toEqual([]);
    await stepShot(page, '6-forgot-all');

    // 7. A revoke the registry refuses says why: the phone was revoked behind the page between the ask and the yes.
    const d = await pairThroughPage('Phone D');
    const rowD = page.locator('[data-phone-row]', { hasText: 'Phone D' });
    await rowD.getByRole('button', { name: 'revoke' }).click();
    const behindRevoke = await behind<{ ok: boolean }>(page, 'revoke', d.deviceId);
    await page.locator('[data-ask]').getByRole('button', { name: 'revoke' }).click();
    await expect(page.getByText('No such phone.')).toBeVisible();
    keep({ behindRevoke });
    expect(behindRevoke.ok).toBe(true);
    await stepShot(page, '7-revoke-refused');

    // 8. The page ends any pairing window it cannot show (M1). A code shown, another section, and back.
    const nav = page.getByTestId('settings-nav');
    await show.click();
    await expect(codeText).toHaveText(/^[2-9A-HJ-NP-Z]{4}-/);
    const leftCode = (await codeText.textContent()) ?? '';
    await nav.getByText('Telegram', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Telegram' })).toBeVisible();
    await nav.getByText('Remote access', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Remote access' })).toBeVisible();
    await expect.poll(async () => (await pairStatus(page)).open, { timeout: 10_000 }).toBe(false);
    const e = new FakePhone({ base, name: 'Phone E' });
    const leftAndBack = await e.commit(leftCode);
    // A window opened while the page was elsewhere ends as the page opens.
    await nav.getByText('Telegram', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Telegram' })).toBeVisible();
    const opened = await behind<{ ok: boolean; display?: string }>(page, 'pairStart', ['read', 'write', 'answer']);
    await nav.getByText('Remote access', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Remote access' })).toBeVisible();
    await expect.poll(async () => (await pairStatus(page)).open, { timeout: 10_000 }).toBe(false);
    const f = new FakePhone({ base, name: 'Phone F' });
    const openedElsewhere = await f.commit(opened.display ?? '');
    const sheetsAfter = await sheet.count();
    const saidAfter = await page.getByText('You refused the phone: nothing paired.').count();
    keep({ remount: { leftAndBack: leftAndBack.status, openedElsewhere: { started: opened.ok, commit: openedElsewhere.status }, sheetsAfter, saidAfter, status: await pairStatus(page) } });
    expect(leftAndBack.status).toBe(404);
    expect(opened.ok).toBe(true);
    expect(openedElsewhere.status).toBe(404);
    expect(sheetsAfter).toBe(0);
    expect(saidAfter).toBe(0);
    await stepShot(page, '8-remount-ended');

    const unverified = [a, b, c, d].flatMap((p) => p.unverified.map((what) => `${p.name}: ${what}`));
    keep({ unverified });
    expect(unverified).toEqual([]);
  } finally {
    await app.close();
    await removeHome(home);
  }
});
