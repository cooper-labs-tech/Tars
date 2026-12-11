import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

/**
 * The macOS disk image window: Tars's background and an arrow from the app to
 * Applications (the owner's decision of 2026-12-11, frame 61-02, "Fond de Tars,
 * fleche"). Finder draws the two icons and their names; the background carries
 * the rest. electron-builder (dmg-builder 26.15) reads `build.dmg.background`,
 * finds `<name>@2x.png` beside it, joins the two into one HiDPI tiff
 * (`tiffutil -cathidpicheck`), and sizes the window to the 1x image in points.
 *
 * The frame, in points (options.pen, frame ZbpbBP, its window body fQdHya):
 * the body is 660 x 372 filled #0E0E0D; the app icon (96 x 96) is centred at
 * (172, 174), the Applications folder (96 x 96) at (488, 174), and the arrow
 * (lucide arrow-right, 40 x 40) spans x 310 to 350, y 166 to 206.
 *
 * The ways this can fail, written before the config and the pictures:
 *  1. build.dmg names no background, and Finder shows its default white window
 *     (main before this change).
 *  2. It names one that is not in the repository, or its @2x is missing, and
 *     the window falls back to a 1x picture blurred on a Retina screen.
 *  3. The @2x is not exactly twice the 1x in both directions: tiffutil's
 *     HiDPI check refuses it and the build stops.
 *  4. A file is not an 8-bit PNG, or not opaque, and the window shows Finder's
 *     own colour through it.
 *  5. backgroundColor is set as well: electron-builder refuses both.
 *  6. The 1x picture is not the frame's 660 x 372, so the window, which takes
 *     its size from the picture, is not the frame's either; or the config's own
 *     window size says something else than the picture.
 *  7. The icons are not where the frame puts them, are not 96 points, or
 *     Applications is not a link to /Applications.
 *  8. The arrow is not between the two icons: it overlaps one, sits off their
 *     row, or is not midway between them, so it no longer points from one to
 *     the other.
 *  9. The picture carries something Finder already draws (an icon, a name),
 *     which would show twice: anything but the arrow on the frame's fill.
 * 10. The 2x is not the same picture as the 1x (another export, another frame).
 */

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const dmg = pkg.build?.dmg ?? {};

const FRAME = {
  width: 660,
  height: 372,
  fill: [0x0e, 0x0e, 0x0d],
  iconSize: 96,
  app: { x: 172, y: 174 },
  applications: { x: 488, y: 174 },
};

interface Png { width: number; height: number; rgba: Buffer }

/** A minimal PNG reader: 8-bit RGBA or RGB, not interlaced, which is what the frame exports. */
function readPng(file: string): Png {
  const b = fs.readFileSync(file);
  if (b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(`${file} is not a PNG`);
  let o = 8;
  let width = 0, height = 0, depth = 0, colour = 0, interlace = 0;
  const idat: Buffer[] = [];
  while (o < b.length) {
    const len = b.readUInt32BE(o);
    const type = b.toString('ascii', o + 4, o + 8);
    const data = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      depth = data[8]; colour = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    o += 12 + len;
  }
  if (depth !== 8 || (colour !== 6 && colour !== 2) || interlace !== 0) {
    throw new Error(`${file}: depth ${depth}, colour type ${colour}, interlace ${interlace}; expected 8-bit RGB(A), not interlaced`);
  }
  const bpp = colour === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const up = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += up;
      else if (filter === 3) v += (a + up) >> 1;
      else if (filter === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      } else if (filter !== 0) throw new Error(`${file}: unknown filter ${filter}`);
      line[i] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      out[(y * width + x) * 4] = line[x * bpp];
      out[(y * width + x) * 4 + 1] = line[x * bpp + 1];
      out[(y * width + x) * 4 + 2] = line[x * bpp + 2];
      out[(y * width + x) * 4 + 3] = bpp === 4 ? line[x * bpp + 3] : 255;
    }
    prev = line;
  }
  return { width, height, rgba: out };
}

const px = (p: Png, x: number, y: number) => Array.from(p.rgba.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4));

