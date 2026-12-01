// The owner's pages in a real browser (01/12): Chromium, through Playwright, against the real server and a
// throwaway Postgres. The E2E posts the pages' forms with fetch and sets their Origin by hand, so it could not see
// what a browser sends; this file does what the owner does.
//
// Run: npm run test:browser   (BACKOFFICE_CHROMIUM=<a Chromium or headless shell> when Playwright's own build is
// not installed on the machine; the repository's Playwright is the one under its root node_modules)
//
// The ways it can fail, written before the fix:
// B1. The owner cannot sign in from a browser: the pages' Referrer-Policy makes the browser send `Origin: null` on
//     their forms, which the same-origin check refuses (found on 01/12 while photographing the pages).
// B2. Signed in, a form of the Settings page is refused, or its value is not saved.
// B3. Creating a reader token from its page is refused, or the token is not shown, once.
// B4. Revoking that token from its page is refused, or the token still opens the read API.
// B5. A form on another origin, posting to the pages with the owner's own session, is taken: the cross-origin
//     refusal must hold for a real foreign Origin while the pages' own forms pass.
// B6. (QA's gate at ec3cc2e8d, a case added after the fix, which already met it.) A form posted with `Origin: null`
//     is taken: a foreign page whose own Referrer-Policy is no-referrer makes the browser send exactly that, and
//     letting null through is the other way to make B1 pass.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPostgres, startServer, runCli, ROOT, type Pg, type Server } from './harness.ts';

const PASSWORD = 'a browser test password, made up';
const pw = await import(join(ROOT, '..', 'node_modules', '@playwright', 'test', 'index.js'));
const chromium = pw.chromium ?? pw.default.chromium;

describe('the owner\'s pages in a real browser', () => {
  let db: Pg;
  let srv: Server;
  let blobDir: string;
  let foreign: HttpServer;
  let foreignBase = '';
  let browser: any;
  let page: any;

  before(async () => {
    db = await startPostgres();
    blobDir = mkdtempSync(join(tmpdir(), 'tbo-browser-blobs-'));
    const hash = runCli(['hash-password'], {}, PASSWORD).trim();
    const env = { ...db.env, BACKOFFICE_DATA_DIR: blobDir, BACKOFFICE_OWNER_PASSWORD_HASH: hash, BACKOFFICE_RETENTION_SWEEP_MS: '0' };
    runCli(['migrate', 'up'], env);
    srv = await startServer(env);
    // Another origin (another port of the same host): a page whose only content is a form aimed at the pages.
    // At /no-referrer the same form, from a page whose Referrer-Policy makes the browser post it with Origin: null.
    foreign = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', ...(req.url === '/no-referrer' ? { 'referrer-policy': 'no-referrer' } : {}) });
      res.end(`<form method="post" action="${srv.base}/admin/settings"><input name="retentionDays" value="1"><button>Go</button></form>`);
    });
    await new Promise<void>((ok) => foreign.listen(0, '127.0.0.1', ok));
    const a = foreign.address();
    foreignBase = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
    browser = await chromium.launch(process.env.BACKOFFICE_CHROMIUM ? { executablePath: process.env.BACKOFFICE_CHROMIUM } : {});
    page = await (await browser.newContext()).newPage();
  });

  after(async () => {
    await browser?.close();
    await new Promise<void>((ok) => (foreign ? foreign.close(() => ok()) : ok()));
    await srv?.stop();
    db?.stop();
    if (blobDir) rmSync(blobDir, { recursive: true, force: true });
  });

  const submit = async (form: string) => {
    await Promise.all([page.waitForNavigation(), page.locator(`${form} button`).first().click()]);
    return { path: new URL(page.url()).pathname, text: (await page.locator('body').innerText()) as string };
  };

  it('B1. signs the owner in from the browser', async () => {
    await page.goto(`${srv.base}/admin/login`);
    await page.fill('input[name=password]', PASSWORD);
    const r = await submit('form');
    assert.equal(r.path, '/admin', r.text.slice(0, 200));
  });

  it('B2. saves a setting from its form', async () => {
    await page.goto(`${srv.base}/admin/settings`);
    await page.fill('input[name=retentionDays]', '45');
    const r = await submit('form[action="/admin/settings"]');
    assert.ok(!r.text.includes('cross-origin'), r.text.slice(0, 200));
    await page.goto(`${srv.base}/admin/settings`);
    assert.equal(await page.inputValue('input[name=retentionDays]'), '45');
  });

  let token = '';
  it('B3. creates a reader token from its page, and shows it once', async () => {
    await page.goto(`${srv.base}/admin/readers`);
    await page.fill('input[name=name]', 'browser reader');
    const r = await submit('form[action="/admin/readers"]');
    token = /tbr_[A-Za-z0-9_-]{43}/.exec(r.text)?.[0] ?? '';
    assert.ok(token, r.text.slice(0, 200));
    const read = await fetch(`${srv.base}/v1/read/sessions`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(read.status, 200);
    await page.goto(`${srv.base}/admin/readers`);
    assert.ok(!(await page.content()).includes(token), 'shown once');
  });

  it('B4. revokes that token from its page', async () => {
    await page.goto(`${srv.base}/admin/readers`);
    const r = await submit('form[action$="/revoke"]');
    assert.ok(!r.text.includes('cross-origin'), r.text.slice(0, 200));
    const read = await fetch(`${srv.base}/v1/read/sessions`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(read.status, 401);
  });

  it('B5. still refuses a form posted from another origin', async () => {
    await page.goto(foreignBase);
    const r = await submit('form');
    assert.match(r.text, /cross-origin form/);
    await page.goto(`${srv.base}/admin/settings`);
    assert.equal(await page.inputValue('input[name=retentionDays]'), '45', 'the foreign form changed nothing');
  });

  it('B6. refuses a form the browser posts with Origin: null', async () => {
    await page.goto(`${foreignBase}/no-referrer`);
    const r = await submit('form');
    assert.match(r.text, /cross-origin form/);
    await page.goto(`${srv.base}/admin/settings`);
    assert.equal(await page.inputValue('input[name=retentionDays]'), '45', 'the null-origin form changed nothing');
  });
});
