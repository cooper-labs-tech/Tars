import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { FakePhone, PAIR_ALPHABET, pointOf, b64u } from './fake-phone.mjs';
import sharp from 'sharp';
import jsQR from 'jsqr';

/**
 * A phone pairs with Tars by a one-time code, and only with the owner's approval (reports/mobile/PLAN.md § 2.2, PR 1;
 * the Audit's M2, M6, M7, M8 and S6).
 *
 * The real app on a sandbox HOME; the window's side through its IPC (`window.electronAPI.mobile`, the Remote access
 * page comes with PR 2); the phone's side through `e2e/fake-phone.mjs`, an implementation of the app's protocol written
 * apart from Tars's, over HTTP to the sandbox's API port. Pairing windows last 8 s here (DOROTHY_PAIR_WINDOW_MS).
 *
 * Asserted:
 * 1. with no pairing window, the pair route says 404 and nothing else; a body past its cap is 413; the shared token
 *    opens no mobile route, and a device's headers open no other route;
 * 2. a phone paired with write and answer: its commitment, its reveal, the same comparison code on both sides, the
 *    owner's approval, its device id; it is refused /state (no read right) with a signed 403;
 * 3. a phone paired with read reads /state, signed; the same proof again is a replay, refused and unsigned;
 * 4. the spent code says 404; five wrong codes end a window and the right one then says 404, the window saying why;
 * 5. a second commitment of the same code refuses both and ends the window;
 * 6. a stand-in in the middle with keys of its own: the owner's phone and the window show different codes; refused;
 * 7. a revoked phone is told so (410, `revoked`), signed over its own request (the Audit's S6); a proof that does not
 *    hold gets 401 and nothing signed;
 * 8. a registry file written by hand is refused with why, and so is every phone, until "forget all phones";
 * 9. a window left alone ends at its time.
 * From the Audit's gate of #747: an approval given with another code than the one the window shows pairs nothing
 * (N11); phone B's name, sent with characters that do not show, reads back without them (N12); a proof dated in Tars's
 * first minute is refused, unsigned, and the same phone is answered once the minute is over (L2).
 * Every answer of the pair route a phone took was signed by the key it pinned.
 * With the QR drawn by the main process (03/12): each pairing's image, shown in an `<img>` in the window over its own
 * dark background, photographed and decoded (jsQR), reads as the QR's text, and the phone pairs with the Mac key's
 * fingerprint it read there.
 * The artefact: values.json (every status, code and answer asserted), the app's trace with E2E_TRACE=on.
 * Red before the code: no `electronAPI.mobile`, and the route is 401 to everyone. Before the QR image: `qrImage` is
 * missing, and the window's `<img>` never loads.
 */

type Started = { ok: true; code: string; display: string; qr: string; qrImage: string; expiresAt: number; limit: string | null } | { ok: false; why: string };

/**
 * What a camera reads off the window: the QR's image in an `<img>`, as the Remote access page shows it, over the
 * window's dark background, photographed and decoded without trying the inverted colours. `img.decode()` rejects
 * when the window does not load the image.
 */
async function scanWindowQr(page: Page, src: string): Promise<string | null> {
  await page.evaluate((url) => {
    const box = document.createElement('div');
    box.id = 'e2e-pair-qr';
    box.style.cssText = 'position:fixed;left:0;top:0;padding:24px;background:#121212;z-index:2147483647';
    const img = document.createElement('img');
    img.src = url;
    img.width = 280;
    img.height = 280;
    img.alt = '';
    box.appendChild(img);
    document.body.appendChild(box);
    return img.decode();
  }, src);
  const shot = await page.locator('#e2e-pair-qr').screenshot();
  await page.evaluate(() => document.getElementById('e2e-pair-qr')?.remove());
  const { data, info } = await sharp(shot).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}
