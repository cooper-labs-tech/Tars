import { describe, it, expect, beforeAll } from 'vitest';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { readHello } from '../../../electron/services/egress-hello';

/**
 * The egress proxy's ClientHello reader (the load-window sandbox plan's C4, with the Audit's D1; measured offline as
 * reports/load-sandbox/measure2/hello-cases.mjs, 19 cases). A load session reaches the network only through Tars's
 * egress proxy, which opens a tunnel to a host of its task's list only when the TLS ClientHello names that very host.
 * A server reassembles a ClientHello split over several records; a reader that takes the raw bytes for one handshake
 * reads another name than the server does.
 *
 * How it fails, written before the code:
 *  H1. A ClientHello split over records is read as one handshake: the Audit's two records, the second record's header
 *      inside an unknown extension, read as the allowed host where a server reads another, with ECH.
 *  H2. A hello in one, two or three records is not read whole; or what goes upstream is not that hello re-framed as one
 *      record, byte for byte, then exactly what followed it (the server reads the bytes decided on, no more, no less).
 *  H3. Half a record is decided on: it must wait for more.
 *  H4. A hello is taken that has no server_name, a server_name twice, two names in one, a name that is no host name,
 *      ECH (Chromium-based clients send a GREASE one by default, and are refused by design), bytes after its
 *      extensions, bytes after the hello in its records, another record type before it ends, or that is over 16 KiB, in
 *      one record or in many.
 *  H5. A record that is no handshake, or no TLS, is waited on rather than refused.
 *  H6. (The Audit's nit on #739, written before the code.) A hello with the draft ESNI extension (0xffce), which hides
 *      its name as ECH does, is taken.
 */

const ALLOWED = 'registry.npmjs.org';
const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const ext = (type: number, body: Buffer) => Buffer.concat([u16(type), u16(body.length), body]);
const sniBody = (...names: string[]) => {
  const entries = Buffer.concat(names.map(n => Buffer.concat([Buffer.from([0]), u16(n.length), Buffer.from(n, 'ascii')])));
  return Buffer.concat([u16(entries.length), entries]);
};
const helloOfExts = (exts: Buffer[], tail = Buffer.alloc(0)) => {
  const e = Buffer.concat(exts);
  const body = Buffer.concat([u16(0x0303), Buffer.alloc(32, 1), Buffer.from([0]), u16(2), u16(0x1301), Buffer.from([1, 0]), u16(e.length), e, tail]);
  return Buffer.concat([Buffer.from([0x01, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff]), body]);
};
const record = (frag: Buffer, type = 0x16) => Buffer.concat([Buffer.from([type, 0x03, 0x01]), u16(frag.length), frag]);
const split = (hs: Buffer, ...cuts: number[]) => {
  const out: Buffer[] = [];
  let at = 0;
  for (const c of [...cuts, hs.length]) { out.push(record(hs.subarray(at, c))); at = c; }
  return Buffer.concat(out);
};
const opens = (wire: Buffer, host: string) => { const r = readHello(wire); return 'sni' in r && r.sni === host; };
const refusal = (wire: Buffer) => { const r = readHello(wire); return 'refuse' in r ? r.refuse : null; };

/** The Audit's wire (audit-bench/xsbx/sni-differential.mjs): the allowed name where a raw read finds it, another for a server. */
const auditWire = (() => {
  const realSni = ext(0x0000, sniBody('other-site.example'));
  const echExt = ext(0xfe0d, Buffer.alloc(8, 0x11));
  const y = ext(0xaa00, Buffer.from(ALLOWED, 'ascii'));
  const n = 1 + y.length + realSni.length + echExt.length;
  const x = ext(0xaa01, Buffer.concat([Buffer.alloc(16, 0x42), u16(0x0000), u16(n), Buffer.from([0x00])]));
  const hs = helloOfExts([x, y, realSni, echExt]);
  return split(hs, 4 + 2 + 32 + 1 + 2 + 2 + 2 + 2 + 4 + 8);
})();

