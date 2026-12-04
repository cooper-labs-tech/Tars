import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import * as http from 'node:http';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { linearConnection, LINEAR_CLIENT_ID, type LinearTokenStore } from '../../../../electron/services/kanban/linear-connection';
import { linearChannels } from '../../../../electron/handlers/kanban-handlers';
import { sealedStore, e2eSealBackend, type SealBackend } from '../../../../electron/services/sealed-store';
import type { LinearTokens } from '../../../../electron/services/kanban/linear-auth';

/**
 * Linear connected to Tars (step 2 of the kanbans, part 2's first piece): Tars's own Linear app (its client id, public,
 * no secret), the window's Connect through the PKCE sign-in (linear-auth.ts), the tokens sealed (sealed-store.ts) and
 * refreshed before they end. Linear's endpoints are stand-ins; a request to the callback plays the browser.
 *
 * How it fails, written before the code:
 *  1. The sign-in does not use Tars's app: the authorize URL, the code exchange and the refresh carry another client id,
 *     or any of them a client secret.
 *  2. Connect opens the browser while the store cannot seal: the owner signs in and the tokens are lost. It must refuse
 *     before the browser opens, saying why.
 *  3. A token reaches the window: an answer of any Linear channel carries the access or the refresh token.
 *  4. The window steers the sign-in: a client id, an authorize URL, a token URL or a port sent with a channel is used.
 *  5. The tokens are kept in clear, or not kept: after a connect the file is not sealed, holds a token in clear, or the
 *     status does not say connected.
 *  6. An access token that ends within 5 minutes is handed out as it is, and Linear refuses it on use.
 *  7. The rotated refresh token is not written before the new access token is handed out: a crash then leaves only a
 *     spent refresh token, and the connection is lost.
 *  8. Two callers refresh at once with the same refresh token: Linear rotates it, refuses the second, and the
 *     connection is lost. One refresh must be shared.
 *  9. A refresh Linear refuses for good (invalid_grant) leaves the dead tokens and the status says connected; or a
 *     refresh that fails for a passing reason (Linear not answering, a 5xx) throws the tokens away.
 * 10. A sealed file that cannot be opened (edited, another account) reads as not connected, silently, or is used.
 * 11. Disconnect leaves the tokens on disk.
 * 12. A connect that fails (refused in Linear, out of time, cancelled) removes or changes the connection there was.
 * And from the Audit's gate of #761, each reproduced on its bench:
 * 13. A refresh outlives the connection it started under: a Disconnect while it runs is undone when it writes the new
 *     pair back (and hands out a token), and an old grant's invalid_grant removes the tokens a new Connect just kept.
 * 14. A second Connect while one is open (a double click) loses the first sign-in's handle: Cancel and Disconnect no
 *     longer reach it, and it can still end connected.
 * 15. The same answer brought back twice (the tab reloaded) spends the code twice: Linear refuses the second, and the
 *     Connect fails though the first exchange succeeded.
 * 16. A browser that does not open (no handler for https) is an unhandled rejection in the main process, and the
 *     sign-in waits its whole 5 minutes with nothing on screen.
 */

const ACCESS = 'lin_oauth_ACCESS_1';
const REFRESH = 'lin_REFRESH_1';
const TOKENS = { access_token: ACCESS, refresh_token: REFRESH, expires_in: 86399, scope: 'read,write', token_type: 'Bearer' };
const NOW = 1_800_000_000_000;

