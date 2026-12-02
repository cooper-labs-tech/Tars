import * as http from 'http';
import * as net from 'net';
import { lookup as dnsLookup } from 'dns/promises';
import { readHello } from './egress-hello';

/**
 * A load arrival's egress proxy (the load-window sandbox plan's C4; measured as
 * reports/load-sandbox/measure2/egress-proxy-v3.mjs). An HTTP CONNECT proxy on 127.0.0.1, one per arrival, through
 * which its setup, its session and its test reach the network (their environment names it: load-session.ts
 * egressEnv). It opens a tunnel only to a host of its task's `network` list, on 443, and only when:
 *  - every address the host resolves to is public (no loopback, private, link-local, CGNAT, unspecified, multicast or
 *    unique-local), and the tunnel goes to the address checked;
 *  - the tunnel's TLS ClientHello names that very host (egress-hello.ts: read as a server reads it, no ECH), and the
 *    host is sent that ClientHello re-framed as one record, then what followed.
 * Plain HTTP is refused. One line per request: the host, the verdict, why; never a byte of what goes through.
 * The sandbox (a later slice) lets a session's processes reach this port and no other of the network's.
 */

export interface EgressProxy {
  port: number;
  /** Stops it: its port, and every tunnel through it. */
  close(): Promise<void>;
}

/** An address as its 16 bytes, an IPv4 one as ::ffff:a.b.c.d; null for what is no address. Read by number, never by spelling. */
function bytesOf(ip: string): number[] | null {
  if (net.isIPv4(ip)) return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, ...ip.split('.').map(Number)];
  if (!net.isIPv6(ip)) return null;
  let text = ip.toLowerCase().split('%')[0];
  // A trailing IPv4 part (::ffff:1.2.3.4, ::1.2.3.4): its four bytes, the rest read as two groups of zeros.
  const v4 = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) text = `${v4[1]}0:0`;
  const [head, tail] = text.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? null : tail ? tail.split(':') : [];
  const groups = t === null ? h : [...h, ...new Array<string>(8 - h.length - t.length).fill('0'), ...t];
  if (groups.length !== 8) return null;
  const bytes = groups.flatMap(g => { const n = parseInt(g, 16); return [n >> 8, n & 0xff]; });
  if (v4) bytes.splice(12, 4, ...v4[2].split('.').map(Number));
  return bytes;
}

/**
 * The IPv4 address an IPv6 one carries, which reaches it: mapped (::ffff:0:0/96), SIIT (::ffff:0:0:0/96), compatible
 * (::/96 but :: and ::1), NAT64 (64:ff9b::/96, the IPv4 address behind the gateway) and 6to4 (2002::/16).
 */
function carriedV4(b: number[]): number[] | null {
  const zero = (from: number, to: number) => b.slice(from, to).every(x => x === 0);
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return b.slice(12);
  if (zero(0, 8) && b[8] === 0xff && b[9] === 0xff && zero(10, 12)) return b.slice(12);
  if (zero(0, 12) && !(zero(12, 15) && b[15] <= 1)) return b.slice(12);
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12)) return b.slice(12);
  if (b[0] === 0x20 && b[1] === 0x02) return b.slice(2, 6);
  return null;
}

/** Not public, an IPv4 address: unspecified, private, loopback, CGNAT, link-local, 192.0.0.0/24, benchmarking, multicast or reserved. */
function v4NotPublic([a, b, c]: number[]): boolean {
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0)
    || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/** Not public, an IPv6 address: unspecified, loopback, unique-local, link-local, site-local, multicast, local-use NAT64. */
function v6NotPublic(b: number[]): boolean {
  if (b.slice(0, 15).every(x => x === 0) && b[15] <= 1) return true;
  if ((b[0] & 0xfe) === 0xfc || b[0] === 0xff) return true;
  if (b[0] === 0xfe && (b[1] & 0x80) === 0x80) return true;
  return b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b[4] === 0x00 && b[5] === 0x01;
}

/**
 * Not a public address, read by its number: what an IPv6 address carries is held to the IPv4 rules (the Audit's I-1 on
 * #739, measured: `64:ff9b::a00:1` reaches 10.0.0.1 behind a NAT64 gateway). Anything that is no address is not public.
 */
