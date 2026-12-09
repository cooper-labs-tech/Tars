import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import * as path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { Brand, BrandGrid, BrandMark, BrandWordmark, BRAND_NAME } from '../../src/components/Brand';
import { Splash } from '../../src/components/Splash';

/**
 * Tars's mark and its name, wherever the window shows them: the sidebar, a chat
 * where Tars speaks, the chats page, the old shell and the tray. JeanBrasse's
 * decision of 06/12: the mark is public/icon.svg's, 4 by 4 squares with the
 * bottom row's last three dark, and the name is set in sans serif. Written
 * before the code. How each can fail:
 * 1. the grid lights the squares B drew on 02/12 (1111 1010 1110 1001), not the icon's;
 * 2. it draws other than 16 squares, or not row by row;
 * 3. a dark square takes the line colour, which sinks into the sidebar, instead
 *    of the mark's own dark, the accent's tint (#2E2015 in the icon);
 * 4. the small mark (BrandMark) is still the single orange square;
 * 5. the name is set in the serif, by the sidebar's wordmark or by Brand's default;
 * 6. the name says another word than BRAND_NAME;
 * 7. a mark is drawn at a size its 4 squares and 3 one-pixel gaps do not
 *    divide, so its squares fall on fractions of a pixel and blur (10px gave
 *    1.75px squares, 12px 2.25px): the Audit's S2 on #840.
 * 8. the splash, the first thing a launch shows, still sets the name in the
 *    serif: the sidebar and the tray moved to sans, the splash did not (found
 *    against DESIGN.md on #777, 09/12).
 */

const ACCENT = '#FF9E42';

/** The icon's squares, row by row: 1 for the accent, 0 for the dark. */
function iconPattern(): string {
  const svg = readFileSync(path.join(process.cwd(), 'public/icon.svg'), 'utf8');
  const cells: { x: number; y: number; lit: boolean }[] = [];
  for (const [, fill, body] of svg.matchAll(/<g fill="(#[0-9A-Fa-f]{6})">([\s\S]*?)<\/g>/g)) {
    for (const m of body.matchAll(/<rect x="(\d+)" y="(\d+)"/g)) {
      cells.push({ x: Number(m[1]), y: Number(m[2]), lit: fill.toUpperCase() === ACCENT });
    }
  }
  cells.sort((a, b) => a.y - b.y || a.x - b.x);
  return cells.map((c) => (c.lit ? '1' : '0')).join('');
}

/** The classes of the grid's squares, in the order they are drawn. */
function squares(html: string): string[][] {
  return [...html.matchAll(/<span class="([^"]*)"><\/span>/g)].map((m) => m[1].split(/\s+/));
}

function lit(cells: string[][]): string {
  return cells.map((c) => (c.includes('bg-primary') ? '1' : '0')).join('');
}

describe("Tars's mark", () => {
  it('reads the icon as 16 squares, 13 of them lit', () => {
    const p = iconPattern();
    expect(p).toHaveLength(16);
    expect([...p].filter((c) => c === '1')).toHaveLength(13);
  });

  it('lights, in the sidebar, the squares the icon lights, row by row', () => {
    const cells = squares(renderToStaticMarkup(<BrandGrid />));
    expect(cells).toHaveLength(16);
    expect(lit(cells)).toBe(iconPattern());
  });

  it("draws the dark squares in the accent's tint, not the line colour", () => {
    const cells = squares(renderToStaticMarkup(<BrandGrid />));
    const dark = cells.filter((c) => !c.includes('bg-primary'));
    expect(dark).toHaveLength(3);
    for (const c of dark) {
      expect(c).toContain('bg-accent-dim');
      expect(c).not.toContain('bg-border');
    }
  });

  it('is the same grid when small, never a single square', () => {
    const cells = squares(renderToStaticMarkup(<BrandMark />));
    expect(cells).toHaveLength(16);
    expect(lit(cells)).toBe(iconPattern());
    const inBrand = squares(renderToStaticMarkup(<Brand />));
    expect(lit(inBrand)).toBe(iconPattern());
  });

  it('draws every square on whole pixels, small or large', () => {
    for (const html of [
      renderToStaticMarkup(<BrandMark />),
      renderToStaticMarkup(<Brand />),
      renderToStaticMarkup(<BrandGrid />),
    ]) {
      const size = html.match(/\bw-\[(\d+)px\]/);
      expect(size, html).not.toBeNull();
      expect((Number(size![1]) - 3) % 4, html).toBe(0);
    }
  });
});

describe("Tars's name", () => {
  it('is set in sans serif in the sidebar', () => {
    const html = renderToStaticMarkup(<BrandWordmark />);
    expect(html).toContain(`>${BRAND_NAME}<`);
    expect(html).not.toMatch(/font-serif/);
  });

  it('is set in sans serif on the splash', () => {
    const html = renderToStaticMarkup(<Splash />);
    expect(html).toContain(`>${BRAND_NAME}<`);
    expect(html).not.toMatch(/font-serif/);
  });

  it("is set in sans serif by Brand's default", () => {
    const html = renderToStaticMarkup(<Brand />);
    expect(html).toContain(`>${BRAND_NAME}<`);
    expect(html).not.toMatch(/font-serif/);
  });
});