let servers: http.Server[] = [];
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linear-connection-')); });
afterEach(async () => {
  await Promise.all(servers.map(s => new Promise(r => { s.closeAllConnections?.(); s.close(() => r(null)); })));
  servers = [];
  fs.rmSync(dir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  return new Promise(resolve => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
  });
}

/** A stand-in of Linear's token endpoint. `answer` decides its reply; every body it got is kept. */
type Answer = { status: number; json: unknown };
async function tokenEndpoint(answer: (body: URLSearchParams) => Answer | Promise<Answer>): Promise<{ url: string; seen: URLSearchParams[] }> {
  const seen: URLSearchParams[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => raw += c);
    req.on('end', () => {
      const body = new URLSearchParams(raw);
      seen.push(body);
      void Promise.resolve(answer(body)).then(a => res.writeHead(a.status, { 'content-type': 'application/json' }).end(JSON.stringify(a.json)));
    });
  });
  servers.push(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/oauth/token`, seen };
}

/** The browser coming back to the URL the sign-in opened, with `query` in place of Linear's answer. */
function comeBack(opened: string, query: (state: string) => string): Promise<number> {
  const u = new URL(opened);
  const redirect = new URL(u.searchParams.get('redirect_uri')!);
  return new Promise((resolve, reject) => {
    http.get(`${redirect.origin}${redirect.pathname}?${query(u.searchParams.get('state')!)}`, res => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject);
  });
}

/** Waits until the sign-in has opened its URL. */
async function opened(urls: string[]): Promise<string> {
  for (let i = 0; i < 200 && !urls.length; i++) await new Promise(r => setTimeout(r, 10));
  if (!urls.length) throw new Error('the sign-in never opened the browser');
  return urls[0];
}

/** A store sealed as Tars seals, under the E2E suite's test key, in a temp folder. */
function store(backend: SealBackend = e2eSealBackend(path.join(dir, 'key'))): LinearTokenStore & { file: string } {
  const file = path.join(dir, 'linear-tokens.sealed');
  return { file, available: () => backend.available(), ...sealedStore(file, backend) };
}

function seal(s: LinearTokenStore, t: LinearTokens): void {
  const w = s.write(JSON.stringify(t));
  if (!w.ok) throw new Error(w.why);
}

function kept(s: LinearTokenStore): LinearTokens {
  const r = s.read();
  if (!r.ok || r.value === null) throw new Error(`nothing kept: ${JSON.stringify(r)}`);
  return JSON.parse(r.value) as LinearTokens;
}

/** A gate the stand-in endpoint waits on: `reached` once a request is held, `release` lets it answer. */
function gate() {
  let release!: () => void;
  let reach!: () => void;
  const held = new Promise<void>(r => { release = r; });
  const reached = new Promise<void>(r => { reach = r; });
  return { held, reached, release, reach };
}

/** Waits until `done()` holds, or 2 s. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise(r => setTimeout(r, 10));
}

async function setup(opts: { answer?: (body: URLSearchParams) => Answer | Promise<Answer>; s?: LinearTokenStore; now?: () => number; timeoutMs?: number; openUrl?: (url: string) => void | Promise<unknown> } = {}) {
  const token = await tokenEndpoint(opts.answer ?? (() => ({ status: 200, json: TOKENS })));
  const urls: string[] = [];
  const s = opts.s ?? store();
  const conn = linearConnection({
    store: s,
    openUrl: opts.openUrl ?? (u => { urls.push(u); }),
    now: opts.now ?? (() => NOW),
    signIn: { port: await freePort(), tokenUrl: token.url, authorizeUrl: 'http://127.0.0.1:9/authorize', timeoutMs: opts.timeoutMs ?? 5_000 },
  });
  return { conn, s, urls, token };
}

/** A whole connect: the browser opened, Linear's answer brought back, the result. */
async function connect(x: Awaited<ReturnType<typeof setup>>) {
  const result = x.conn.connect();
  await comeBack(await opened(x.urls), state => `code=CODE&state=${state}`);
  return result;
}

describe('1. the sign-in uses Tars\'s Linear app, with no secret', () => {
  it('sends Tars\'s client id to authorize, exchange and refresh, and a client secret to none', async () => {
    expect(LINEAR_CLIENT_ID).toMatch(/^[0-9a-f]{32}$/);
    const x = await setup();
    expect(await connect(x)).toEqual({ ok: true });
    expect(new URL(x.urls[0]).searchParams.get('client_id')).toBe(LINEAR_CLIENT_ID);
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW + 60_000, scope: 'read,write' });
    expect((await x.conn.accessToken()).ok).toBe(true);
    expect(x.token.seen.map(b => b.get('grant_type'))).toEqual(['authorization_code', 'refresh_token']);
    for (const b of x.token.seen) expect([b.get('client_id'), b.has('client_secret')]).toEqual([LINEAR_CLIENT_ID, false]);
    expect(x.urls[0]).not.toMatch(/secret/i);
  });
});

describe('2. no browser while the store cannot seal', () => {
  it('refuses first, says why, and opens nothing', async () => {
    const cannot: SealBackend = { available: () => ({ ok: false, why: 'no secret service here' }), encrypt: () => { throw new Error('x'); }, decrypt: () => { throw new Error('x'); } };
    const x = await setup({ s: store(cannot) });
    expect(await x.conn.connect()).toEqual({ ok: false, why: expect.stringContaining('no secret service here') });
    expect(x.urls).toEqual([]);
  });
});

describe('3 and 4. the window\'s channels', () => {
  it('never answer with a token', async () => {
    const x = await setup();
    const ch = linearChannels(x.conn);
    const connecting = ch['kanban:linearConnect']({});
    await comeBack(await opened(x.urls), state => `code=CODE&state=${state}`);
    const answers = [await connecting, await ch['kanban:linearStatus']({}), await ch['kanban:linearDisconnect']({}), await ch['kanban:linearStatus']({})];
    expect(answers[0]).toEqual({ ok: true, value: { state: 'connected', scope: 'read,write' } });
    expect(answers[3]).toEqual({ ok: true, value: { state: 'not-configured' } });
    expect(JSON.stringify(answers)).not.toMatch(/lin_oauth|lin_REFRESH/);
  });

  it('take nothing from the window: no client id, URL or port it sends is used', async () => {
    const x = await setup();
    const ch = linearChannels(x.conn);
    const connecting = ch['kanban:linearConnect']({ clientId: 'evil', authorizeUrl: 'https://evil.example/authorize', tokenUrl: 'https://evil.example/token', port: 1 });
    const url = new URL(await opened(x.urls));
    expect([url.origin, url.searchParams.get('client_id')]).toEqual(['http://127.0.0.1:9', LINEAR_CLIENT_ID]);
    await comeBack(url.toString(), state => `code=CODE&state=${state}`);
    expect((await connecting).ok).toBe(true);
    expect(x.token.seen).toHaveLength(1);
  });

  it('are the four the window needs', () => {
    expect(Object.keys(linearChannels({} as never)).sort()).toEqual(['kanban:linearCancel', 'kanban:linearConnect', 'kanban:linearDisconnect', 'kanban:linearStatus']);
  });
});

describe('5. the tokens are kept sealed', () => {
  it('writes a sealed file with no token in clear, and says connected', async () => {
    const x = await setup();
    expect(await connect(x)).toEqual({ ok: true });
    const raw = fs.readFileSync((x.s as ReturnType<typeof store>).file, 'utf8');
    expect(raw.startsWith('TARS-SEALED-STORE-')).toBe(true);
    expect(raw).not.toContain(ACCESS);
    expect(raw).not.toContain(REFRESH);
    expect(kept(x.s)).toMatchObject({ accessToken: ACCESS, refreshToken: REFRESH, scope: 'read,write' });
    expect(x.conn.status()).toEqual({ state: 'connected', scope: 'read,write' });
  });
});

describe('6 and 7. a token near its end is refreshed, and the new refresh token kept first', () => {
  it('hands out a token with more than 5 minutes left as it is, with no refresh', async () => {
    const x = await setup();
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW + 6 * 60_000, scope: 'read,write' });
    expect(await x.conn.accessToken()).toEqual({ ok: true, token: ACCESS });
    expect(x.token.seen).toHaveLength(0);
  });

  it('refreshes one with less, and has written the rotated refresh token by the time it hands the new one out', async () => {
    const x = await setup({ answer: () => ({ status: 200, json: { ...TOKENS, access_token: 'lin_oauth_ACCESS_2', refresh_token: 'lin_REFRESH_2' } }) });
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW + 4 * 60_000, scope: 'read,write' });
    const got = await x.conn.accessToken();
    expect(got).toEqual({ ok: true, token: 'lin_oauth_ACCESS_2' });
    expect(x.token.seen[0].get('refresh_token')).toBe(REFRESH);
    expect(kept(x.s)).toMatchObject({ accessToken: 'lin_oauth_ACCESS_2', refreshToken: 'lin_REFRESH_2' });
  });

  it('does not hand out the new token when it could not keep the rotated one', async () => {
    let sealing = true;
    const key = e2eSealBackend(path.join(dir, 'key'));
    // Opens what it sealed, then can no longer seal: the refresh is made, and its tokens cannot be kept.
    const flaky: SealBackend = { ...key, encrypt: plain => { if (!sealing) throw new Error('the keychain went away'); return key.encrypt(plain); } };
    const x = await setup({ s: store(flaky), answer: () => ({ status: 200, json: { ...TOKENS, access_token: 'lin_oauth_ACCESS_2', refresh_token: 'lin_REFRESH_2' } }) });
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW, scope: 'read,write' });
    sealing = false;
    const got = await x.conn.accessToken();
    expect(got).toEqual({ ok: false, needsSignIn: true, why: expect.stringContaining('the keychain went away') });
    expect(JSON.stringify(got)).not.toContain('lin_oauth_ACCESS_2');
  });
});

describe('8. one refresh at a time', () => {
  it('shares one refresh between callers that ask together', async () => {
    let n = 0;
    const x = await setup({
      answer: b => (b.get('refresh_token') === REFRESH && n++ === 0
        ? { status: 200, json: { ...TOKENS, access_token: 'lin_oauth_ACCESS_2', refresh_token: 'lin_REFRESH_2' } }
        : { status: 400, json: { error: 'invalid_grant' } }),
    });
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW, scope: 'read,write' });
    const all = await Promise.all([x.conn.accessToken(), x.conn.accessToken(), x.conn.accessToken()]);
    expect(all).toEqual([0, 1, 2].map(() => ({ ok: true, token: 'lin_oauth_ACCESS_2' })));
    expect(x.token.seen).toHaveLength(1);
  });
});

describe('9. a refused refresh and a failed one', () => {
  it('forgets tokens Linear refuses for good, and asks for a sign-in', async () => {
    const x = await setup({ answer: () => ({ status: 400, json: { error: 'invalid_grant', error_description: 'refresh token revoked' } }) });
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW, scope: 'read,write' });
    expect(await x.conn.accessToken()).toEqual({ ok: false, needsSignIn: true, why: expect.stringContaining('invalid_grant') });
    expect(x.s.read()).toEqual({ ok: true, value: null });
    expect(x.conn.status()).toEqual({ state: 'not-configured' });
  });

  it('keeps them when Linear only failed this time (a 503), and says to try again', async () => {
    const x = await setup({ answer: () => ({ status: 503, json: { error: 'temporarily_unavailable' } }) });
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW, scope: 'read,write' });
    const got = await x.conn.accessToken();
    expect(got).toMatchObject({ ok: false, why: expect.stringContaining('temporarily_unavailable') });
    expect((got as { needsSignIn?: boolean }).needsSignIn).toBeUndefined();
    expect(kept(x.s).refreshToken).toBe(REFRESH);
  });

  it('keeps them when Linear does not answer', async () => {
    const x = await setup();
    const port = await freePort();
    const conn = linearConnection({ store: x.s, openUrl: () => undefined, now: () => NOW, signIn: { tokenUrl: `http://127.0.0.1:${port}/oauth/token` } });
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW, scope: 'read,write' });
    expect(await conn.accessToken()).toMatchObject({ ok: false, why: expect.stringContaining('did not answer') });
    expect(kept(x.s).refreshToken).toBe(REFRESH);
  });
});