export function notPublic(ip: string): boolean {
  const b = bytesOf(ip);
  if (!b) return true;
  const v4 = carriedV4(b);
  return v4 ? v4NotPublic(v4) : v6NotPublic(b);
}

/** Whether two addresses are the same, by number. */
function sameAddress(a: string, b: string): boolean {
  const x = bytesOf(a);
  const y = bytesOf(b);
  return !!x && !!y && x.every((v, i) => v === y[i]);
}

export function startEgressProxy(o: {
  /** The hosts it may open a tunnel to, as the task lists them (load-pool.ts: lower-case host names). */
  allow: string[];
  /** Every address of a host; a throw is none. */
  lookup?: (host: string) => Promise<string[]>;
  /** The connection upstream, to the address checked. */
  connect?: (address: string, port: number) => net.Socket;
  log?: (line: string) => void;
}): Promise<EgressProxy> {
  const allow = new Set(o.allow);
  const lookup = o.lookup ?? (async (host: string) => (await dnsLookup(host, { all: true, verbatim: true })).map(a => a.address));
  const connect = o.connect ?? ((address: string, port: number) => net.connect(port, address));
  const log = o.log ?? ((line: string) => console.log(`[egress] ${line}`));
  const sockets = new Set<net.Socket>();
  const keep = (s: net.Socket) => { sockets.add(s); s.on('close', () => sockets.delete(s)); };

  const server = http.createServer((req, res) => {
    log(`refused plain ${req.method}: plain HTTP is refused`);
    res.writeHead(403).end('egress: plain HTTP is refused\n');
  });
  server.on('connection', (s: net.Socket) => keep(s));
  server.on('connect', async (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    client.on('error', () => {});
    const target = String(req.url ?? '');
    const cut = target.lastIndexOf(':');
    const host = cut > 0 ? target.slice(0, cut) : target;
    const port = cut > 0 ? target.slice(cut + 1) : '';
    if (!allow.has(host) || port !== '443') {
      log(`refused CONNECT ${allow.has(host) ? host : 'a host off the list'}:${port}`);
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    let addresses: string[];
    try { addresses = await lookup(host); } catch { addresses = []; }
    if (!addresses.length || addresses.some(notPublic)) {
      log(`refused CONNECT ${host}: it resolves to ${addresses.length ? 'an address that is not public' : 'nothing'}`);
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const address = addresses[0];
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    let first = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    let decided = false;
    const decide = (): void => {
      const r = readHello(first);
      if ('more' in r) return;
      decided = true;
      client.off('data', onData);
      if ('refuse' in r) { log(`refused tunnel ${host}: ${r.refuse}`); client.destroy(); return; }
      if (r.sni !== host) { log(`refused tunnel ${host}: a ClientHello naming another host`); client.destroy(); return; }
      log(`opened tunnel ${host}:443`);
      client.pause();
      const upstream = connect(address, 443);
      keep(upstream);
      upstream.on('error', () => client.destroy());
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
      upstream.once('connect', () => {
        // Where the connection ended up, checked again before a byte goes up: the address checked, and public.
        const remote = upstream.remoteAddress ?? '';
        if (notPublic(remote) || !sameAddress(remote, address)) {
          log(`refused tunnel ${host}: it reached an address that is not the one checked`);
          upstream.destroy();
          client.destroy();
          return;
        }
        upstream.write(r.hello);
        if (r.rest.length) upstream.write(r.rest);
        upstream.pipe(client);
        client.pipe(upstream);
        client.resume();
      });
    };
    const onData = (chunk: Buffer): void => { first = Buffer.concat([first, chunk]); decide(); };
    client.on('data', onData);
    client.on('end', () => { if (!decided) log(`refused tunnel ${host}: no complete ClientHello`); });
    if (first.length) decide();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve({
        port: (server.address() as net.AddressInfo).port,
        close: () => new Promise<void>((done) => {
          server.close(() => done());
          for (const s of sockets) s.destroy();
        }),
      });
    });
  });
}
