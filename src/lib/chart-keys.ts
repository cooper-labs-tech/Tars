/**
 * The bars of a Usage chart, by the keyboard: one tab stop per chart, the
 * arrows moving between its bars, Home and End to either end. Tested failures
 * first in __tests__/lib/chart-keys.test.ts.
 */

/** The bar a key moves to from `index` in a chart of `count` bars; null when the key is not the chart's. */
export function barAfterKey(index: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return Math.min(index + 1, count - 1);
    case 'ArrowLeft':
    case 'ArrowUp':
      return Math.max(index - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/** A chart's name for a screen reader, from its caption's parts: `Daily cost, 14 days`. */
export function chartName(unit: string, measure: string, length: string): string {
  return `${unit.charAt(0)}${unit.slice(1).toLowerCase()} ${measure}, ${length.toLowerCase()}`;
}
