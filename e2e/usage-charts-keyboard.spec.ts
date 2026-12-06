import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, seedSandbox, stepShot, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Usage's three charts (cost, tokens, messages) by the keyboard and for a screen
 * reader, in the real app. Written before the code: on the build before it,
 * the charts are not groups and no bar can take focus, so the first step fails.
 *
 * How it can fail:
 * 1. A bar cannot be reached by Tab: the chart is for the mouse only.
 * 2. Every bar is a tab stop: 14 bars a chart, 42 Tabs to get past three charts.
 * 3. The bar that takes focus shows nothing, or a value other than its hover card's.
 * 4. The arrows, Home and End do not move between bars, or move without the card following.
 * 5. Focus leaves the chart and its card stays up.
 * 6. A screen reader is given no series: a bar has no name, or a name whose value
 *    is not the card's (the day, then the cost, the tokens or the messages).
 * 7. The chart itself has no name, so its bars are heard without saying of what.
 * 8. The bars change at rest: their colour, the latest bar's accent (board 12,
 *    decision 1, is the owner's).
 * 9. The pointer leaving a chart hides every card, though a bar of it has the
 *    focus: the keyboard user loses the value they were reading.
 * 10. A chart's tab stop is a position, not a bar: left on the sixth of 14 days,
 *    it lands on the sixth of 24 hours after the switch, not on the latest.
 *
 * Seed: a Claude transcript with turns today, 2, 5 and 9 days ago.
 * The artefact: a screenshot per step, and values.json with every bar's name.
 */

const DAY = 86_400_000;

function assistant(id: string, at: number, tokens: number): string {
  return JSON.stringify({
    type: 'assistant', requestId: `req_${id}`, timestamp: new Date(at).toISOString(),
    message: { id: `msg_${id}`, model: 'claude-opus-5', usage: {
      input_tokens: tokens, output_tokens: Math.round(tokens / 4), cache_read_input_tokens: tokens * 3, cache_creation_input_tokens: 0,
    } },
  });
}

function seed(home: string, now: number) {
  seedSandbox(home);
  const dir = path.join(home, '.claude', 'projects', '-tmp-usage-keys');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sess-keys.jsonl'), [
    assistant('d0', now - 60_000, 10_000),
    assistant('d0b', now - 120_000, 5_000),
    assistant('d2', now - 2 * DAY, 40_000),
    assistant('d5', now - 5 * DAY, 20_000),
    assistant('d9', now - 9 * DAY, 80_000),
  ].join('\n'));
}

const CHARTS = [
  { name: 'Daily cost, 14 days', value: /^\d{1,2} [A-Z][a-z]{2}: \$\d[\d,]*\.\d\d$/ },
  { name: 'Daily tokens, 14 days', value: /^\d{1,2} [A-Z][a-z]{2}: [\d.]+[kMB]? tokens$/ },
  { name: 'Daily messages, 14 days', value: /^\d{1,2} [A-Z][a-z]{2}: [\d,]+ messages?$/ },
];

/** The card a bar shows, by its text, one line per row; empty when there is none. */
async function cardOf(bar: Locator): Promise<string[]> {
  const card = bar.locator('[data-bar-card]');
  if (await card.count() === 0) return [];
  return (await card.innerText()).split('\n').map(s => s.trim()).filter(Boolean);
}

/** The first line of a card says the day and the value, as the bar's name does. */
function sameValue(name: string, card: string[]): boolean {
  if (card.length === 0) return false;
  const [day, value] = name.split(': ');
  const head = card.join(' ');
  return head.includes(day) && head.includes(value);
}

async function focused(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? { label: el.getAttribute('aria-label'), chart: el.closest('[role="group"]')?.getAttribute('aria-label') ?? null } : null;
  });
}

