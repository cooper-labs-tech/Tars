/**
 * Linear connected to Tars: Tars's own Linear app, the window's Connect through the PKCE sign-in (linear-auth.ts), and
 * the tokens it brings back kept sealed (sealed-store.ts) and refreshed before they end (step 2 of the kanbans, the
 * first piece of #726's part 2).
 *
 * - The client id is Tars's Linear app's, registered by the owner on 04/12: public, as an app's id is, with no secret,
 *   none handed over and none in the tree. The app is public (other workspaces can install it) and its one callback
 *   is http://127.0.0.1:47833/oauth/linear/callback.
 * - Nothing about the sign-in comes from the window: not the client id, not a URL, not the port. `signIn` below is for
 *   the tests' stand-ins and is set by no channel.
 * - The browser opens only once the store can seal, so a sign-in never ends in tokens with nowhere to go.
 * - The window gets a state, never a token.
 * - An access token with less than 5 minutes left is refreshed before it is handed out. Linear rotates the refresh
 *   token: the new pair is sealed before the new access token is handed out, so a crash after it leaves a refresh
 *   token that still works. One refresh at a time: callers that ask together share it, or the second would spend a
 *   refresh token Linear has already rotated.
 * - A refresh Linear refuses with invalid_grant ends the connection, and the dead tokens are removed; any other failure
 *   (Linear not answering, a 5xx) keeps them, to try again.
 * - A connect that fails changes nothing that was there.
 * - One connect at a time: a second one while a sign-in is open (a double click) is refused before anything starts,
 *   so Cancel and Disconnect still reach the open one.
 * - A refresh belongs to the connection it started under. Connect and Disconnect each start a new one, and a refresh
 *   that ends after either writes nothing, removes nothing and hands nothing out: a Disconnect stays one, and an old
 *   grant's invalid_grant cannot remove the tokens a new Connect kept.
 *
 * Not here yet, by #726's plan: the sealed store opening only in Tars's own home and profile, the project links, the
 * claims, the registry, and the E2E of the whole chain.
 */

import { startLinearSignIn, refreshLinearToken, LinearRefused, type LinearTokens } from './linear-auth';
import type { SealedRead } from '../sealed-store';

/** Tars's Linear app (public: an OAuth app's client id is not a secret). */
export const LINEAR_CLIENT_ID = '4cdd3a8ba17b1773e6e8329f4b28c568';

/** The sealed file the tokens live in, under the private folder. */
export const LINEAR_TOKENS_FILE = 'linear-tokens.sealed';

/** An access token with less than this left is refreshed before it is handed out. */
const REFRESH_MARGIN_MS = 5 * 60_000;

export interface LinearTokenStore {
  available(): { ok: true } | { ok: false; why: string };
  read(): SealedRead;
  write(value: string): { ok: true } | { ok: false; why: string };
  remove(): void;
}

export type LinearStatus =
  | { state: 'connected'; scope: string }
  | { state: 'not-configured' }
  | { state: 'unusable'; why: string };

export type LinearAccess = { ok: true; token: string } | { ok: false; why: string; needsSignIn?: true };

type Read = { ok: true; tokens: LinearTokens | null } | { ok: false; why: string };

function tokensOf(value: string): LinearTokens | null {
  try {
    const t = JSON.parse(value) as Partial<LinearTokens>;
    if (typeof t.accessToken === 'string' && typeof t.refreshToken === 'string' && typeof t.expiresAt === 'number') {
      return { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt, scope: typeof t.scope === 'string' ? t.scope : '' };
    }
  } catch { /* said below */ }
  return null;
}