type Status = { open: boolean; phase?: string; wrongCodes?: number; ended?: string; pending?: { name: string; platform: string; comparison: string } };
type Mobile = {
  pairStart: (rights: string[]) => Promise<Started>;
  pairStatus: () => Promise<Status>;
  pairApprove: (comparison: string) => Promise<{ ok: boolean; deviceId?: string; why?: string }>;
  pairRefuse: () => Promise<unknown>;
  devices: () => Promise<{ ok: true; devices: Array<{ id: string; name: string; rights: string[] }> } | { ok: false; why: string }>;
  revoke: (id: string) => Promise<{ ok: boolean }>;
  forgetAll: () => Promise<{ ok: boolean }>;
};
/** One call of the window's `electronAPI.mobile`, run in the page. */
const mobile = <K extends keyof Mobile>(page: Page, name: K, ...args: Parameters<Mobile[K]>) =>
  page.evaluate(([n, a]) => {
    const api = (window as unknown as { electronAPI: { mobile: Record<string, (...x: unknown[]) => Promise<unknown>> } }).electronAPI.mobile;
    return api[n as string](...(a as unknown[]));
  }, [name, args] as const) as ReturnType<Mobile[K]>;

const randomCode = () => Array.from(crypto.randomBytes(12), (b) => PAIR_ALPHABET[b % 32]).join('');

