/**
 * Who serves an endpoint's model, comparable across installs, for each traced session that leaves (01/12; the
 * back-office's contract: backoffice/API.md § 5, `endpointProvider` and `endpointHost`). Classified from the address
 * the owner approved, the one the session was traced at (trace-store.ts endpointBaseUrlOf), never resolved:
 * - a public API host on Tars's own list (PUBLIC_API_HOSTS), compared lowercase and whole: its provider, and its host;
 * - an address on this machine or a private network (isPrivateHost, the proxy's own rule): `local`, no host;
 * - anything else: `other`, no host.
 * A private or network host never leaves Tars; neither does the address itself.
 */

/** The back-office's closed list. */
export const ENDPOINT_PROVIDERS = ['openai', 'anthropic', 'openrouter', 'google', 'deepseek', 'local', 'other'] as const;
export type EndpointProvider = typeof ENDPOINT_PROVIDERS[number];

/** The public API hosts whose name may leave, each with its provider: the back-office's list, exactly. */
export const PUBLIC_API_HOSTS: Readonly<Record<string, Exclude<EndpointProvider, 'local' | 'other'>>> = Object.freeze({
  'api.openai.com': 'openai',
  'api.anthropic.com': 'anthropic',
  'openrouter.ai': 'openrouter',
  'generativelanguage.googleapis.com': 'google',
  'api.deepseek.com': 'deepseek',
});

/**
 * A host on this machine or a private network, as a URL gives it (IPv6 in brackets or not): loopback (127/8, ::1,
 * localhost and *.localhost), RFC 1918 (10/8, 172.16/12, 192.168/16), 100.64.0.0/10 where encrypted overlays such as
 * WireGuard live, fc00::/7 and IPv6 link-local. No name is resolved to decide.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(':')) return /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  return false;
}

/** The class of an approved address, or null when there is none or it does not parse (the fields then stay absent). */
export function endpointClassOf(baseUrl: string | null | undefined): { provider: EndpointProvider; host?: string } | null {
  if (!baseUrl) return null;
  let u: URL;
  try { u = new URL(baseUrl); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PUBLIC_API_HOSTS, host)) return { provider: PUBLIC_API_HOSTS[host], host };
  return { provider: isPrivateHost(host) ? 'local' : 'other' };
}