export function linearConnection(opts: {
  store: LinearTokenStore;
  /** Opens Linear's page in the browser. A throw or a rejection ends the sign-in, saying why. */
  openUrl: (url: string) => void | Promise<unknown>;
  now?: () => number;
  /** The tests' stand-ins of Linear. No channel sets them. */
  signIn?: { port?: number; tokenUrl?: string; authorizeUrl?: string; timeoutMs?: number };
}) {
  const now = opts.now ?? Date.now;
  let signIn: ReturnType<typeof startLinearSignIn> | null = null;
  let refreshing: Promise<LinearAccess> | null = null;
  /** Which connection the tokens on disk belong to: a successful Connect and a Disconnect each start a new one. */
  let generation = 0;

  function newConnection(): void {
    generation++;
    refreshing = null;
  }

  function read(): Read {
    const r = opts.store.read();
    if (!r.ok) return r;
    if (r.value === null) return { ok: true, tokens: null };
    const tokens = tokensOf(r.value);
    return tokens ? { ok: true, tokens } : { ok: false, why: 'Linear\'s sealed tokens are not in the shape Tars writes, so they are not used. Connect again.' };
  }

  function keep(tokens: LinearTokens): { ok: true } | { ok: false; why: string } {
    const w = opts.store.write(JSON.stringify(tokens));
    return w.ok ? w : { ok: false, why: `Linear's tokens could not be kept sealed: ${w.why}` };
  }

  /** What a refresh that outlived its connection answers: it has written and removed nothing. */
  function overtaken(): LinearAccess {
    const r = read();
    return r.ok && r.tokens
      ? { ok: false, why: 'Linear was connected again while its token was being refreshed. Ask again.' }
      : { ok: false, needsSignIn: true, why: 'Linear was disconnected while its token was being refreshed: connect it again.' };
  }

  async function refresh(tokens: LinearTokens): Promise<LinearAccess> {
    const mine = generation;
    let next: LinearTokens;
    try {
      next = await refreshLinearToken({ clientId: LINEAR_CLIENT_ID, refreshToken: tokens.refreshToken, tokenUrl: opts.signIn?.tokenUrl });
    } catch (err) {
      if (generation !== mine) return overtaken();
      const why = err instanceof Error ? err.message : String(err);
      if (err instanceof LinearRefused && err.oauthError === 'invalid_grant') {
        opts.store.remove();
        return { ok: false, needsSignIn: true, why: `${why} Linear's connection has ended: connect it again.` };
      }
      return { ok: false, why: `${why} Try again in a moment.` };
    }
    if (generation !== mine) return overtaken();
    const kept = keep(next);
    if (!kept.ok) {
      // The refresh token sealed on disk is now spent: Linear rotated it.
      opts.store.remove();
      return { ok: false, needsSignIn: true, why: `${kept.why} Connect again.` };
    }
    return { ok: true, token: next.accessToken };
  }

  return {
    status(): LinearStatus {
      const r = read();
      if (!r.ok) return { state: 'unusable', why: r.why };
      return r.tokens ? { state: 'connected', scope: r.tokens.scope } : { state: 'not-configured' };
    },

    /** Opens Linear's consent page and waits for its answer. The tokens are sealed; the caller gets none. */
    async connect(): Promise<{ ok: true } | { ok: false; why: string }> {
      const can = opts.store.available();
      if (!can.ok) return { ok: false, why: `Linear cannot be connected: ${can.why}` };
      if (signIn) return { ok: false, why: 'A Linear sign-in is already open: finish it in the browser, or cancel it.' };
      signIn = startLinearSignIn({
        clientId: LINEAR_CLIENT_ID,
        openUrl: opts.openUrl,
        port: opts.signIn?.port,
        tokenUrl: opts.signIn?.tokenUrl,
        authorizeUrl: opts.signIn?.authorizeUrl,
        timeoutMs: opts.signIn?.timeoutMs,
      });
      const mine = signIn;
      let tokens: LinearTokens;
      try {
        tokens = await mine.done;
      } catch (err) {
        return { ok: false, why: err instanceof Error ? err.message : String(err) };
      } finally {
        if (signIn === mine) signIn = null;
      }
      const kept = keep(tokens);
      if (kept.ok) newConnection();
      return kept;
    },

    cancel(): void {
      signIn?.cancel();
    },

    disconnect(): void {
      signIn?.cancel();
      opts.store.remove();
      newConnection();
    },

    /** The access token, refreshed first when it ends within 5 minutes. For Tars's own calls to Linear, never the window. */
    accessToken(): Promise<LinearAccess> {
      if (refreshing) return refreshing;
      const r = read();
      if (!r.ok) return Promise.resolve({ ok: false, needsSignIn: true, why: r.why });
      if (!r.tokens) return Promise.resolve({ ok: false, needsSignIn: true, why: 'Linear is not connected to Tars: connect it in Settings, Kanban.' });
      if (r.tokens.expiresAt - now() > REFRESH_MARGIN_MS) return Promise.resolve({ ok: true, token: r.tokens.accessToken });
      const p: Promise<LinearAccess> = refresh(r.tokens).finally(() => { if (refreshing === p) refreshing = null; });
      refreshing = p;
      return p;
    },
  };
}

export type LinearConnection = ReturnType<typeof linearConnection>;
