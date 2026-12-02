import { describe, it, expect, afterEach } from 'vitest';
import * as http from 'node:http';
import * as net from 'node:net';
import * as crypto from 'node:crypto';
import { startLinearSignIn, refreshLinearToken, type LinearTokens } from '../../../../electron/services/kanban/linear-auth';

/**
 * Linear's sign-in for Tars: OAuth 2 with PKCE and no client secret, the browser coming back to a loopback listener
 * (step 2 of the kanbans; the Audit's S4 on #718). Linear's real token endpoint is not called: a stand-in plays it,
 * and a request to the callback plays the browser. Whether Linear accepts a public client with PKCE alone is measured
 * on the owner's registered app, not here.
 *
 * How it fails, written before the code:
 *  1. The listener takes every interface, not 127.0.0.1 alone.
 *  2. The authorize URL lacks the S256 challenge, offers `plain`, or carries the verifier itself.
 *  3. A callback with a wrong state is taken: its code is exchanged.
 *  4. A wrong-state callback ends the sign-in, so anyone on the machine can stop it.
 *  5. The listener stays open after the sign-in ends: success, a refusal, Linear's error, or the time limit.
 *  6. The exchange sends a client secret, or leaves out the verifier or the redirect URI.
 *  7. Linear's `error=access_denied`, or a token endpoint that refuses, hangs or throws raw, instead of a refusal
 *     in words.
 *  8. A second sign-in starts while one is open, on the same port.
 *  9. A refresh does not keep the rotated refresh token, or a refused refresh is not said.
 * 10. The port held by another program: the sign-in hangs instead of saying so.
 */

const CLIENT_ID = 'test-client-id';
type Seen = { body: URLSearchParams };
let servers: http.Server[] = [];
afterEach(async () => { await Promise.all(servers.map(s => new Promise(r => s.close(() => r(null))))); servers = []; });

async function freePort(): Promise<number> {
  return new Promise(resolve => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
  });
}

/** A stand-in of Linear's token endpoint. `answer` decides its reply. */
async function tokenEndpoint(answer: (body: URLSearchParams) => { status: number; json: unknown }): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      const body = new URLSearchParams(raw);
      seen.push({ body });
      const a = answer(body);
      res.writeHead(a.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(a.json));
    });
  });
  servers.push(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/oauth/token`, seen };
}

const TOKENS = { access_token: 'lin_oauth_ACCESS', refresh_token: 'lin_REFRESH_1', expires_in: 86399, scope: 'read,write', token_type: 'Bearer' };

/** The browser coming back. */
function callback(port: number, query: string): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}/oauth/linear/callback?${query}`, res => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject);
  });
}

function listening(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1');
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
  });
}

async function begin(opts: { tokenUrl: string; port: number; timeoutMs?: number }) {
  let opened = '';
  const started = startLinearSignIn({ clientId: CLIENT_ID, port: opts.port, tokenUrl: opts.tokenUrl, openUrl: url => { opened = url; }, timeoutMs: opts.timeoutMs ?? 5000 });
  for (let i = 0; i < 50 && !opened; i++) await new Promise(r => setTimeout(r, 10));
  return { started, url: new URL(opened) };
}

