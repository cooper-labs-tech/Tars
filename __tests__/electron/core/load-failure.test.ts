import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'events';
import { failedLoad, failedResponse, loadFailurePage, showLoadFailures } from '../../../electron/core/load-failure';

/**
 * The window's own page when the app's page does not load (the owner's decision of 11/12, "Une ligne et Reload", frame
 * 68-72 of the chapter 1 board): one line saying what failed, and Reload. On main, window-manager.ts only logged
 * did-fail-load, and the window stayed blank: dark, empty, with nothing to press.
 *
 * How it can fail, written before the code:
 * L1. A load of the window's page that fails (did-fail-load, the main frame) leaves the window blank: nothing else is
 *     loaded in its place.
 * L2. An app:// page that answers with an error status (did-navigate, 400 or more: the handler answers 404 for a
 *     missing file and 403 for a path outside the bundle) is left as it came, one word on a dark window.
 * L3. What is no failure takes the window away from the app: a load another one replaced (net::ERR_ABORTED, -3), a
 *     frame inside the page, a status under 400, or the dev server's own error page (a 500 with Next's overlay says
 *     more to a developer than this line).
 * L4. The failure page itself, a data: URL, failing or being reported, is loaded again, in a loop.
 * L5. Reload goes anywhere but the app's own address: the address that failed (a deep route, the 404), nothing, or an
 *     address a script must compute.
 * L6. The page does not say what failed: neither the address nor Chromium's error, nor the status.
 * L7. The address or the error writes markup into the page: a quote, a <, an &.
 * L8. The page runs script or reaches outside itself: a <script>, an inline handler, a policy that lets script run, a
 *     font, a picture or a frame fetched from anywhere (app:// is what failed), any address but Reload's.
 * L9. The page is loaded while the failed navigation is still being torn down, in the same tick, where Chromium can
 *     abort it in turn and leave the window blank after all.
 */

const APP = 'app://-/index.html';
const DATA = 'data:text/html;charset=utf-8,';

function html(url: string): string {
  expect(url.startsWith(DATA)).toBe(true);
  return decodeURIComponent(url.slice(DATA.length));
}

