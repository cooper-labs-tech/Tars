/**
 * The pairing QR as an image (electron/services/mobile/pair-qr.ts; reports/mobile/PLAN.md, PR 2, the orchestrator's
 * call of 03/12): the main process draws the QR, and `mobile:pair:start` returns it as a `data:image/svg+xml` URL beside
 * its text, which the window shows in an `<img>`, never as inline SVG. Written before the code, failures first.
 *
 * How the code can fail:
 *  1. The image does not scan, or scans to a text other than the QR's. Read back here by an SVG renderer (sharp's
 *     librsvg) and a QR decoder (jsQR) that share nothing with the code.
 *  2. A long text (an address on the tailnet, PR 5) is cut short or dropped without a word.
 *  3. A text no QR can hold (none, or too long) is drawn anyway, or throws: it is refused with why.
 *  4. A character outside printable ASCII is drawn mangled (the library's byte mode keeps the low 8 bits of each
 *     UTF-16 unit, so an accented letter or a line feed would scan as something else): it is refused with why.
 *  5. No quiet zone, or a narrower one than the 4 modules scanners need.
 *  6. Light modules, or a transparent background, which the dark window would show as dark on dark: the image is dark
 *     modules on an opaque white square of its own.
 *  7. Anything in the SVG but the square and the modules: no script, no event handler, no link, no style, no text, no
 *     foreignObject, no entity or processing instruction. An `<img>` runs none of them, but the image holds only what
 *     Tars drew.
 *  8. Not a base64 data URL of type `image/svg+xml`, which the window's `<img>` and its content security policy
 *     (img-src data:) take as it is.
 *  9. Two images for the same text differ: the image is a function of the text alone.
 * The window's side (pairing.test.ts, 21 and 22): `start()` returns the image of the text it returns, and a window
 * whose QR cannot be drawn is refused before anything opens.
 */

import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import jsQR from 'jsqr';
import { pairQrImage } from '../../../../electron/services/mobile/pair-qr';

/** Characters by their code points: the source itself holds no character outside ASCII. */
const cp = (...points: number[]) => String.fromCodePoint(...points);

/** The window's own background (`#121212`), under the image: a transparent one would leave dark modules on it. */
const WINDOW_BG = { r: 0x12, g: 0x12, b: 0x12 };

/** A QR text as `start()` writes it: the address on the tailnet, the code, the Mac key's fingerprint. */
const text = (host = 'studio-mac.tail1234.ts.net') =>
  `tars://pair?v=1&u=${encodeURIComponent(`https://${host}`)}&c=K7QM29PD4XWA&k=${'Ab-_'.repeat(10)}xyz`;

const SVG_URL = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/]+={0,2})$/;

function svgOf(url: string): string {
  const m = SVG_URL.exec(url);
  if (!m) throw new Error(`not a base64 SVG data URL: ${url.slice(0, 40)}`);
  return Buffer.from(m[1], 'base64').toString('utf8');
}

/** The image drawn by librsvg over the window's background, `scale` pixels per SVG unit (one unit per module). */
async function raster(url: string, scale: number) {
  const { data, info } = await sharp(Buffer.from(svgOf(url)), { density: 72 * scale })
    .flatten({ background: WINDOW_BG }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, dark: (x: number, y: number) => data[(y * info.width + x) * 4] < 128 };
}

/** What a camera reads: the image over the dark window, decoded without trying the inverted colours. */
async function scan(url: string): Promise<string | null> {
  const r = await raster(url, 8);
  return jsQR(new Uint8ClampedArray(r.data), r.width, r.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

describe('the pairing QR image', () => {
  it('1. scans to the QR\'s text, read by a renderer and a decoder of their own', async () => {
    const t = text();
    const img = pairQrImage(t);
    if (!img.ok) throw new Error(img.why);
    expect(await scan(img.url)).toBe(t);
  });

  it('2. a long address on the tailnet is read back whole', async () => {
    const host = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(55)}.ts.net`;
    const t = text(host);
    expect(t.length).toBeGreaterThan(300);
    const img = pairQrImage(t);
    if (!img.ok) throw new Error(img.why);
    expect(await scan(img.url)).toBe(t);
  });

  it('3. a text no QR can hold is refused with why, and nothing throws', () => {
    for (const t of ['', `tars://pair?v=1&c=${'A'.repeat(4000)}`]) {
      const img = pairQrImage(t);
      expect(img.ok, `${t.length} characters`).toBe(false);
      if (!img.ok) expect(img.why).toMatch(/\S/);
    }
  });

  it('4. a character outside printable ASCII is refused, never drawn mangled', () => {
    for (const t of [`${text()}${cp(0xe9)}`, `${text()}${cp(0x1f600)}`, `${text()}\n`, `${text()}${cp(0x7f)}`]) {
      const img = pairQrImage(t);
      expect(img.ok, JSON.stringify(t.slice(-2))).toBe(false);
    }
  });

  it('5, 6. dark modules on an opaque white square, with 4 modules of quiet zone on each side', async () => {
    const img = pairQrImage(text());
    if (!img.ok) throw new Error(img.why);
    const r = await raster(img.url, 1);
    expect(r.width).toBe(r.height);
    const size = r.width;
    // A QR is 21 + 4n modules wide; with 4 of quiet zone on each side.
    expect((size - 8 - 21) % 4).toBe(0);
    for (let i = 0; i < size; i++) {
      for (let q = 0; q < 4; q++) {
        for (const [x, y] of [[i, q], [i, size - 1 - q], [q, i], [size - 1 - q, i]]) {
          expect(r.dark(x, y), `quiet zone at ${x},${y}`).toBe(false);
        }
      }
    }
    // The three finder patterns' outer corners, dark, right after the quiet zone.
    expect(r.dark(4, 4)).toBe(true);
    expect(r.dark(size - 5, 4)).toBe(true);
    expect(r.dark(4, size - 5)).toBe(true);
  });

  it('7. the SVG holds the square and the modules, and nothing else', () => {
    const img = pairQrImage(text());
    if (!img.ok) throw new Error(img.why);
    const svg = svgOf(img.url);
    expect(svg).not.toMatch(/<[!?]/);
    const elements = new Set([...svg.matchAll(/<\s*([A-Za-z][\w:.-]*)/g)].map((m) => m[1]));
    expect([...elements].filter((e) => !['svg', 'rect', 'path'].includes(e))).toEqual([]);
    const attributes = new Set([...svg.matchAll(/\s([A-Za-z_:][\w:.-]*)\s*=/g)].map((m) => m[1]));
    expect([...attributes].filter((a) => !['xmlns', 'viewBox', 'width', 'height', 'fill', 'd', 'shape-rendering'].includes(a))).toEqual([]);
    expect(svg).not.toMatch(/href|url\(|style|on[a-z]+\s*=/i);
  });

  it('8, 9. a base64 SVG data URL, the same for the same text', () => {
    const a = pairQrImage(text());
    const b = pairQrImage(text());
    if (!a.ok || !b.ok) throw new Error('not drawn');
    expect(a.url).toMatch(SVG_URL);
    expect(b.url).toBe(a.url);
    const other = pairQrImage(text('other-mac.tail1234.ts.net'));
    if (!other.ok) throw new Error(other.why);
    expect(other.url).not.toBe(a.url);
  });
});