/** The bounding box, in the picture's pixels, of everything that is not the frame's fill. */
function drawnBox(p: Png) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const [r, g, b] = px(p, x, y);
      const off = Math.max(Math.abs(r - FRAME.fill[0]), Math.abs(g - FRAME.fill[1]), Math.abs(b - FRAME.fill[2]));
      if (off > 8) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

const background1x = () => path.join(root, String(dmg.background));
const background2x = () => background1x().replace(/\.png$/, '@2x.png');

describe('the macOS disk image window (frame 61-02)', () => {
  it('names a PNG background in the repository, with its @2x beside it, and no background colour', () => {
    expect(typeof dmg.background).toBe('string');
    expect(dmg.background).toMatch(/^build\/[\w-]+\.png$/);
    expect(dmg.backgroundColor).toBeUndefined();
    expect(fs.existsSync(background1x())).toBe(true);
    expect(fs.existsSync(background2x())).toBe(true);
  });

  it('is the frame\'s 660 x 372 points, the @2x exactly twice that, both opaque', () => {
    const one = readPng(background1x());
    const two = readPng(background2x());
    expect([one.width, one.height]).toEqual([FRAME.width, FRAME.height]);
    expect([two.width, two.height]).toEqual([one.width * 2, one.height * 2]);
    for (const p of [one, two]) {
      for (let i = 3; i < p.rgba.length; i += 4) {
        if (p.rgba[i] !== 255) throw new Error(`a pixel with alpha ${p.rgba[i]} at ${(i - 3) / 4}`);
      }
    }
    expect(dmg.window).toEqual({ width: one.width, height: one.height });
  });

  it('puts the app and Applications where the frame does, at the frame\'s icon size', () => {
    expect(dmg.iconSize).toBe(FRAME.iconSize);
    const contents = dmg.contents ?? [];
    expect(contents).toHaveLength(2);
    const app = contents.find((c: { type?: string }) => c.type !== 'link');
    const link = contents.find((c: { type?: string }) => c.type === 'link');
    expect(app).toEqual({ x: FRAME.app.x, y: FRAME.app.y });
    expect(link).toEqual({ x: FRAME.applications.x, y: FRAME.applications.y, type: 'link', path: '/Applications' });
  });

  it('draws only the arrow, between the two icons, midway, on their row', () => {
    const one = readPng(background1x());
    const box = drawnBox(one);
    expect(Number.isFinite(box.minX)).toBe(true);
    const contents = dmg.contents ?? [];
    const app = contents.find((c: { type?: string }) => c.type !== 'link');
    const link = contents.find((c: { type?: string }) => c.type === 'link');
    const half = dmg.iconSize / 2;
    // Clear of both icons, with room on either side.
    expect(box.minX).toBeGreaterThan(app.x + half);
    expect(box.maxX).toBeLessThan(link.x - half);
    // Midway between them, within a point.
    expect(Math.abs((box.minX + box.maxX + 1) / 2 - (app.x + link.x) / 2)).toBeLessThanOrEqual(1);
    // On their row: inside the icons' height.
    expect(app.y).toBe(link.y);
    expect(box.minY).toBeGreaterThanOrEqual(app.y - half);
    expect(box.maxY).toBeLessThanOrEqual(app.y + half);
    // Nothing else: an arrow 40 points square at most, not an icon or a name.
    expect(box.maxX - box.minX).toBeLessThan(40);
    expect(box.maxY - box.minY).toBeLessThan(40);
    expect(px(one, 0, 0).slice(0, 3)).toEqual(FRAME.fill);
  });

  it('has the same picture at 2x as at 1x', () => {
    const one = readPng(background1x());
    const two = readPng(background2x());
    const a = drawnBox(one);
    const b = drawnBox(two);
    for (const [k1, k2] of [['minX', 'minX'], ['minY', 'minY'], ['maxX', 'maxX'], ['maxY', 'maxY']] as const) {
      expect(Math.abs(b[k2] / 2 - a[k1])).toBeLessThanOrEqual(1.5);
    }
    expect(px(two, 0, 0).slice(0, 3)).toEqual(FRAME.fill);
  });
});
