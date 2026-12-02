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

/** Not a public address: loopback, private, link-local, CGNAT, unspecified, multicast or broadcast, IPv6 unique-local or a mapped one. */
export function notPublic(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return notPublic(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9')
    || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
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
