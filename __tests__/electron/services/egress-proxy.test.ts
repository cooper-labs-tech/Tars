import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as net from 'node:net';
import { startEgressProxy, notPublic, type EgressProxy } from '../../../electron/services/egress-proxy';

/**
 * The egress proxy of a load arrival (the load-window sandbox plan's C4, measured as
 * reports/load-sandbox/measure2/egress-proxy-v3.mjs): an HTTP CONNECT proxy on 127.0.0.1, one per arrival, through
 * which its setup, its session and its test reach the network, and only the hosts of its task's `network` list, on
 * 443. Here with a stand-in for the lookup and for the connection upstream, which goes to a local server: no network.
 *
 * How it fails, written before the code:
 *  X1. Plain HTTP (a GET through it, a request for any URL) is served or relayed: it must be refused, 403.
 *  X2. A CONNECT to a host the list does not name, or to a port other than 443, is opened, or dials anything.
 *  X3. A host of the list is opened when it resolves to an address that is not public (loopback, private, link-local,
 *      CGNAT, unspecified, multicast, broadcast, IPv6 loopback, unique-local or link-local, a v4-mapped one of them),
 *      to such an address among public ones, or to nothing, or when its lookup fails; or the tunnel goes to another
 *      address than the one checked (a second lookup could answer otherwise).
 *  X4. Anything goes upstream before the tunnel's ClientHello is read and decided on: a hello naming another host (an
 *      SNI of the same CDN), none, one with ECH, or bytes that are no ClientHello reach the host, or dial it.
 *  X5. The host is sent other bytes than those decided on: a hello split over records and over writes goes up as it
 *      came, or what followed it is lost.
 *  X6. Once open, the tunnel does not carry bytes both ways.
 *  X7. close() leaves its port listening, or a tunnel open.
 * (The Audit's I-1 on #739, measured on notPublic, written before the code.)
 *  X8. An address is read by its spelling rather than its number, or one that reaches a private address by meaning
 *      is taken for public: an IPv4-compatible one (::a.b.c.d), a mapped one spelled in hex (::ffff:7f00:1), a NAT64
 *      one (64:ff9b::/96, which reaches the IPv4 address behind the gateway; the local-use 64:ff9b:1::/48), a 6to4
 *      one (2002::/16), a site-local one (fec0::/10), and the IPv4 ranges 192.0.0.0/24 and 198.18.0.0/15. Each held
 *      to the rules of the IPv4 address it carries, so a public one stays public.
 *  X10. (The Audit's nit on #739 at 8a006e09b, written before the code.) An SIIT address (::ffff:0:a.b.c.d, the
 *      ::ffff:0:0:0/96 form) is taken for public whatever IPv4 address it carries.
 *  X9. The socket upstream is written to without its own remote address checked again: the hello must go nowhere
 *      when the connection ended up at an address that is not public, or not the one checked.
 *  X11. (Added by QA after the code, at #739's gate: a mutant that checked the connected address as public, but not
 *      as the one checked, passed X1 to X10.) A connection that ended up at another public address than the one
 *      checked gets the hello: X9's second half, which X9's upstream (it says 127.0.0.1, not public) never reaches.
 */

const HOST = 'registry.npmjs.org';
const PUBLIC = '93.184.216.34';
const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const ext = (type: number, body: Buffer) => Buffer.concat([u16(type), u16(body.length), body]);
const sniBody = (name: string) => {
  const entry = Buffer.concat([Buffer.from([0]), u16(name.length), Buffer.from(name, 'ascii')]);
  return Buffer.concat([u16(entry.length), entry]);
};
const helloFor = (exts: Buffer[]) => {
  const e = Buffer.concat(exts);
  const body = Buffer.concat([u16(0x0303), Buffer.alloc(32, 1), Buffer.from([0]), u16(2), u16(0x1301), Buffer.from([1, 0]), u16(e.length), e]);
  return Buffer.concat([Buffer.from([0x01, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff]), body]);
};
const record = (frag: Buffer, type = 0x16) => Buffer.concat([Buffer.from([type, 0x03, 0x01]), u16(frag.length), frag]);

let upstream: net.Server;
let upstreamPort: number;
let received: Buffer[];
let upstreamSockets: net.Socket[];
let dialed: string[];
let resolves: Record<string, string[] | 'fails'>;
let proxy: EgressProxy | undefined;

beforeEach(async () => {
  received = [];
  upstreamSockets = [];
  dialed = [];
  resolves = { [HOST]: [PUBLIC] };
  upstream = net.createServer((s) => {
    upstreamSockets.push(s);
    s.on('data', (d) => { received.push(Buffer.from(d)); if (d.includes('ping')) s.write('pong'); });
    s.on('error', () => {});
  });
  await new Promise<void>(r => upstream.listen(0, '127.0.0.1', () => r()));
  upstreamPort = (upstream.address() as net.AddressInfo).port;
});
afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
  for (const s of upstreamSockets) s.destroy();
  await new Promise<void>(r => upstream.close(() => r()));
});