describe('the sign-in', () => {
  it('1, 2, 5 and 6. loopback only, S256, the code exchanged with the verifier and no secret, then closed', async () => {
    const token = await tokenEndpoint(() => ({ status: 200, json: TOKENS }));
    const port = await freePort();
    const { started, url } = await begin({ tokenUrl: token.url, port });
    expect(url.origin + url.pathname).toBe('https://linear.app/oauth/authorize');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe(`http://127.0.0.1:${port}/oauth/linear/callback`);
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
    const state = url.searchParams.get('state')!;
    expect(state.length).toBeGreaterThanOrEqual(22);
    // 1: nothing on the machine's other addresses; the loopback is what listens.
    expect(started.listeningOn()).toBe('127.0.0.1');
    expect(await callback(port, `code=abc&state=${state}`)).toBe(200);
    const tokens: LinearTokens = await started.done;
    expect(tokens.accessToken).toBe('lin_oauth_ACCESS');
    expect(tokens.refreshToken).toBe('lin_REFRESH_1');
    const sent = token.seen[0].body;
    expect(sent.get('client_secret')).toBeNull();
    expect(sent.get('grant_type')).toBe('authorization_code');
    expect(sent.get('code')).toBe('abc');
    expect(sent.get('redirect_uri')).toBe(`http://127.0.0.1:${port}/oauth/linear/callback`);
    // 2: the verifier went in the exchange, never in the URL, and it is the challenge's.
    const verifier = sent.get('code_verifier')!;
    expect(url.toString()).not.toContain(verifier);
    expect(crypto.createHash('sha256').update(verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    expect(await listening(port)).toBe(false);
  });

  it('3 and 4. a wrong state is refused, exchanges nothing, and the sign-in goes on', async () => {
    const token = await tokenEndpoint(() => ({ status: 200, json: TOKENS }));
    const port = await freePort();
    const { started, url } = await begin({ tokenUrl: token.url, port });
    expect(await callback(port, 'code=stolen&state=not-the-state')).toBe(400);
    expect(await callback(port, 'code=stolen')).toBe(400);
    expect(token.seen).toHaveLength(0);
    expect(await listening(port)).toBe(true);
    await callback(port, `code=good&state=${url.searchParams.get('state')}`);
    await started.done;
    expect(token.seen.map(s => s.body.get('code'))).toEqual(['good']);
  });

  it('5 and 7. Linear\'s refusal ends the sign-in in words, and closes', async () => {
    const token = await tokenEndpoint(() => ({ status: 200, json: TOKENS }));
    const port = await freePort();
    const { started, url } = await begin({ tokenUrl: token.url, port });
    await callback(port, `error=access_denied&state=${url.searchParams.get('state')}`);
    await expect(started.done).rejects.toThrow(/refused|denied/i);
    expect(await listening(port)).toBe(false);
  });

  it('7. a token endpoint that refuses the code is said, and closes', async () => {
    const token = await tokenEndpoint(() => ({ status: 400, json: { error: 'invalid_client', error_description: 'client secret required' } }));
    const port = await freePort();
    const { started, url } = await begin({ tokenUrl: token.url, port });
    await callback(port, `code=abc&state=${url.searchParams.get('state')}`);
    await expect(started.done).rejects.toThrow(/invalid_client.*client secret required/);
    expect(await listening(port)).toBe(false);
  });

  it('5. the time limit ends it, and closes', async () => {
    const token = await tokenEndpoint(() => ({ status: 200, json: TOKENS }));
    const port = await freePort();
    const { started } = await begin({ tokenUrl: token.url, port, timeoutMs: 150 });
    await expect(started.done).rejects.toThrow(/time/i);
    expect(await listening(port)).toBe(false);
  });

  it('8. a second sign-in while one is open is refused', async () => {
    const token = await tokenEndpoint(() => ({ status: 200, json: TOKENS }));
    const port = await freePort();
    const first = await begin({ tokenUrl: token.url, port });
    const second = startLinearSignIn({ clientId: CLIENT_ID, port, tokenUrl: token.url, openUrl: () => undefined, timeoutMs: 1000 });
    await expect(second.done).rejects.toThrow(/already/i);
    await callback(port, `code=abc&state=${first.url.searchParams.get('state')}`);
    await first.started.done;
  });

  it('10. a port held by another program is said', async () => {
    const token = await tokenEndpoint(() => ({ status: 200, json: TOKENS }));
    const holder = net.createServer();
    await new Promise<void>(r => holder.listen(0, '127.0.0.1', () => r()));
    const port = (holder.address() as net.AddressInfo).port;
    const s = startLinearSignIn({ clientId: CLIENT_ID, port, tokenUrl: token.url, openUrl: () => undefined, timeoutMs: 1000 });
    await expect(s.done).rejects.toThrow(new RegExp(`${port}`));
    holder.close();
  });
});

describe('9. the refresh', () => {
  it('keeps the rotated refresh token, with no secret', async () => {
    const token = await tokenEndpoint(() => ({ status: 200, json: { ...TOKENS, access_token: 'lin_oauth_ACCESS_2', refresh_token: 'lin_REFRESH_2' } }));
    const t = await refreshLinearToken({ clientId: CLIENT_ID, tokenUrl: token.url, refreshToken: 'lin_REFRESH_1' });
    expect([t.accessToken, t.refreshToken]).toEqual(['lin_oauth_ACCESS_2', 'lin_REFRESH_2']);
    const sent = token.seen[0].body;
    expect([sent.get('grant_type'), sent.get('refresh_token'), sent.get('client_secret')]).toEqual(['refresh_token', 'lin_REFRESH_1', null]);
  });

  it('says a refused refresh', async () => {
    const token = await tokenEndpoint(() => ({ status: 400, json: { error: 'invalid_grant' } }));
    await expect(refreshLinearToken({ clientId: CLIENT_ID, tokenUrl: token.url, refreshToken: 'old' })).rejects.toThrow(/invalid_grant/);
  });
});
