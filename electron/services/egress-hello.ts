/**
 * The egress proxy's ClientHello reader (the load-window sandbox plan's C4, with the Audit's D1; measured offline as
 * reports/load-sandbox/measure2/hello-reader.mjs). A ClientHello may come split over several TLS records, and a server
 * reassembles it; a reader that takes the raw bytes for one handshake reads another name than the server does. So:
 *  - the handshake is reassembled from consecutive records of type 0x16 only, until its own length is complete, 16 KiB
 *    at most, and no byte may follow the ClientHello in the records that carry it;
 *  - the ClientHello is parsed with every length checked to its end: no duplicate extension, exactly one server_name
 *    holding exactly one host_name, no ECH (0xfe0d: Chromium-based clients send a GREASE one by default, and are
 *    refused, by design), no byte after the extensions;
 *  - what goes upstream is that ClientHello re-framed as one record, then whatever followed: the server reads exactly
 *    the bytes the proxy decided on.
 */

export const HELLO_MAX = 16384;

export type HelloRead =
  | { more: true }
  | { refuse: string }
  | { sni: string; hello: Buffer; rest: Buffer };

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

/** The tunnel's first bytes, read: wait for more, refuse with why, or the host name and the bytes to send upstream. */
export function readHello(buf: Buffer): HelloRead {
  if (buf.length > 2 * HELLO_MAX) return { refuse: 'a ClientHello over 16 KiB, or in too many records' };
  const parts: Buffer[] = [];
  let total = 0;
  let need = -1;
  let p = 0;
  while (need < 0 || total < need) {
    if (p + 5 > buf.length) return p < buf.length && buf[p] !== 0x16 ? { refuse: 'a record that is not a handshake' } : { more: true };
    if (buf[p] !== 0x16) return { refuse: 'a record that is not a handshake before the ClientHello ended' };
    if (buf[p + 1] !== 0x03) return { refuse: 'not TLS' };
    const len = buf.readUInt16BE(p + 3);
    if (len === 0 || len > HELLO_MAX) return { refuse: 'a handshake record of no or too many bytes' };
    if (p + 5 + len > buf.length) return { more: true };
    parts.push(buf.subarray(p + 5, p + 5 + len));
    total += len;
    p += 5 + len;
    if (need < 0 && total >= 4) {
      const head = Buffer.concat(parts).subarray(0, 4);
      if (head[0] !== 0x01) return { refuse: 'not a ClientHello' };
      need = 4 + head.readUIntBE(1, 3);
      if (need > HELLO_MAX) return { refuse: 'a ClientHello over 16 KiB' };
    }
    if (total > HELLO_MAX) return { refuse: 'a ClientHello over 16 KiB' };
  }
  const hs = Buffer.concat(parts);
  if (hs.length !== need) return { refuse: 'bytes after the ClientHello in its records' };
  const parsed = parseClientHello(hs);
  if ('refuse' in parsed) return parsed;
  return { sni: parsed.sni, hello: Buffer.concat([Buffer.from([0x16, 0x03, 0x01]), u16(hs.length), hs]), rest: buf.subarray(p) };
}

function parseClientHello(h: Buffer): { sni: string } | { refuse: string } {
  let q = 4;
  const take = (n: number): number => {
    if (n < 0 || q + n > h.length) throw new Error('short');
    const at = q;
    q += n;
    return at;
  };
  try {
    take(2 + 32);
    const sid = h[take(1)];
    if (sid > 32) return { refuse: 'a malformed ClientHello' };
    take(sid);
    const suites = h.readUInt16BE(take(2));
    if (suites === 0 || suites % 2) return { refuse: 'a malformed ClientHello' };
    take(suites);
    const methods = h[take(1)];
    if (methods === 0) return { refuse: 'a malformed ClientHello' };
    take(methods);
    const extLen = h.readUInt16BE(take(2));
    if (q + extLen !== h.length) return { refuse: 'bytes after the ClientHello\'s extensions' };
    const seen = new Set<number>();
    let sni: string | null = null;
    while (q < h.length) {
      const type = h.readUInt16BE(take(2));
      const len = h.readUInt16BE(take(2));
      const body = h.subarray(take(len), q);
      if (seen.has(type)) return { refuse: 'an extension twice' };
      seen.add(type);
      if (type === 0xfe0d) return { refuse: 'ECH' };
      // Its draft (encrypted_server_name), which hides the name as ECH does.
      if (type === 0xffce) return { refuse: 'ESNI' };
      if (type !== 0x0000) continue;
      if (body.length < 5 || body.readUInt16BE(0) !== body.length - 2) return { refuse: 'a malformed server_name' };
      if (body[2] !== 0x00) return { refuse: 'a server_name that is not a host name' };
      const nameLen = body.readUInt16BE(3);
      if (5 + nameLen !== body.length) return { refuse: 'a server_name with more than one name' };
      const name = body.subarray(5).toString('latin1').toLowerCase();
      if (!HOST.test(name)) return { refuse: 'a server_name that is not a host name' };
      sni = name;
    }
    if (sni === null) return { refuse: 'no server_name' };
    return { sni };
  } catch {
    return { refuse: 'a malformed ClientHello' };
  }
}
