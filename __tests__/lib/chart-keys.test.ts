/**
 * The keys that move between the bars of a Usage chart, and the name a chart
 * gives a screen reader (src/lib/chart-keys.ts). Written before the code.
 *
 * How it can fail:
 * 1. An arrow moves the wrong way: Right or Down going back, Left or Up going on.
 * 2. An arrow at either end runs off the chart (an index of -1 or of count),
 *    or wraps round to the other end, so the latest bar is one key from the oldest.
 * 3. Home and End land anywhere but the first and the latest bar.
 * 4. A key that is not the chart's is taken: Tab, Enter or a letter returns an
 *    index, the page calls preventDefault on it, and Tab no longer leaves the chart.
 * 5. An empty chart returns an index anyway, for a bar that does not exist.
 * 6. The chart's name is the caption as it is shown, in capitals ("DAILY COST ·
 *    14 DAYS"), which a screen reader spells out or shouts, or loses the length.
 */
import { describe, expect, it } from 'vitest';
import { barAfterKey, chartName } from '@/lib/chart-keys';

describe('barAfterKey', () => {
  it('moves on with Right and Down, back with Left and Up (1)', () => {
    expect(barAfterKey(5, 'ArrowRight', 14)).toBe(6);
    expect(barAfterKey(5, 'ArrowDown', 14)).toBe(6);
    expect(barAfterKey(5, 'ArrowLeft', 14)).toBe(4);
    expect(barAfterKey(5, 'ArrowUp', 14)).toBe(4);
  });

  it('stops at either end, without wrapping (2)', () => {
    expect(barAfterKey(13, 'ArrowRight', 14)).toBe(13);
    expect(barAfterKey(0, 'ArrowLeft', 14)).toBe(0);
    expect(barAfterKey(0, 'ArrowUp', 1)).toBe(0);
  });

  it('goes to the first bar with Home and the latest with End (3)', () => {
    expect(barAfterKey(7, 'Home', 24)).toBe(0);
    expect(barAfterKey(7, 'End', 24)).toBe(23);
  });

  it('leaves every other key to the page (4)', () => {
    for (const key of ['Tab', 'Enter', ' ', 'a', 'Escape', 'PageDown']) {
      expect(barAfterKey(3, key, 14)).toBeNull();
    }
  });

  it('returns nothing for a chart with no bar (5)', () => {
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
      expect(barAfterKey(0, key, 0)).toBeNull();
    }
  });
});

describe('chartName', () => {
  it('says the unit, the measure and the length in sentence case (6)', () => {
    expect(chartName('DAILY', 'cost', '14 DAYS')).toBe('Daily cost, 14 days');
    expect(chartName('HOURLY', 'tokens', '24 HOURS')).toBe('Hourly tokens, 24 hours');
    expect(chartName('MONTHLY', 'messages', '12 MONTHS')).toBe('Monthly messages, 12 months');
  });
});
