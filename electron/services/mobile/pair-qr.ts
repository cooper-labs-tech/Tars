import qrcode from 'qrcode-generator';

/**
 * The pairing QR as the window shows it (reports/mobile/PLAN.md, PR 2; the orchestrator's call of 03/12). The main
 * process draws it and hands it to the window as a `data:image/svg+xml` URL for an `<img>`, never as inline SVG: the
 * window draws no QR code and puts no markup from the main process in its page.
 *
 * Dark modules on an opaque white square with 4 modules of quiet zone, whatever the window's theme: a camera reads dark
 * on light. Error correction M (15 % of the modules may be lost), in the smallest version that holds the text. The text
 * must be printable ASCII: the library's byte mode keeps the low 8 bits of each UTF-16 unit, so any other character
 * would scan as another text, and is refused instead. The SVG holds one square and one path, nothing else.
 */

const QUIET = 4;
const PRINTABLE = /^[\x20-\x7e]+$/;
const NOT_DRAWN = 'The pairing QR could not be drawn: ';

export function pairQrImage(text: string): { ok: true; url: string } | { ok: false; why: string } {
  if (!PRINTABLE.test(text)) return { ok: false, why: `${NOT_DRAWN}its text is empty or holds a character a QR code would not carry as it is.` };
  const qr = qrcode(0, 'M');
  try {
    qr.addData(text, 'Byte');
    qr.make();
  } catch {
    return { ok: false, why: `${NOT_DRAWN}its text is too long for a QR code.` };
  }
  const n = qr.getModuleCount();
  const size = n + 2 * QUIET;
  let d = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n;) {
      if (!qr.isDark(y, x)) { x++; continue; }
      let run = 1;
      while (x + run < n && qr.isDark(y, x + run)) run++;
      d += `M${x + QUIET} ${y + QUIET}h${run}v1h-${run}z`;
      x += run;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">`
    + `<rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  return { ok: true, url: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` };
}
