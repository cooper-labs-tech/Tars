/**
 * A renderer pack, checked whole by the main process and then served from memory (BAC-682, DESIGN-B §5; the Audit's B1).
 *
 * checkPack takes the manifest, its signature and a way to read each listed file once. It refuses the pack unless the
 * owner signed the manifest (namespace tars-renderer-pack), the pack is for this app version and this IPC contract,
 * its seq is above the highest accepted (anti-rollback), every listed file is there with its size and SHA-256, and
 * every html file's inline scripts are the ones the manifest lists for the CSP. It never reads a file the manifest does
 * not list. What it returns holds the bytes it checked: servePackFile serves from them, never the disk again, and checks
 * each file's SHA-256 again as it serves it.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { verifySshsig, type PinnedKey } from '../signing/sshsig';
import { SIGNING_NAMESPACES } from '../../constants/signing-keys';
import { parseManifest, isPackPath } from './manifest';
import { contentSecurityPolicy, inlineScriptHashes } from './csp';

export interface VerifiedPack {
  appVersion: string;
  seq: number;
  files: Map<string, { bytes: Buffer; sha256: string }>;
  inlineScripts: Record<string, string[]>;
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

export function checkPack(input: {
  manifest: Buffer;
  signature: string;
  readFile: (packPath: string) => Buffer | undefined;
  appVersion: string;
  contract: string;
  highestSeq: number;
  pinned: ReadonlyArray<PinnedKey>;
}): { ok: true; pack: VerifiedPack } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why });
  const signed = verifySshsig(input.manifest, input.signature, { namespace: SIGNING_NAMESPACES.rendererPack, pinned: input.pinned });
  if (!signed.ok) return no(`not signed by the owner: ${signed.why}`);
  const parsed = parseManifest(input.manifest);
  if (!parsed.ok) return no(parsed.why);
  const m = parsed.manifest;
  if (m.appVersion !== input.appVersion) return no(`made for version ${m.appVersion}, not ${input.appVersion}`);
  if (m.contract !== input.contract) return no('made for another IPC contract than this version\'s');
  if (m.seq <= input.highestSeq) return no(`older than a pack already accepted (seq ${m.seq}, accepted ${input.highestSeq})`);
  const files = new Map<string, { bytes: Buffer; sha256: string }>();
  for (const [p, want] of Object.entries(m.files)) {
    let bytes: Buffer | undefined;
    try {
      bytes = input.readFile(p);
    } catch {
      bytes = undefined;
    }
    if (!bytes) return no(`${p} is missing`);
    // A copy: nobody holding the buffer read can change what is served.
    const copy = Buffer.from(bytes);
    if (copy.length !== want.size || sha256(copy) !== want.sha256) return no(`${p} is not the file the owner signed`);
    files.set(p, { bytes: copy, sha256: want.sha256 });
  }
  for (const [p, entry] of files) {
    if (!p.endsWith('.html')) continue;
    const listed = new Set(m.inlineScripts[p] ?? []);
    if (!inlineScriptHashes(entry.bytes.toString('utf8')).every(h => listed.has(h))) return no(`${p} holds an inline script the manifest does not list`);
  }
  return { ok: true, pack: { appVersion: m.appVersion, seq: m.seq, files, inlineScripts: m.inlineScripts } };
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

/** One app:// request answered from the checked pack: its bytes, checked again; 404 for any path it does not list. */
export function servePackFile(pack: VerifiedPack, urlPath: string, opts: { connectSrc: readonly string[] }): {
  status: 200 | 404 | 500; body?: Buffer; headers: Record<string, string>;
} {
  let p = urlPath;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    return { status: 404, headers: {} };
  }
  if (p === '' || p === '/') p = '/index.html';
  if (p.endsWith('/')) p += 'index.html';
  p = p.replace(/^\/+/, '');
  if (!isPackPath(p)) return { status: 404, headers: {} };
  const entry = pack.files.get(p);
  if (!entry) return { status: 404, headers: {} };
  if (sha256(entry.bytes) !== entry.sha256) return { status: 500, headers: {} };
  const headers: Record<string, string> = { 'Content-Type': MIME[path.extname(p).toLowerCase()] ?? 'application/octet-stream' };
  if (p.endsWith('.html')) headers['Content-Security-Policy'] = contentSecurityPolicy(pack.inlineScripts[p] ?? [], opts.connectSrc);
  return { status: 200, body: Buffer.from(entry.bytes), headers };
}
