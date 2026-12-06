/**
 * Hermes connection model: mirrors the contract implemented by Hermes
 * Desktop in apps/desktop/electron/connection-config.ts, so a Tars config
 * can be imported from (and stay compatible with) the user's existing setup.
 *
 * Auth models a gateway can advertise on GET /api/status:
 *  - token: static dashboard session token. REST uses the
 *    `X-Hermes-Session-Token` header, WS uses `?token=`.
 *  - oauth/cookie: the gateway gates behind a login flow and authenticates
 *    REST with an HttpOnly session cookie; WS upgrades need a single-use
 *    ticket minted at POST /api/auth/ws-ticket.
 */

import type { ErrorCode } from '../utils/answer-error';

export type HermesMode = 'local' | 'ssh' | 'remote' | 'cloud';
export type HermesAuthMode = 'token' | 'oauth';

export interface HermesSshConfig {
  host: string;
  user: string;
  /** SSH port on the remote host. Default 22. */
  port?: number;
  /** Path to a private key; falls back to the agent/default keys when empty. */
  keyPath?: string;
  /** Port the gateway listens on, on the remote host. Default 9119. */
  remotePort?: number;
  /** Local port the tunnel binds to. Default = remotePort. */
  localPort?: number;
}

export interface HermesConnection {
  mode: HermesMode;
  /** local: the gateway port on this machine (default 9119). */
  localPort?: number;
  ssh?: HermesSshConfig;
  /** remote/cloud: absolute gateway URL. */
  url?: string;
  authMode?: HermesAuthMode;
  /** Static session token (token auth) or the stored gateway token. */
  token?: string;
  /** cloud only: organisation/workspace slug. */
  org?: string;
}

export const HERMES_DEFAULT_PORT = 9119;

export function defaultHermesConnection(): HermesConnection {
  return { mode: 'local', localPort: HERMES_DEFAULT_PORT, authMode: 'token' };
}

/**
 * The X-Hermes-Session-Token to send, which only token auth has. Switching the
 * form to OAuth hides the token and keeps it, so under OAuth the gateway gets
 * the session cookie alone, as Hermes Desktop does: it drops the stored token
 * when the auth mode is oauth.
 */
export function sessionToken(conn: HermesConnection): string | undefined {
  return conn.authMode === 'oauth' ? undefined : conn.token;
}

/**
 * What a call says when the address in Settings, Hermes is not a URL: Tars's words, with no code, and never what was
 * typed, which can hold anything.
 */
export const NOT_A_GATEWAY_URL = 'The Hermes address set in Settings is not a valid URL. Correct it in Settings, Hermes.';

/**
 * What anyone but the log reads of a connection file Tars cannot use (the pages, the agents' Kanban, the user on
 * Telegram): the reason configuredHermesConnection gives names the file by its full path, which holds the account's
 * name, so it goes to the log only.
 */
export const CONNECTION_UNUSABLE = 'Tars could not read the Hermes connection; save it again in Settings, Hermes.';

/** The HTTP base URL a given config resolves to. */
export function resolveHermesBaseUrl(conn: HermesConnection): string {
  switch (conn.mode) {
    case 'local':
      return `http://127.0.0.1:${conn.localPort || HERMES_DEFAULT_PORT}`;
    case 'ssh': {
      const local = conn.ssh?.localPort || conn.ssh?.remotePort || HERMES_DEFAULT_PORT;
      return `http://127.0.0.1:${local}`;
    }
    case 'remote':
    case 'cloud':
    default:
      return (conn.url || '').trim().replace(/\/+$/, '');
  }
}

/**
 * What a person can do about a gateway Tars could not talk to, chosen by the cause's code and never by the error's
 * words, which no longer reach the window: the advice the Kanban gave from them. The gateway is named by its host and
 * port alone, as a URL can hold a path, and a name and password. Said by the pages' calls (viaGateway) and by the
 * gateway's probe (probeHermes) alike.
 */
export function gatewayAdvice(code: ErrorCode | undefined, conn: HermesConnection): string | undefined {
  let at: string;
  try {
    at = new URL(resolveHermesBaseUrl(conn)).host;
  } catch {
    return undefined;
  }
  switch (code) {
    case 'offline': return `Hermes does not answer at ${at}. Start Hermes, or check its address in Settings.`;
    case 'timeout': return `Hermes did not answer in time at ${at}. It may be offline, or out of the network's reach.`;
    case 'tls': return `The certificate of Hermes at ${at} was refused. Check it, or use http for a tunnelled port.`;
    default: return undefined;
  }
}