/**
 * The proxy, its upstream a local server; the socket says it reached the address dialed (X9 reads it), unless
 * `honest`, when it says where it really is: 127.0.0.1.
 */
const start = (allow: string[] = [HOST], honest = false) => startEgressProxy({
  allow,
  lookup: async (host) => { const r = resolves[host]; if (r === 'fails' || r === undefined) throw new Error('ENOTFOUND'); return r; },
  connect: (address, port) => {
    dialed.push(`${address}:${port}`);
    const s = net.connect(upstreamPort, '127.0.0.1');
    if (!honest) Object.defineProperty(s, 'remoteAddress', { value: address });
    return s;
  },
});

/** Reads a socket until `done` holds of what came, or it closes; what came, and whether it closed. */
function readUntil(s: net.Socket, done: (b: Buffer) => boolean, ms = 3000): Promise<{ data: Buffer; closed: boolean }> {
  return new Promise((resolve) => {
    let data = Buffer.alloc(0);
    const finish = (closed: boolean) => { clearTimeout(timer); s.off('data', onData); resolve({ data, closed }); };
    const onData = (d: Buffer) => { data = Buffer.concat([data, d]); if (done(data)) finish(false); };
    const timer = setTimeout(() => finish(false), ms);
    s.on('data', onData);
    s.once('close', () => finish(true));
  });
}

/** A CONNECT through the proxy: its status code and the socket, open when it was opened. */
async function connectThrough(target: string): Promise<{ status: number; socket: net.Socket }> {
  const socket = net.connect(proxy!.port, '127.0.0.1');
  socket.on('error', () => {});
  await new Promise<void>(r => socket.once('connect', () => r()));
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  const { data } = await readUntil(socket, b => b.includes('\r\n\r\n'));
  return { status: Number(/^HTTP\/1\.1 (\d{3})/.exec(data.toString('latin1'))?.[1] ?? 0), socket };
}

