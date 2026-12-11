/**
 * The window's Content-Security-Policy (BAC-682, DESIGN-B §5, the Audit's correction 1): no 'unsafe-inline', no eval,
 * no remote script. An inline script runs only when its SHA-256 is listed, for a pack in its signed manifest; a script
 * a page makes at runtime from fetched text has another hash and does not run. connect-src is what was measured.
 */
import crypto from 'node:crypto';

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

/** The CSP hashes (`sha256-<base64>`) of an html file's inline scripts, in order: a script with a src is not inline. */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(SCRIPT)) {
    if (/\bsrc\s*=/i.test(m[1])) continue;
    out.push(`sha256-${crypto.createHash('sha256').update(m[2], 'utf8').digest('base64')}`);
  }
  return out;
}

/** The header: these inline hashes, these origins to connect to (beside the window's own). */
export function contentSecurityPolicy(hashes: readonly string[], connectSrc: readonly string[]): string {
  const script = ["'self'", ...[...new Set(hashes)].map(h => `'${h}'`)].join(' ');
  const connect = ["'self'", ...connectSrc].join(' ');
  return `script-src ${script}; object-src 'none'; base-uri 'none'; connect-src ${connect}`;
}