describe('10. a sealed file that cannot be opened', () => {
  it('reads as unusable, with why, and is not used', async () => {
    const x = await setup();
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW + 3_600_000, scope: 'read,write' });
    const file = (x.s as ReturnType<typeof store>).file;
    const raw = fs.readFileSync(file, 'utf8');
    const at = raw.indexOf(':') + 24;
    fs.writeFileSync(file, raw.slice(0, at) + (raw[at] === 'A' ? 'B' : 'A') + raw.slice(at + 1));
    expect(x.conn.status()).toEqual({ state: 'unusable', why: expect.stringMatching(/Connect again/) });
    expect(await x.conn.accessToken()).toEqual({ ok: false, needsSignIn: true, why: expect.stringMatching(/Connect again/) });
  });
});

describe('11. disconnect', () => {
  it('removes the sealed tokens', async () => {
    const x = await setup();
    expect(await connect(x)).toEqual({ ok: true });
    x.conn.disconnect();
    expect(fs.existsSync((x.s as ReturnType<typeof store>).file)).toBe(false);
    expect(x.conn.status()).toEqual({ state: 'not-configured' });
  });
});

describe('12. a connect that fails keeps the connection there was', () => {
  const before: LinearTokens = { accessToken: 'lin_oauth_OLD', refreshToken: 'lin_REFRESH_OLD', expiresAt: NOW + 3_600_000, scope: 'read' };

  it('refused in Linear', async () => {
    const x = await setup();
    seal(x.s, before);
    const result = x.conn.connect();
    await comeBack(await opened(x.urls), state => `error=access_denied&state=${state}`);
    expect(await result).toEqual({ ok: false, why: expect.stringContaining('refused') });
    expect(kept(x.s)).toEqual(before);
  });

  it('out of time, and cancelled', async () => {
    const x = await setup({ timeoutMs: 50 });
    seal(x.s, before);
    expect(await x.conn.connect()).toEqual({ ok: false, why: expect.stringContaining('out of time') });
    const y = await setup({ s: x.s });
    const result = y.conn.connect();
    await opened(y.urls);
    y.conn.cancel();
    expect(await result).toEqual({ ok: false, why: expect.stringContaining('cancelled') });
    expect(kept(x.s)).toEqual(before);
  });
});