let nodeHello: Buffer;
let nodeHs: Buffer;
beforeAll(async () => {
  // Node's own ClientHello for the allowed host, as a loopback socket receives it.
  nodeHello = await new Promise<Buffer>((resolve, reject) => {
    const srv = net.createServer((s) => { s.once('data', (d) => { resolve(Buffer.from(d)); s.destroy(); srv.close(); }); });
    srv.listen(0, '127.0.0.1', () => {
      const c = tls.connect({ host: '127.0.0.1', port: (srv.address() as net.AddressInfo).port, servername: ALLOWED, rejectUnauthorized: false });
      c.on('error', () => {});
    });
    setTimeout(() => reject(new Error('no ClientHello received')), 5000);
  });
  nodeHs = nodeHello.subarray(5, 5 + nodeHello.readUInt16BE(3));
});

describe('readHello', () => {
  it('H1: the Audit\'s two records are refused, for the ECH a server would read', () => {
    expect(opens(auditWire, ALLOWED)).toBe(false);
    expect(refusal(auditWire)).toBe('ECH');
  });

  it('H2: a hello in one, two or three records is read, re-framed as one record byte for byte, what followed kept', () => {
    expect(opens(nodeHello, ALLOWED)).toBe(true);
    expect(opens(split(nodeHs, 7), ALLOWED)).toBe(true);
    expect(opens(split(nodeHs, 3, 100), ALLOWED)).toBe(true);
    const r = readHello(split(nodeHs, 3, 100));
    expect('hello' in r && r.hello.subarray(5).equals(nodeHs)).toBe(true);
    expect('hello' in r && r.hello.subarray(0, 5).equals(Buffer.from([0x16, 0x03, 0x01, nodeHs.length >> 8, nodeHs.length & 0xff]))).toBe(true);
    const after = readHello(Buffer.concat([nodeHello, record(Buffer.from([1]), 0x14)]));
    expect('rest' in after && after.rest.length).toBe(6);
  });

  it('H3: half a record waits for more', () => {
    expect(readHello(nodeHello.subarray(0, 40))).toEqual({ more: true });
    expect(readHello(nodeHello.subarray(0, 3))).toEqual({ more: true });
  });

  it('H4: refused, each for its reason', () => {
    expect(refusal(record(helloOfExts([ext(0x000a, Buffer.from([0, 2, 0, 0x1d]))])))).toBe('no server_name');
    expect(refusal(record(helloOfExts([ext(0, sniBody(ALLOWED)), ext(0, sniBody(ALLOWED))])))).toBe('an extension twice');
    expect(refusal(record(helloOfExts([ext(0, sniBody(ALLOWED, 'other-site.example'))])))).toBe('a server_name with more than one name');
    expect(refusal(record(helloOfExts([ext(0, sniBody(ALLOWED)), ext(0xfe0d, Buffer.alloc(40, 7))])))).toBe('ECH');
    expect(refusal(record(helloOfExts([ext(0, sniBody(ALLOWED))], Buffer.from([0]))))).toBe('bytes after the ClientHello\'s extensions');
    expect(refusal(record(Buffer.concat([helloOfExts([ext(0, sniBody(ALLOWED))]), Buffer.from([1, 2])])))).toBe('bytes after the ClientHello in its records');
    expect(refusal(Buffer.concat([record(nodeHs.subarray(0, 10)), record(nodeHs.subarray(10), 0x17)]))).toBe('a record that is not a handshake before the ClientHello ended');
    const big = helloOfExts([ext(0, sniBody(ALLOWED)), ext(0x0015, Buffer.alloc(16400))]);
    expect(refusal(record(big.subarray(0, 16000)))).toBe('a ClientHello over 16 KiB');
    expect(refusal(record(big).subarray(0, 16000))).toBe('a handshake record of no or too many bytes');
    expect(refusal(record(helloOfExts([ext(0, sniBody('a b.example'))])))).toBe('a server_name that is not a host name');
  });

  it('H6: the draft ESNI extension is refused, as ECH is', () => {
    expect(refusal(record(helloOfExts([ext(0, sniBody(ALLOWED)), ext(0xffce, Buffer.alloc(24, 5))])))).toBe('ESNI');
  });

  it('H5: a record that is no handshake, or no TLS, is refused at once', () => {
    expect(refusal(Buffer.from('GET / HTTP/1.1\r\nHost: registry.npmjs.org\r\n\r\n'))).not.toBeNull();
    expect(refusal(Buffer.from([0x16, 0x02, 0x01, 0x00, 0x10, ...Buffer.alloc(16)]))).toBe('not TLS');
  });
});