describe('the egress proxy', () => {
  it('X1: plain HTTP is refused', async () => {
    proxy = await start();
    const s = net.connect(proxy.port, '127.0.0.1');
    s.on('error', () => {});
    await new Promise<void>(r => s.once('connect', () => r()));
    s.write(`GET http://${HOST}/ HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`);
    const { data } = await readUntil(s, b => b.includes('\r\n\r\n'));
    expect(data.toString('latin1')).toMatch(/^HTTP\/1\.1 403/);
    expect(dialed).toEqual([]);
    s.destroy();
  });

  it('X2: a host off the list, or a port other than 443, is refused and nothing is dialed', async () => {
    proxy = await start();
    // (After the code: its mutant survived while this host resolved to nothing.) A public address, so the list alone refuses it.
    resolves['other-site.example'] = [PUBLIC];
    expect((await connectThrough('other-site.example:443')).status).toBe(403);
    expect((await connectThrough(`${HOST}:80`)).status).toBe(403);
    expect((await connectThrough(`${HOST.toUpperCase()}:443`)).status).toBe(403);
    expect(dialed).toEqual([]);
  });

  it('X3: a host of the list that resolves to an address that is not public, among others or alone, or to nothing, is refused', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
      '::1', '::', 'fd00::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) {
      expect(notPublic(ip), ip).toBe(true);
    }
    for (const ip of [PUBLIC, '1.1.1.1', '2606:4700:4700::1111', '::ffff:93.184.216.34']) expect(notPublic(ip), ip).toBe(false);
    proxy = await start(['a.example.org', 'b.example.org', 'c.example.org', 'd.example.org']);
    resolves = { 'a.example.org': ['127.0.0.1'], 'b.example.org': [PUBLIC, '10.0.0.7'], 'c.example.org': [], 'd.example.org': 'fails' };
    for (const h of ['a', 'b', 'c', 'd']) expect((await connectThrough(`${h}.example.org:443`)).status, h).toBe(403);
    expect(dialed).toEqual([]);
  });

  it('X4: nothing goes upstream until the hello names the host itself; another name, none, ECH or no hello closes the tunnel', async () => {
    proxy = await start();
    const hellos = [
      record(helloFor([ext(0, sniBody('www.cloudflare.com'))])),
      record(helloFor([ext(0x000a, Buffer.from([0, 2, 0, 0x1d]))])),
      record(helloFor([ext(0, sniBody(HOST)), ext(0xfe0d, Buffer.alloc(40, 7))])),
      Buffer.from('GET / HTTP/1.1\r\n\r\n'),
    ];
    for (const hello of hellos) {
      const { status, socket } = await connectThrough(`${HOST}:443`);
      expect(status).toBe(200);
      expect(dialed).toEqual([]);
      socket.write(hello);
      const { closed } = await readUntil(socket, () => false);
      expect(closed).toBe(true);
    }
    expect(dialed).toEqual([]);
    expect(received).toEqual([]);
  });

  it('X5, X6: the hello split over records and writes goes up as one record, then what followed, to the address checked; then both ways', async () => {
    proxy = await start();
    const hs = helloFor([ext(0, sniBody(HOST))]);
    const { status, socket } = await connectThrough(`${HOST}:443`);
    expect(status).toBe(200);
    socket.write(record(hs.subarray(0, 20)));
    await new Promise(r => setTimeout(r, 50));
    expect(dialed).toEqual([]);
    socket.write(Buffer.concat([record(hs.subarray(20)), Buffer.from('ping')]));
    const got = await readUntil(socket, b => b.includes('pong'));
    expect(got.data.toString('latin1')).toContain('pong');
    expect(dialed).toEqual([`${PUBLIC}:443`]);
    expect(Buffer.concat(received).equals(Buffer.concat([record(hs), Buffer.from('ping')]))).toBe(true);
    socket.destroy();
  });

  it.each([
    ['IPv4-compatible', ['::127.0.0.1', '::10.0.0.1']],
    ['mapped, in hex', ['::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1', '0:0:0:0:0:0:0:1']],
    ['NAT64', ['64:ff9b::7f00:1', '64:ff9b::a00:1', '64:ff9b::c0a8:101']],
    ['local-use NAT64', ['64:ff9b:1::5db8:d822']],
    ['6to4', ['2002:7f00:1::1', '2002:a00:1::', '2002:c0a8:101::1']],
    ['site-local', ['fec0::1', 'fef0::1']],
    ['192.0.0.0/24', ['192.0.0.8', '192.0.0.170']],
    ['198.18.0.0/15', ['198.18.0.1', '198.19.255.255']],
  ])('X8: %s addresses that are not public are refused', (_range, ips) => {
    for (const ip of ips as string[]) expect(notPublic(ip), ip).toBe(true);
  });

  it('X10: an SIIT address is held to the rules of the IPv4 one it carries', () => {
    for (const ip of ['::ffff:0:7f00:1', '::ffff:0:a00:1', '0:0:0:0:ffff:0:c0a8:101', '::ffff:0:127.0.0.1']) expect(notPublic(ip), ip).toBe(true);
    expect(notPublic('::ffff:0:5db8:d822')).toBe(false);
  });

  it('X8: an address carrying a public IPv4 one stays public', () => {
    for (const ip of ['64:ff9b::5db8:d822', '2002:5db8:d822::1', '::ffff:5db8:d822', '::ffff:93.184.216.34', '2606:4700:4700::1111', '1.1.1.1', '198.20.0.1', '192.0.1.1']) {
      expect(notPublic(ip), ip).toBe(false);
    }
    expect(notPublic('not an address')).toBe(true);
  });

  it('X9: a connection that ended up at an address that is not public, or not the one checked, gets no hello', async () => {
    proxy = await start([HOST], true);
    const { status, socket } = await connectThrough(`${HOST}:443`);
    expect(status).toBe(200);
    socket.write(Buffer.concat([record(helloFor([ext(0, sniBody(HOST))])), Buffer.from('ping')]));
    const { closed } = await readUntil(socket, () => false);
    expect(closed).toBe(true);
    expect(dialed).toEqual([`${PUBLIC}:443`]);
    await new Promise(r => setTimeout(r, 50));
    expect(received).toEqual([]);
  });

  it('X11: a connection that ended up at another public address than the one checked gets no hello', async () => {
    // The socket says it reached a public address, but not the one the lookup gave and the proxy checked.
    const elsewhere = '93.184.216.35';
    expect(notPublic(elsewhere), 'the other address is public').toBe(false);
    proxy = await startEgressProxy({
      allow: [HOST],
      lookup: async () => [PUBLIC],
      connect: (address, port) => {
        dialed.push(`${address}:${port}`);
        const s = net.connect(upstreamPort, '127.0.0.1');
        Object.defineProperty(s, 'remoteAddress', { value: elsewhere });
        return s;
      },
    });
    const { status, socket } = await connectThrough(`${HOST}:443`);
    expect(status).toBe(200);
    socket.write(Buffer.concat([record(helloFor([ext(0, sniBody(HOST))])), Buffer.from('ping')]));
    const { closed } = await readUntil(socket, () => false);
    expect(closed).toBe(true);
    expect(dialed).toEqual([`${PUBLIC}:443`]);
    await new Promise(r => setTimeout(r, 50));
    expect(received).toEqual([]);
  });

  it('X7: close() stops the port and the tunnels open through it', async () => {
    proxy = await start();
    const { socket } = await connectThrough(`${HOST}:443`);
    socket.write(record(helloFor([ext(0, sniBody(HOST))])));
    await new Promise(r => setTimeout(r, 100));
    const closing = readUntil(socket, () => false);
    const port = proxy.port;
    await proxy.close();
    proxy = undefined;
    expect((await closing).closed).toBe(true);
    const refused = await new Promise<boolean>((r) => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); r(false); });
      s.once('error', () => r(true));
    });
    expect(refused).toBe(true);
  });
});
