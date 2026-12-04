/**
 * What Tars hands the system to open outside it: a web page, or from a link in the window a mail link, and nothing
 * else.
 *
 * shell.openExternal gives a URL to whatever the system registered for its scheme: a file: URL opens or runs a local
 * file, and another scheme starts the app that claims it, the rest of the URL as its input. So a URL goes only when it
 * parses as an absolute URL, its scheme is one its caller allows, and it holds no user name or password; and what goes
 * is the URL as parsed, never the string as given. A refusal is logged with where it came from and why, never the URL,
 * which can hold a token.
 *
 * Every way out goes through here: the window's channel (app:openExternal, handlers/ipc-handlers.ts), and a link the
 * window follows or a window it opens (core/window-manager.ts hardenWindow). No other file of the main process names
 * shell's openExternal (__tests__/electron/utils/external-url-one-way.test.ts).
 */

import { shell } from 'electron';

export type WebScheme = 'https:' | 'http:' | 'mailto:';

/** The window's channel: the update's download, so never plain HTTP. */
export const OPENS_HTTPS: readonly WebScheme[] = ['https:'];
/**
 * A link in the window (a note's, a report's, the vault's attachments on loopback): a web page either way, or a mail
 * link, which the Vault's notes and a report's links draw as links.
 */
export const OPENS_WEB: readonly WebScheme[] = ['https:', 'http:', 'mailto:'];

/** The URL to open, as parsed, or why it is not opened. */
export function externalUrlOf(raw: unknown, schemes: readonly WebScheme[]): { href: string } | { refused: string } {
  if (typeof raw !== 'string') return { refused: 'not a URL' };
  let url: URL;
  try { url = new URL(raw); } catch { return { refused: 'not an absolute URL' }; }
  // An http: or https: URL parses only with a host; a mail link has none.
  if (!(schemes as readonly string[]).includes(url.protocol)) return { refused: 'not a link Tars opens' };
  if (url.username || url.password) return { refused: 'a user name or a password in it' };
  return { href: url.protocol === 'mailto:' ? mailLink(url) : url.href };
}

/** The fields of a mail link the mail app gets; some mail apps read others too (an attachment, a header). */
const MAIL_FIELDS = new Set(['to', 'cc', 'bcc', 'subject', 'body']);

/** A mail link with its addresses and only those fields, each as it was written. */
function mailLink(url: URL): string {
  const kept = url.search.slice(1).split('&').filter((field) => {
    try { return MAIL_FIELDS.has(decodeURIComponent(field.split('=')[0]).toLowerCase()); } catch { return false; }
  });
  return `mailto:${url.pathname}${kept.length ? `?${kept.join('&')}` : ''}`;
}

/** Opens it in the system's browser when it is a web page of `schemes`; false, logged, when it is refused. */
export function openExternalUrl(raw: unknown, schemes: readonly WebScheme[], from: string): boolean {
  const url = externalUrlOf(raw, schemes);
  if ('refused' in url) {
    console.warn(`[external-url] ${from}: not opened, ${url.refused}`);
    return false;
  }
  const href = url.href;
  void (async () => { await shell.openExternal(href); })().catch((err: unknown) => {
    console.warn(`[external-url] ${from}: the system did not open it: ${err instanceof Error ? err.name : 'error'}`);
  });
  return true;
}
