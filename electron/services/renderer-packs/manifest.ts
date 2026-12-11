/**
 * A renderer pack's manifest (BAC-682, DESIGN-B §5): what the owner signs. Read strictly: an unknown field, a path that
 * could leave the pack, an extension a window never needs, a number that is not a whole positive one, anything not
 * exactly the format, and the whole pack is refused. Never throws.
 */
export const PACK_FORMAT = 'tars-renderer-pack';
export const PACK_FORMAT_VERSION = 1;

/** What a window's export holds, and nothing that runs outside the window (no .node, no script, no preload). */
const EXTENSIONS = new Set(['.html', '.js', '.css', '.json', '.txt', '.svg', '.png', '.jpg', '.webp', '.ico', '.woff2']);
const MAX_FILES = 5_000;

export interface PackManifest {
  format: typeof PACK_FORMAT;
  formatVersion: 1;
  appVersion: string;
  /** Rises with each pack of one app version: the anti-rollback. */
  seq: number;
  /** The IPC contract the pack was built against (ipc-contract.ts). */
  contract: string;
  createdAt: string;
  files: Record<string, { sha256: string; size: number }>;
  /** For each html file, the CSP hashes (`sha256-<base64>`) of its inline scripts (csp.ts). */
  inlineScripts: Record<string, string[]>;
}

const KEYS = ['format', 'formatVersion', 'appVersion', 'seq', 'contract', 'createdAt', 'files', 'inlineScripts'];

/** A path inside the pack, as the manifest may name one: relative, forward slashes, no dot segment, a window's extension. */
export function isPackPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.length > 512) return false;
  if (p.startsWith('/') || p.includes('\\') || p.includes('%') || p.includes('\0') || /[\u0000-\u001f]/.test(p)) return false;
  const parts = p.split('/');
  if (parts.some(s => s === '' || s === '.' || s === '..')) return false;
  const dot = p.lastIndexOf('.');
  return dot > p.lastIndexOf('/') && EXTENSIONS.has(p.slice(dot).toLowerCase());
}

const wholePositive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const wholeOrZero = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

export function parseManifest(bytes: Buffer): { ok: true; manifest: PackManifest } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why: `the pack's manifest: ${why}` });
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(bytes.toString('utf8'));
  } catch {
    return no('not JSON');
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return no('not an object');
  const extra = Object.keys(m).filter(k => !KEYS.includes(k));
  if (extra.length) return no(`unknown field ${extra[0]}`);
  if (m.format !== PACK_FORMAT || m.formatVersion !== PACK_FORMAT_VERSION) return no('another format');
  if (typeof m.appVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.appVersion)) return no('no app version');
  if (!wholePositive(m.seq)) return no('seq is not a whole positive number');
  if (typeof m.contract !== 'string' || !/^[0-9a-f]{64}$/.test(m.contract)) return no('no contract');
  if (typeof m.createdAt !== 'string' || Number.isNaN(Date.parse(m.createdAt))) return no('no date');
  const files = m.files as Record<string, unknown>;
  if (!files || typeof files !== 'object' || Array.isArray(files)) return no('no files');
  const names = Object.keys(files);
  if (names.length === 0 || names.length > MAX_FILES) return no('no files, or too many');
  for (const name of names) {
    if (!isPackPath(name)) return no(`a path Tars never serves (${JSON.stringify(name).slice(0, 80)})`);
    const f = files[name] as Record<string, unknown>;
    if (!f || typeof f !== 'object' || Object.keys(f).sort().join() !== 'sha256,size') return no(`${name}: not a file entry`);
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256) || !wholeOrZero(f.size)) return no(`${name}: no sha256 or size`);
  }
  if (new Set(names.map(n => n.toLowerCase())).size !== names.length) return no('two paths equal but for case');
  const inline = m.inlineScripts as Record<string, unknown>;
  if (!inline || typeof inline !== 'object' || Array.isArray(inline)) return no('no inline scripts');
  for (const [html, hashes] of Object.entries(inline)) {
    if (!html.endsWith('.html') || !names.includes(html)) return no(`inline scripts of a file not listed (${html})`);
    if (!Array.isArray(hashes) || !hashes.every(h => typeof h === 'string' && /^sha256-[A-Za-z0-9+/]{43}=$/.test(h))) return no(`${html}: bad inline script hashes`);
  }
  return { ok: true, manifest: m as unknown as PackManifest };
}