describe('what is a failure', () => {
  it('L1. a failed load of the main frame is one, with its address and Chromium\'s error', () => {
    expect(failedLoad({ errorCode: -6, errorDescription: 'ERR_FILE_NOT_FOUND', validatedURL: APP, isMainFrame: true }))
      .toEqual({ url: APP, error: 'ERR_FILE_NOT_FOUND' });
    expect(failedLoad({ errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED', validatedURL: 'http://localhost:3000/', isMainFrame: true }))
      .toEqual({ url: 'http://localhost:3000/', error: 'ERR_CONNECTION_REFUSED' });
  });
  it('L1. an error Chromium gave no name still says its code', () => {
    expect(failedLoad({ errorCode: -2, errorDescription: '', validatedURL: APP, isMainFrame: true }))
      .toEqual({ url: APP, error: 'error -2' });
  });
  it('L2. an answer of 400 or more is one, with its status', () => {
    expect(failedResponse({ url: APP, httpResponseCode: 404, httpStatusText: 'Not Found' })).toEqual({ url: APP, error: '404 Not Found' });
    expect(failedResponse({ url: 'app://-/x/', httpResponseCode: 403, httpStatusText: '' })).toEqual({ url: 'app://-/x/', error: '403' });
    expect(failedResponse({ url: APP, httpResponseCode: 500, httpStatusText: 'Internal Server Error' })).toEqual({ url: APP, error: '500 Internal Server Error' });
  });
  it('L3. a replaced load, a frame inside the page, a status under 400 and the dev server\'s error pages are none', () => {
    expect(failedResponse({ url: 'http://localhost:3000/', httpResponseCode: 500, httpStatusText: 'Internal Server Error' })).toBeNull();
    expect(failedResponse({ url: 'http://localhost:3000/nowhere', httpResponseCode: 404, httpStatusText: 'Not Found' })).toBeNull();
    expect(failedLoad({ errorCode: -3, errorDescription: 'ERR_ABORTED', validatedURL: APP, isMainFrame: true })).toBeNull();
    expect(failedLoad({ errorCode: -6, errorDescription: 'ERR_FILE_NOT_FOUND', validatedURL: 'app://-/frame.html', isMainFrame: false })).toBeNull();
    for (const code of [200, 204, 301, 304, 399, 0, -1]) {
      expect(failedResponse({ url: APP, httpResponseCode: code, httpStatusText: '' }), String(code)).toBeNull();
    }
  });
  it('L4. the failure page itself is never one', () => {
    const page = loadFailurePage({ url: APP, error: 'ERR_FILE_NOT_FOUND' }, APP);
    expect(failedLoad({ errorCode: -2, errorDescription: 'ERR_FAILED', validatedURL: page, isMainFrame: true })).toBeNull();
    expect(failedResponse({ url: page, httpResponseCode: 404, httpStatusText: 'Not Found' })).toBeNull();
  });
});

describe('the page', () => {
  it('L5. its one address is Reload\'s, the app\'s own, whatever failed', () => {
    for (const failed of [APP, 'app://-/settings/', 'http://localhost:3000/agents?x=1']) {
      const page = html(loadFailurePage({ url: failed, error: 'ERR_FAILED' }, APP));
      const addresses = [...page.matchAll(/\b(?:href|src|action|srcset|data|poster|formaction)\s*=\s*"([^"]*)"/gi)].map((m) => m[1]);
      expect(addresses).toEqual([APP]);
      expect(page).toMatch(/<a [^>]*href="app:\/\/-\/index.html"[^>]*>[\s\S]*Reload[\s\S]*<\/a>/);
    }
    const dev = html(loadFailurePage({ url: 'http://127.0.0.1:3100/', error: 'ERR_CONNECTION_REFUSED' }, 'http://127.0.0.1:3100/'));
    expect(dev).toContain('href="http://127.0.0.1:3100/"');
  });
  it('L6. it says that the window could not open, at which address, and why', () => {
    const page = html(loadFailurePage({ url: APP, error: 'ERR_FILE_NOT_FOUND' }, APP));
    expect(page).toContain('Tars could not open its window.');
    expect(page).toContain('app://-/index.html');
    expect(page).toContain('ERR_FILE_NOT_FOUND');
  });
  it('L7. the address and the error are text, never markup', () => {
    const page = html(loadFailurePage({ url: 'app://-/a"><script>alert(1)</script>&b=\'1\'', error: '<img src=x onerror=alert(1)>' }, APP));
    expect(page).not.toMatch(/<script|<img/i);
    expect(page).toContain('a&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;b=&#39;1&#39;');
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
  it('L8. it runs no script and fetches nothing', () => {
    const page = html(loadFailurePage({ url: APP, error: 'ERR_FAILED' }, APP));
    expect(page).not.toMatch(/<script|<iframe|<img|<link|<object|<embed/i);
    expect(page).not.toMatch(/\son[a-z]+\s*=/i);
    expect(page).not.toMatch(/url\(|@import|@font-face|javascript:/i);
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(page);
    expect(policy?.[1]).toMatch(/default-src 'none'/);
    expect(policy?.[1]).not.toMatch(/script-src|unsafe-eval/);
  });
});

describe('the window', () => {
  function window() {
    const contents = new EventEmitter() as EventEmitter & { loadURL(url: string): Promise<void> };
    const loaded: string[] = [];
    contents.loadURL = (url: string) => { loaded.push(url); return Promise.resolve(); };
    showLoadFailures(contents, APP);
    return { contents, loaded, settle: () => new Promise((r) => setTimeout(r, 0)) };
  }

  it('L1, L9. a failed load puts the page in the window, once the failed navigation is over', async () => {
    const w = window();
    w.contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', APP, true);
    expect(w.loaded).toEqual([]);
    await w.settle();
    expect(w.loaded).toHaveLength(1);
    expect(html(w.loaded[0])).toContain('ERR_FILE_NOT_FOUND');
  });
  it('L2. an error status puts the page in the window', async () => {
    const w = window();
    w.contents.emit('did-navigate', {}, APP, 404, 'Not Found');
    await w.settle();
    expect(w.loaded).toHaveLength(1);
    expect(html(w.loaded[0])).toContain('404 Not Found');
  });
  it('L3, L4. a replaced load, a frame, a page that answered, and the page itself load nothing', async () => {
    const w = window();
    w.contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', APP, true);
    w.contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'app://-/f.html', false);
    w.contents.emit('did-navigate', {}, APP, 200, 'OK');
    w.contents.emit('did-fail-load', {}, -2, 'ERR_FAILED', `${DATA}x`, true);
    w.contents.emit('did-navigate', {}, `${DATA}x`, 404, '');
    await w.settle();
    expect(w.loaded).toEqual([]);
  });
  it('L1. a page that cannot be put in either is said, never thrown', async () => {
    const contents = new EventEmitter() as EventEmitter & { loadURL(url: string): Promise<void> };
    contents.loadURL = () => Promise.reject(new Error('ERR_ABORTED'));
    showLoadFailures(contents, APP);
    contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', APP, true);
    await new Promise((r) => setTimeout(r, 10));
  });
});
