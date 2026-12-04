import { describe, it, expect } from 'vitest';
import { refitAllowed } from '../../src/lib/terminal';

/**
 * Whether a terminal shown among other things may be fitted to its box, and the
 * agent's terminal resized to match (the Audit's S1 on #766, frame `B · Home, a
 * long call`). Written before the code. How it can fail:
 * 1. a box squeezed to nothing (a long call above it) fits xterm to its floor,
 *    1 row, and the agent's program is resized to 1 row while the page shows it;
 * 2. a box not yet laid out (no dimensions proposed) is fitted anyway;
 * 3. the agent window, which asks no minimum, stops fitting a small box it used to;
 * 4. a box exactly at the minimum is refused.
 */

describe('refitAllowed', () => {
  it('1. refuses a box under the minimum', () => {
    expect(refitAllowed({ cols: 80, rows: 1 }, 8)).toBe(false);
    expect(refitAllowed({ cols: 80, rows: 7 }, 8)).toBe(false);
  });

  it('2. refuses a box with no dimensions', () => {
    expect(refitAllowed(undefined, 8)).toBe(false);
    expect(refitAllowed(undefined, 0)).toBe(false);
  });

  it('3. with no minimum, any laid-out box fits, as the window always did', () => {
    expect(refitAllowed({ cols: 80, rows: 1 }, 0)).toBe(true);
  });

  it('4. the minimum itself fits', () => {
    expect(refitAllowed({ cols: 80, rows: 8 }, 8)).toBe(true);
    expect(refitAllowed({ cols: 120, rows: 40 }, 8)).toBe(true);
  });
});