test('each Usage chart is one tab stop, its bars move by arrow, show their card on focus and are named for a screen reader', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-usage-keys-'));
  seed(home, Date.now());
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31486), DOROTHY_E2E: '1' },
  });
  const errors: string[] = [];
  const values: Record<string, unknown> = {};
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/usage`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('DAILY COST · 14 DAYS', { exact: true })).toBeVisible({ timeout: 60_000 });
    await page.getByRole('radio', { name: '14 days' }).click();

    for (const chart of CHARTS) {
      // 7. The chart is a named group; 6. every bar in it is named, day then value.
      const group = page.getByRole('group', { name: chart.name, exact: true });
      await expect(group).toBeVisible({ timeout: 30_000 });
      const bars = group.getByRole('img');
      await expect(bars).toHaveCount(14);
      const names = await bars.evaluateAll(els => els.map(el => el.getAttribute('aria-label') ?? ''));
      values[chart.name] = names;
      for (const name of names) expect(name, `a bar of ${chart.name}`).toMatch(chart.value);

      // 2. One tab stop per chart, the latest bar.
      const stops = await bars.evaluateAll(els => els.map(el => (el as HTMLElement).tabIndex));
      expect(stops.filter(t => t === 0), `${chart.name}: tab stops`).toHaveLength(1);
      expect(stops[13]).toBe(0);

      // 8. At rest: the latest bar has the accent, the others do not, as before.
      const fills = await bars.evaluateAll(els => els.map(el => getComputedStyle(el.querySelector('[data-bar-fill]') as Element).backgroundColor));
      expect(new Set(fills.slice(0, 13)).size, `${chart.name}: the older bars share one colour`).toBe(1);
      expect(fills[13]).not.toBe(fills[0]);
      values[`${chart.name} fills`] = { older: fills[0], latest: fills[13] };

      // 6. Each name carries the value the bar's own hover card shows.
      for (const i of [0, 4, 9, 11, 13]) {
        await bars.nth(i).hover();
        const card = await cardOf(bars.nth(i));
        expect(sameValue(names[i], card), `${chart.name} bar ${i}: "${names[i]}" against its card ${JSON.stringify(card)}`).toBe(true);
      }
      await page.mouse.move(5, 5);
    }

    // 1. Tab reaches the cost chart's latest bar from the timeframe control.
    await page.getByRole('radio', { name: '14 days' }).focus();
    let at = await focused(page);
    for (let i = 0; i < 40 && at?.chart !== CHARTS[0].name; i++) {
      await page.keyboard.press('Tab');
      at = await focused(page);
    }
    expect(at?.chart, 'Tab reached the cost chart').toBe(CHARTS[0].name);
    const cost = page.getByRole('group', { name: CHARTS[0].name, exact: true }).getByRole('img');
    const costNames = values[CHARTS[0].name] as string[];
    expect(at?.label).toBe(costNames[13]);
    // 3. Its card, as on hover.
    expect(sameValue(costNames[13], await cardOf(cost.nth(13)))).toBe(true);
    await stepShot(page, 'cost-latest-focused');

    // 4. The arrows, Home and End, the card following.
    await page.keyboard.press('ArrowLeft');
    expect((await focused(page))?.label).toBe(costNames[12]);
    expect(sameValue(costNames[12], await cardOf(cost.nth(12)))).toBe(true);
    expect(await cardOf(cost.nth(13))).toEqual([]);
    await page.keyboard.press('Home');
    expect((await focused(page))?.label).toBe(costNames[0]);
    expect(sameValue(costNames[0], await cardOf(cost.nth(0)))).toBe(true);
    await stepShot(page, 'cost-first-focused');
    await page.keyboard.press('ArrowLeft');
    expect((await focused(page))?.label, 'Left at the first bar stays').toBe(costNames[0]);
    await page.keyboard.press('End');
    expect((await focused(page))?.label).toBe(costNames[13]);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    expect((await focused(page))?.label).toBe(costNames[11]);

    // 2 and 5. One Tab leaves the chart for the next one, the card going with the focus.
    await page.keyboard.press('Tab');
    at = await focused(page);
    expect(at?.chart, 'one Tab past the cost chart').toBe(CHARTS[1].name);
    for (let i = 0; i < 14; i++) expect(await cardOf(cost.nth(i)), `cost bar ${i} after Tab`).toEqual([]);
    const tokens = page.getByRole('group', { name: CHARTS[1].name, exact: true }).getByRole('img');
    const tokenNames = values[CHARTS[1].name] as string[];
    expect(at?.label).toBe(tokenNames[13]);
    expect(sameValue(tokenNames[13], await cardOf(tokens.nth(13)))).toBe(true);
    await page.keyboard.press('ArrowLeft');
    expect(sameValue(tokenNames[12], await cardOf(tokens.nth(12)))).toBe(true);
    await stepShot(page, 'tokens-focused');

    // Shift+Tab back into the cost chart lands on the bar it was left on.
    await page.keyboard.press('Shift+Tab');
    expect((await focused(page))?.label).toBe(costNames[11]);

    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    at = await focused(page);
    expect(at?.chart).toBe(CHARTS[2].name);
    const messages = page.getByRole('group', { name: CHARTS[2].name, exact: true }).getByRole('img');
    const messageNames = values[CHARTS[2].name] as string[];
    expect(at?.label).toBe(messageNames[13]);
    expect(sameValue(messageNames[13], await cardOf(messages.nth(13)))).toBe(true);
    await stepShot(page, 'messages-focused');
    await page.keyboard.press('Tab');
    expect((await focused(page))?.chart ?? null).not.toBe(CHARTS[2].name);
    expect(await cardOf(messages.nth(13))).toEqual([]);

    // 9. The pointer over another bar shows that bar's card; leaving, the focused bar's comes back.
    await cost.nth(12).focus();
    expect(sameValue(costNames[12], await cardOf(cost.nth(12)))).toBe(true);
    await cost.nth(5).hover();
    expect(sameValue(costNames[5], await cardOf(cost.nth(5)))).toBe(true);
    await page.mouse.move(5, 5);
    expect(sameValue(costNames[12], await cardOf(cost.nth(12))), 'the focused bar\'s card after the pointer left').toBe(true);
    expect(await cardOf(cost.nth(5))).toEqual([]);

    // 10. Left on the sixth day, the switch to 24 hours puts the stop on the latest hour.
    await cost.nth(5).focus();
    await page.getByRole('radio', { name: '24 hours' }).click();
    const hourly = page.getByRole('group', { name: 'Hourly cost, 24 hours', exact: true }).getByRole('img');
    await expect(hourly).toHaveCount(24, { timeout: 30_000 });
    const hourStops = await hourly.evaluateAll(els => els.map(el => (el as HTMLElement).tabIndex));
    values.hourStops = hourStops;
    expect(hourStops.filter(t => t === 0)).toHaveLength(1);
    expect(hourStops.indexOf(0), 'the hourly cost chart\'s tab stop').toBe(23);
    // The bars grow in one after another: the picture waits for the latest.
    await expect.poll(() => hourly.nth(23).locator('[data-bar-fill]').evaluate(el => el.getBoundingClientRect().height), { timeout: 10_000 }).toBeGreaterThan(0);
    await stepShot(page, 'hourly-after-switch');

    // The seed shows: today holds two replies.
    expect(messageNames[13]).toMatch(/: 2 messages$/);
    expect(errors).toEqual([]);
  } finally {
    recordValues(values);
    await app.close().catch(() => {});
    removeHome(home);
  }
});
