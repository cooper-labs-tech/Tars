/**
 * Linear's sign-in for Tars: OAuth 2 with PKCE (S256 only) and no client secret, the browser coming back to a
 * listener on 127.0.0.1 (step 2 of the kanbans; the Audit's S4 on #718).
 *
 * - The listener takes the loopback alone, never every interface, and only for the sign-in: it closes when the sign-in
 *   ends, whether Linear answered, the owner refused, the token endpoint failed or the time ran out.
 * - A callback is taken only with the sign-in's own `state`. Any other is answered 400 and changes nothing: the
 *   sign-in goes on, so another program cannot end it. A program holding the port first would get a code it cannot
 *   use without the verifier, which never leaves Tars but in the exchange.
 * - One sign-in at a time, and one answer per sign-in: once a callback with the sign-in's state has been taken, a
 *   second (the tab reloaded) is told so and spends nothing, since Linear refuses a code used twice and may then
 *   revoke what it issued for it.
 * - A browser that does not open (a throw, or a rejection) ends the sign-in at once, saying so, rather than leaving
 *   it to run out of time with nothing on screen.
 * - The tokens come back to the caller, which keeps them sealed (sealed-store.ts). Nothing here writes them.
 *
 * Whether Linear accepts a public client with PKCE alone is the measurement the Audit asked for (S4): it is made on
 * the owner's registered app, the only one with a client id.
 */

import * as http from 'http';
import * as crypto from 'crypto';
import type { AddressInfo } from 'net';

export const LINEAR_AUTHORIZE_URL = 'https://linear.app/oauth/authorize';
export const LINEAR_TOKEN_URL = 'https://api.linear.app/oauth/token';
/** The loopback port registered with Tars's Linear app (its callback URL). */
export const LINEAR_CALLBACK_PORT = 47833;
const CALLBACK_PATH = '/oauth/linear/callback';
const SCOPES = 'read,write';

export interface LinearTokens {
  accessToken: string;
  refreshToken: string;
  /** When the access token ends, in ms since the epoch. */
  expiresAt: number;
  scope: string;
}

/** Linear's token endpoint answered with a refusal. `oauthError` is its OAuth error code (`invalid_grant`...), if any. */
export class LinearRefused extends Error {
  constructor(message: string, readonly oauthError: string | null) {
    super(message);
  }
}

let signingIn = false;

function tokensOf(json: unknown, now: number): LinearTokens {
  const t = json as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown } | null;
  if (typeof t?.access_token !== 'string' || typeof t.refresh_token !== 'string') {
    throw new Error('Linear answered without the tokens it was asked for.');
  }
  const seconds = typeof t.expires_in === 'number' && t.expires_in > 0 ? t.expires_in : 0;
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now + seconds * 1000, scope: typeof t.scope === 'string' ? t.scope : '' };
}

/** A token request, as a form, with no client secret. */
async function tokenRequest(tokenUrl: string, form: Record<string, string>): Promise<LinearTokens> {
  let res: Response;
  try {
    res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new Error(`Linear did not answer: ${err instanceof Error ? err.message : String(err)}.`);
  }
  const json = await res.json().catch(() => null) as { error?: unknown; error_description?: unknown } | null;
  if (!res.ok) {
    const why = [json?.error, json?.error_description].filter(v => typeof v === 'string' && v).join(': ') || `HTTP ${res.status}`;
    throw new LinearRefused(`Linear refused: ${why}.`, typeof json?.error === 'string' ? json.error : null);
  }
  return tokensOf(json, Date.now());
}

/** A new access token for a refresh token. Linear rotates the refresh token: keep the one this returns. */
export function refreshLinearToken(opts: { clientId: string; refreshToken: string; tokenUrl?: string }): Promise<LinearTokens> {
  return tokenRequest(opts.tokenUrl ?? LINEAR_TOKEN_URL, { grant_type: 'refresh_token', refresh_token: opts.refreshToken, client_id: opts.clientId });
}