describe('13. a refresh does not outlive the connection it started under', () => {
  const NEXT = { ...TOKENS, access_token: 'lin_oauth_ACCESS_2', refresh_token: 'lin_REFRESH_2' };

  it('a Disconnect while the refresh runs stays a disconnect, and the refreshed token is not handed out', async () => {
    const g = gate();
    const x = await setup({ answer: async () => { g.reach(); await g.held; return { status: 200, json: NEXT }; } });
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: NOW, scope: 'read,write' });
    const got = x.conn.accessToken();
    await g.reached;
    x.conn.disconnect();
    g.release();
    const r = await got;
    expect(r).toMatchObject({ ok: false, needsSignIn: true });
    expect(JSON.stringify(r)).not.toContain('lin_oauth_ACCESS_2');
    expect(x.s.read()).toEqual({ ok: true, value: null });
    expect(x.conn.status()).toEqual({ state: 'not-configured' });
  });

  it('an old grant refused during a new Connect does not remove the tokens that Connect kept', async () => {
    const g = gate();
    const x = await setup({
      answer: async b => {
        if (b.get('grant_type') === 'authorization_code') return { status: 200, json: { ...TOKENS, access_token: 'lin_oauth_NEW', refresh_token: 'lin_REFRESH_NEW' } };
        g.reach();
        await g.held;
        return { status: 400, json: { error: 'invalid_grant' } };
      },
      // The real clock: the new tokens' end is set on it (linear-auth.ts), and they must not need a refresh here.
      now: () => Date.now(),
    });
    seal(x.s, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: Date.now(), scope: 'read,write' });
    const got = x.conn.accessToken();
    await g.reached;
    expect(await connect(x)).toEqual({ ok: true });
    // The new connection's token, while the old refresh is still held: not the old refresh's answer.
    const stillHeld = new Promise(r => setTimeout(() => r('handed the old refresh, still held'), 1_000));
    expect(await Promise.race([x.conn.accessToken(), stillHeld])).toEqual({ ok: true, token: 'lin_oauth_NEW' });
    g.release();
    expect((await got).ok).toBe(false);
    expect(kept(x.s)).toMatchObject({ accessToken: 'lin_oauth_NEW', refreshToken: 'lin_REFRESH_NEW' });
    expect(x.conn.status()).toEqual({ state: 'connected', scope: 'read,write' });
  });
});