test('a phone pairs by a one-time code, with the owner\'s approval, and signs every request', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-mobile-pairing-'));
  fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false }));
  const port = apiPort(31540);
  const base = `http://127.0.0.1:${port}`;
  const values: Record<string, unknown> = { home, port };
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };

  // Before the launch: Tars's start, from which its first minute counts, is later than this.
  const launchedAt = Date.now();
  const app: ElectronApplication = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_PAIR_WINDOW_MS: '8000' },
  });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/settings`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => fetch(`${base}/api/health`).then((r) => r.status).catch(() => 0), { timeout: 60_000 }).toBe(200);
    const phones: FakePhone[] = [];
    const phoneOf = (name: string) => { const p = new FakePhone({ base, name }); phones.push(p); return p; };
    const start = async (rights: string[]) => {
      const s = await mobile(page, 'pairStart', rights);
      if (!s.ok) throw new Error(`pairing did not start: ${s.why}`);
      return s;
    };
    const pair = async (p: FakePhone, rights: string[]) => {
      const s = await start(rights);
      const scanned = await scanWindowQr(page, s.qrImage);
      expect(scanned).toBe(s.qr);
      const k = new URL((scanned ?? '').replace('tars://', 'https://')).searchParams.get('k') ?? undefined;
      const committed = await p.commit(s.display, { k });
      const revealed = await p.reveal();
      const status = await mobile(page, 'pairStatus');
      const shown = status.pending?.comparison ?? '';
      const other = `${shown.startsWith('2') ? '3' : '2'}${shown.slice(1)}`;
      const otherCode = await mobile(page, 'pairApprove', other);
      const approved = await mobile(page, 'pairApprove', shown);
      const decision = await p.waitForDecision();
      return { s, scanned, committed, revealed, status, otherCode, approved, decision };
    };

    // 1. No window: 404 and nothing more; a body past the cap; the shared token and a device's headers elsewhere.
    const lone = phoneOf('Lone');
    const noWindow = await lone.commit(randomCode());
    const big = await fetch(`${base}/api/mobile/v1/pair`, { method: 'POST', body: JSON.stringify({ step: 'commit', pad: 'x'.repeat(20_000) }) });
    const sharedToken = fs.readFileSync(path.join(home, '.tars-private', 'api-token'), 'utf8').trim();
    const withToken = await fetch(`${base}/api/mobile/v1/state`, { headers: { Authorization: `Bearer ${sharedToken}` } });
    keep({ noWindow: { status: noWindow.status, body: noWindow.body }, bigBody: big.status, sharedTokenOnMobile: withToken.status });
    expect(noWindow.status).toBe(404);
    expect(Object.keys(noWindow.body ?? {})).toEqual(['error']);
    expect(big.status).toBe(413);
    expect(withToken.status).toBe(401);

    // 2. Paired with write and answer: no read.
    const a = phoneOf('Phone A');
    const pa = await pair(a, ['write', 'answer']);
    // Tars's first minute (L2): a proof dated in it is refused, unsigned; the same phone is answered once it is over.
    const firstProof = a.proof('GET', '/api/mobile/v1/state');
    const inFirstMinute = firstProof.fields.t < Math.floor(launchedAt / 1000) + 60;
    const early = await a.request('GET', '/api/mobile/v1/state', { proof: firstProof });
    await expect.poll(async () => (await a.request('GET', '/api/mobile/v1/state')).status, { timeout: 90_000, intervals: [2_000] }).not.toBe(401);
    const aState = await a.request('GET', '/api/mobile/v1/state');
    keep({ firstMinute: { inFirstMinute, proofT: firstProof.fields.t, launchedAt, status: early.status, signed: early.hasSignature } });
    if (inFirstMinute) {
      expect(early.status).toBe(401);
      expect(early.hasSignature).toBe(false);
    }
    const elsewhere = await fetch(`${base}/api/agents`, { headers: { 'Tars-Device': a.deviceId ?? '', 'Tars-Proof': a.proof('GET', '/api/agents').header } });
    keep({ qrScanned: { text: pa.s.qr, readOffTheWindow: pa.scanned, image: pa.s.qrImage.slice(0, 40) } });
    keep({ a: { commit: pa.committed.status, refusedKey: pa.committed.refusedKey === true, reveal: pa.revealed.status, onWindow: pa.status.pending?.comparison, onPhone: a.comparison(), otherCode: pa.otherCode, approved: pa.approved, decision: pa.decision.body, state: aState }, deviceOnOtherRoute: elsewhere.status, limit: pa.s.limit });
    expect(pa.otherCode.ok).toBe(false);
    expect(pa.committed.status).toBe(200);
    expect(pa.committed.refusedKey).not.toBe(true);
    expect(pa.revealed.status).toBe(200);
    expect(pa.status.pending?.comparison).toBe(a.comparison());
    expect(pa.approved.ok).toBe(true);
    expect(pa.decision.body).toMatchObject({ state: 'approved', deviceId: pa.approved.deviceId });
    expect(aState.status).toBe(403);
    expect(aState.signed).toBe(true);
    expect(elsewhere.status).toBe(401);
    expect(pa.s.limit).toMatch(/approve other agents' permission requests/);

    // 3. Paired with read: /state, signed; a replay. Its name sent with a zero-width space and a right-to-left override.
    const b = phoneOf(`Phone${String.fromCodePoint(0x200b)} B${String.fromCodePoint(0x202e)}`);
    const pb = await pair(b, ['read']);
    const bState = await b.request('GET', '/api/mobile/v1/state');
    const replay = await b.request('GET', '/api/mobile/v1/state', { proof: bState.proof });
    keep({ b: { decision: pb.decision.body, state: bState, replay: { status: replay.status, signed: replay.hasSignature } } });
    expect(bState.status).toBe(200);
    expect(bState.signed).toBe(true);
    expect(bState.body).toMatchObject({ device: { id: b.deviceId, name: 'Phone B', rights: ['read'] } });
    expect(replay.status).toBe(401);
    expect(replay.hasSignature).toBe(false);

    // 4. The spent code; five wrong codes.
    const spent = await phoneOf('Spent').commit(pb.s.display);
    const w = await start(['read']);
    const guesser = phoneOf('Guesser');
    const wrong: number[] = [];
    for (let i = 0; i < 5; i++) wrong.push((await guesser.commit(randomCode())).status);
    const rightAfter = await guesser.commit(w.code);
    const afterWrong = await mobile(page, 'pairStatus');
    keep({ spent: spent.status, wrong, rightAfter: rightAfter.status, afterWrong });
    expect(spent.status).toBe(404);
    expect(wrong).toEqual([403, 403, 403, 403, 403]);
    expect(rightAfter.status).toBe(404);
    expect(afterWrong).toMatchObject({ open: false, ended: 'wrong-codes' });

    // 5. A second commitment of the same code.
    const r = await start(['read']);
    const c = phoneOf('Phone C');
    const d = phoneOf('Phone D');
    const cCommit = await c.commit(r.code);
    const dCommit = await d.commit(r.code);
    const cReveal = await c.reveal();
    const afterRace = await mobile(page, 'pairStatus');
    keep({ race: { c: cCommit.status, d: dCommit.status, cReveal: cReveal.status, status: afterRace } });
    expect(cCommit.status).toBe(200);
    expect(dCommit.status).toBe(409);
    expect(cReveal.status).toBe(404);
    expect(afterRace).toMatchObject({ open: false, ended: 'second-presentation' });

    // 6. A stand-in in the middle, typed path: it commits and reveals to the Mac with keys of its own, and answers the
    // owner's phone with a Mac key and a nonce of its own.
    const m6 = await start(['read', 'write', 'answer']);
    const middle = phoneOf('Phone O');
    await middle.commit(m6.code);
    await middle.reveal();
    const owner = phoneOf('Phone O');
    owner.code = m6.code;
    owner.macKey = pointOf(crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey);
    owner.nm = crypto.randomBytes(32);
    const onWindow = (await mobile(page, 'pairStatus')).pending?.comparison;
    const onOwnerPhone = owner.comparison();
    await mobile(page, 'pairRefuse');
    const middleDecision = await middle.waitForDecision();
    keep({ middle: { onWindow, onOwnerPhone, decision: middleDecision.body } });
    expect(onWindow).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    expect(onOwnerPhone).not.toBe(onWindow);
    expect(middleDecision.body).toEqual({ state: 'refused' });

    // 7. A revoked phone.
    const revoked = await mobile(page, 'revoke', b.deviceId!);
    const afterRevoke = await b.request('GET', '/api/mobile/v1/state');
    const forgedRevoke = await b.request('GET', '/api/mobile/v1/state', { proof: { ...b.proof('GET', '/api/mobile/v1/state'), header: `${b.proof('GET', '/api/mobile/v1/state').header.slice(0, -4)}AAAA` } });
    keep({ revoke: { revoked, status: afterRevoke.status, body: afterRevoke.body, signed: afterRevoke.signed, forged: { status: forgedRevoke.status, signed: forgedRevoke.hasSignature } } });
    expect(revoked.ok).toBe(true);
    expect(afterRevoke.status).toBe(410);
    expect(afterRevoke.body).toEqual({ state: 'revoked' });
    expect(afterRevoke.signed).toBe(true);
    expect(forgedRevoke.status).toBe(401);
    expect(forgedRevoke.hasSignature).toBe(false);

    // 8. A registry written by hand, with phone A's keys in clear.
    const registryFile = path.join(home, '.tars-private', 'mobile-devices.sealed');
    const sealedBefore = fs.readFileSync(registryFile, 'utf8');
    fs.writeFileSync(registryFile, JSON.stringify({ v: 1, devices: [{ id: a.deviceId, name: 'Planted', platform: 'ios', readKey: b64u.encode(a.readKey), actKey: b64u.encode(a.actKey), rights: ['read', 'write', 'answer'], pairedAt: Date.now(), lastSeenAt: Date.now() }] }));
    const planted = await mobile(page, 'devices');
    const aAfterPlant = await a.request('GET', '/api/mobile/v1/state');
    const forgot = await mobile(page, 'forgetAll');
    const afterForget = await mobile(page, 'devices');
    keep({ planted: { devices: planted, aStatus: aAfterPlant.status, sealedWas: sealedBefore.slice(0, 22), forgot, afterForget } });
    expect(planted.ok).toBe(false);
    if (!planted.ok) expect(planted.why).toMatch(/not sealed/);
    expect(aAfterPlant.status).toBe(401);
    expect(forgot.ok).toBe(true);
    expect(afterForget).toEqual({ ok: true, devices: [] });

    // 9. A window left alone.
    const e = await start(['read']);
    await new Promise((resolve) => setTimeout(resolve, 8_600));
    const late = await phoneOf('Late').commit(e.code);
    const expired = await mobile(page, 'pairStatus');
    keep({ expiry: { late: late.status, status: expired } });
    expect(late.status).toBe(404);
    expect(expired).toMatchObject({ open: false, ended: 'expired' });

    const unverified = phones.flatMap((p) => p.unverified.map((what) => `${p.name}: ${what}`));
    keep({ unverified });
    expect(unverified).toEqual([]);
  } finally {
    await app.close();
    await removeHome(home);
  }
});

/**
 * An older copy of the registry put back after Tars starts, before anything reads the record, is refused (the Audit's
 * N17 and N18 on #747). Two launches of the real app on one sandbox HOME:
 * 1. the first pairs phones A and B, keeps a copy of the sealed registry with B in it, and revokes B;
 * 2. the second starts, and once it answers, the copy with B is put back before any phone or the window reads the
 *    record; past Tars's first minute, B is refused (401, unsigned) and so is A: the record Tars read at its start
 *    is newer;
 * 3. the window says why, and points to "Forget all phones", never to a restart, which would read the older copy;
 *    after it, B is still refused.
 * Red before the code: the record is first read by B's request, the older copy opens, and B is answered.
 * The artefact: values.json, the app's trace with E2E_TRACE=on.
 */
test('an older registry put back right after Tars starts is refused, and the window points to forget all phones', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-mobile-older-'));
  fs.mkdirSync(path.join(home, '.tars'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false }));
  const port = apiPort(31541);
  const base = `http://127.0.0.1:${port}`;
  const values: Record<string, unknown> = { home, port };
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const env = { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_PAIR_WINDOW_MS: '8000' };
  const registryFile = path.join(home, '.tars-private', 'mobile-devices.sealed');
  const launch = async () => {
    const app = await launchSandboxed(electron, home, { env });
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/settings`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => fetch(`${base}/api/health`).then((r) => r.status).catch(() => 0), { timeout: 60_000 }).toBe(200);
    // Tars started before its API answered: its first minute is over 61 s after this.
    return { app, page, answeredAt: Date.now() };
  };
  const pair = async (page: Page, p: FakePhone) => {
    const s = await mobile(page, 'pairStart', ['read']);
    if (!s.ok) throw new Error(`pairing did not start: ${s.why}`);
    await p.commit(s.display, { k: new URL(s.qr.replace('tars://', 'https://')).searchParams.get('k') ?? undefined });
    await p.reveal();
    const shown = (await mobile(page, 'pairStatus')).pending?.comparison ?? '';
    const approved = await mobile(page, 'pairApprove', shown);
    if (!approved.ok) throw new Error(`pairing was not approved: ${approved.why}`);
    // The phone learns its device id from the decision.
    const decision = await p.waitForDecision();
    if (!p.deviceId) throw new Error(`the phone was not paired: ${JSON.stringify(decision.body)}`);
  };
  const a = new FakePhone({ base, name: 'Phone A' });
  const b = new FakePhone({ base, name: 'Phone B' });

  let first: Awaited<ReturnType<typeof launch>> | null = await launch();
  let second: Awaited<ReturnType<typeof launch>> | null = null;
  try {
    // 1. A and B paired; the copy with B kept; B revoked.
    await pair(first.page, a);
    await pair(first.page, b);
    const older = fs.readFileSync(registryFile);
    const revoked = await mobile(first.page, 'revoke', b.deviceId!);
    const listed = await mobile(first.page, 'devices');
    keep({ first: { revoked, listed } });
    expect(revoked.ok).toBe(true);
    expect(listed.ok && listed.devices.map((d) => d.name)).toEqual(['Phone A']);
    await first.app.close();
    first = null;

    // 2. Tars again; the copy with B put back once it answers, before anything reads the record.
    second = await launch();
    fs.writeFileSync(registryFile, older);
    const putBackAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, second!.answeredAt + 61_000 - Date.now())));
    const bAfter = await b.request('GET', '/api/mobile/v1/state');
    const aAfter = await a.request('GET', '/api/mobile/v1/state');
    // 3. The window's words, then "Forget all phones".
    const why = await mobile(second.page, 'devices');
    const forgot = await mobile(second.page, 'forgetAll');
    const bAfterForget = await b.request('GET', '/api/mobile/v1/state');
    keep({
      second: { answeredAt: second.answeredAt, putBackAt, b: { status: bAfter.status, signed: bAfter.hasSignature, body: bAfter.body }, a: { status: aAfter.status, signed: aAfter.hasSignature }, why, forgot, bAfterForget: bAfterForget.status },
    });
    expect(bAfter.status).toBe(401);
    expect(bAfter.hasSignature).toBe(false);
    expect(aAfter.status).toBe(401);
    expect(why.ok).toBe(false);
    if (!why.ok) {
      expect(why.why).toMatch(/older/);
      expect(why.why).toMatch(/Forget all phones/);
      expect(why.why).not.toMatch(/restart/i);
    }
    expect(forgot.ok).toBe(true);
    expect(bAfterForget.status).toBe(401);
  } finally {
    await first?.app.close();
    await second?.app.close();
    await removeHome(home);
  }
});