const PAGE = (title: string, line: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px system-ui;padding:40px"><h2>${title}</h2><p>${line}</p>`;

/**
 * Opens Linear's consent page in the owner's browser (`openUrl`) and waits for its answer on the loopback. `done`
 * resolves with the tokens, or rejects with why in words.
 */
export function startLinearSignIn(opts: {
  clientId: string;
  openUrl: (url: string) => void | Promise<unknown>;
  port?: number;
  tokenUrl?: string;
  authorizeUrl?: string;
  timeoutMs?: number;
}): { done: Promise<LinearTokens>; listeningOn: () => string | null; cancel: () => void } {
  const port = opts.port ?? LINEAR_CALLBACK_PORT;
  if (signingIn) {
    return { done: Promise.reject(new Error('A Linear sign-in is already open: finish it in the browser, or wait for it to end.')), listeningOn: () => null, cancel: () => undefined };
  }
  signingIn = true;
  const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(24).toString('base64url');
  let server: http.Server | null = null;
  let timer: NodeJS.Timeout | null = null;
  let finish: (err: Error | null, tokens?: LinearTokens) => void = () => undefined;
  /** This sign-in's answer has been taken: a second one with its state spends nothing. */
  let answered = false;

  const done = new Promise<LinearTokens>((resolve, reject) => {
    let over = false;
    finish = (err, tokens) => {
      if (over) return;
      over = true;
      signingIn = false;
      if (timer) clearTimeout(timer);
      server?.close();
      server?.closeAllConnections?.();
      if (err) reject(err); else resolve(tokens!);
    };

    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', redirectUri);
      if (url.pathname !== CALLBACK_PATH) { res.writeHead(404).end(); return; }
      // Not this sign-in's: refused, and the sign-in goes on.
      if (url.searchParams.get('state') !== state) {
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Not this sign-in', 'This answer does not belong to the sign-in Tars opened. Nothing was done.'));
        return;
      }
      if (answered) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Already received', 'Tars already has this answer. You can close this tab.'));
        return;
      }
      const error = url.searchParams.get('error');
      if (error) {
        answered = true;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Linear was not connected', 'You can close this tab.'));
        finish(new Error(error === 'access_denied' ? 'The sign-in was refused in Linear.' : `Linear refused the sign-in: ${error}.`));
        return;
      }
      const code = url.searchParams.get('code');
      if (!code) { res.writeHead(400).end(); return; }
      answered = true;
      tokenRequest(opts.tokenUrl ?? LINEAR_TOKEN_URL, {
        grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: opts.clientId, code_verifier: verifier,
      }).then(tokens => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Linear is connected to Tars', 'You can close this tab.'));
        finish(null, tokens);
      }, (err: Error) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Linear was not connected', 'Tars says why. You can close this tab.'));
        finish(err);
      });
    });
    server.on('error', (err: NodeJS.ErrnoException) => {
      finish(new Error(err.code === 'EADDRINUSE'
        ? `Port ${port} on 127.0.0.1 is held by another program, so Linear cannot come back to Tars. Close it, then connect again.`
        : `Tars cannot listen for Linear's answer on 127.0.0.1:${port}: ${err.message}.`));
    });
    server.listen(port, '127.0.0.1', () => {
      const authorize = new URL(opts.authorizeUrl ?? LINEAR_AUTHORIZE_URL);
      authorize.search = new URLSearchParams({
        client_id: opts.clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES, state,
        code_challenge: challenge, code_challenge_method: 'S256',
      }).toString();
      Promise.resolve().then(() => opts.openUrl(authorize.toString())).catch((err: unknown) => {
        finish(new Error(`The browser did not open Linear's page, so the sign-in ended: ${err instanceof Error ? err.message : String(err)}.`));
      });
    });
    timer = setTimeout(() => finish(new Error('The Linear sign-in ran out of time. Connect again.')), opts.timeoutMs ?? 5 * 60_000);
  });

  // The sign-in can end before its caller awaits it (a refusal the browser brings back at once): marked as handled
  // here, so that is no unhandled rejection in the main process. The caller still gets the rejection when it awaits.
  done.catch(() => undefined);
  return {
    done,
    listeningOn: () => ((server?.address() as AddressInfo | null)?.address ?? null),
    cancel: () => finish(new Error('The Linear sign-in was cancelled.')),
  };
}