describe('14. one Connect at a time, and Cancel reaches it', () => {
  it('refuses a second Connect while one is open, and Cancel still ends the first', async () => {
    const x = await setup({ timeoutMs: 1_500 });
    const first = x.conn.connect();
    const url = await opened(x.urls);
    expect(await x.conn.connect()).toEqual({ ok: false, why: expect.stringContaining('already open') });
    expect(x.urls).toHaveLength(1);
    x.conn.cancel();
    expect(await first).toEqual({ ok: false, why: expect.stringContaining('cancelled') });
    await expect(comeBack(url, state => `code=CODE&state=${state}`)).rejects.toThrow();
    expect(x.token.seen).toHaveLength(0);
    expect(x.conn.status()).toEqual({ state: 'not-configured' });
  });
});

describe('15. the same answer brought back twice', () => {
  it('spends the code once: the second is told it was received, and the Connect succeeds', async () => {
    const g = gate();
    const x = await setup({ answer: async () => { g.reach(); await g.held; return { status: 200, json: TOKENS }; } });
    const result = x.conn.connect();
    const url = await opened(x.urls);
    const firstTab = comeBack(url, state => `code=CODE&state=${state}`);
    await g.reached;
    let secondDone = false;
    const secondTab = comeBack(url, state => `code=CODE&state=${state}`).then(s => { secondDone = true; return s; }, () => { secondDone = true; return 0; });
    await until(() => secondDone || x.token.seen.length > 1);
    g.release();
    expect([await firstTab, await secondTab]).toEqual([200, 200]);
    expect(await result).toEqual({ ok: true });
    expect(x.token.seen).toHaveLength(1);
  });
});

describe('16. a browser that does not open', () => {
  it.for([
    ['rejects', () => Promise.reject(new Error('no application to open https'))],
    ['throws', () => { throw new Error('no application to open https'); }],
  ] as const)('ends the sign-in at once when opening it %s, saying so, and frees the listener', async ([, openUrl]) => {
    const x = await setup({ openUrl, timeoutMs: 1_500 });
    expect(await x.conn.connect()).toEqual({ ok: false, why: expect.stringMatching(/browser did not open.*no application to open https/) });
    // The sign-in is over: another can start.
    const y = await setup({ s: x.s });
    const again = y.conn.connect();
    await opened(y.urls);
    y.conn.cancel();
    expect(await again).toEqual({ ok: false, why: expect.stringContaining('cancelled') });
  });
});
