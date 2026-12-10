import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BrowserWindow } from 'electron';

/**
 * What Tars hands the system to open outside it (`electron/utils/external-url.ts`). shell.openExternal gives a URL to
 * whatever the system registered for its scheme, so only a web page may go. Written before the code; the ways it can
 * fail:
 *
 * F1  a file: URL goes, and the system opens or runs a local file.
 * F2  another scheme goes (an app's own, smb:, ssh:, a settings pane's), and the system starts the app that claims it,
 *     the rest of the URL as its input.
 * F3  javascript:, data:, blob:, about: or chrome: goes; or a mail link goes on the update's channel, or does not from a
 *     link in the window (the Vault's notes and a report's links draw mailto: as a link: a click dropped says nothing).
 * F4  the window's channel (app:openExternal, which opens the update's download) opens an http: URL: a downgrade.
 * F5  a URL with a user name or a password goes, in either list (`https://user:pw@host`, `https://trusted.example@host`).
 * F6  something that is not an absolute URL goes: not a string, empty, a path, a bare host, a scheme alone.
 * F7  a spelling the parser reads otherwise gets past the check: capitals, spaces or controls around or inside it.
 * F8  the string given is opened rather than the URL as parsed, so what was checked is not what opens.
 * F9  a refusal says nothing, or its log holds the URL (which can hold a token or a password).
 * F10 the window's two ways out, a link it follows and a window it opens, skip the check: a file: URL, another
 *     scheme or a URL with a password reaches the system, or a window is let open.
 * F11 the window's web links stop opening: an https: or http: page a note or a report links to.
 * F12 a mail link hands the mail app more than its addresses, subject, body and copies: a field some mail apps read
 *     (an attachment, a header) goes with it, or a page's query is cut as a mail link's is.
 * One way out only: no file of the main process but this one hands the system a URL (external-url-one-way.test.ts).
 */

vi.mock('electron', () => ({
  app: { isPackaged: true, getAppPath: () => '/mock/app/path', getPath: () => '/mock' },
  BrowserWindow: vi.fn(),
  Notification: vi.fn(),
  ipcMain: { handle: vi.fn() },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn(async () => undefined) },
}));

import { shell } from 'electron';
import { externalUrlOf, openExternalUrl, OPENS_HTTPS, OPENS_WEB } from '../../../electron/utils/external-url';
import { hardenWindow } from '../../../electron/core/window-manager';

const openExternal = vi.mocked(shell.openExternal);
const opened = () => openExternal.mock.calls.map(c => c[0]);
const BOTH = [OPENS_HTTPS, OPENS_WEB] as const;

beforeEach(() => { openExternal.mockClear(); });

describe('externalUrlOf: what opens', () => {
  it('an https: page opens, with either list', () => {
    for (const list of BOTH) {
      expect(externalUrlOf('https://github.com/cooper-labs-tech/Tars/releases/tag/v2.0.6', list))
        .toEqual({ href: 'https://github.com/cooper-labs-tech/Tars/releases/tag/v2.0.6' });
    }
  });

  it('F4: an http: page opens only where the caller lets it, never on the update channel', () => {
    expect(externalUrlOf('http://example.com/Tars.dmg', OPENS_HTTPS)).toHaveProperty('refused');
    expect(externalUrlOf('http://example.com/Tars.dmg', OPENS_WEB)).toEqual({ href: 'http://example.com/Tars.dmg' });
  });
});

describe('externalUrlOf: what is refused', () => {
  const refusedByBoth = (urls: unknown[]) => {
    for (const list of BOTH) {
      for (const url of urls) expect(externalUrlOf(url, list), String(url)).toHaveProperty('refused');
    }
  };

  it('F1: a file: URL', () => {
    refusedByBoth(['file:///etc/hosts', 'file://host/share/x', 'FILE:///Applications/Calculator.app']);
  });

  it('F2: another scheme', () => {
    refusedByBoth([
      'tars-e2e-scheme://open?x=1',
      'vscode://file/etc/hosts',
      'smb://host/share',
      'ssh://host',
      'ftp://example.com/x',
      'x-apple.systempreferences:com.apple.preference.security',
      'ms-msdt:/id PCWDiagnostic',
    ]);
  });

  it('F3: script, data, blob, about and chrome links', () => {
    refusedByBoth([
      'javascript:void(0)',
      'data:text/html,<b>x</b>',
      'blob:https://example.com/3f1c',
      'about:blank',
      'chrome://settings',
    ]);
  });

  it('F3: a mail link opens from a link in the window, never on the update channel', () => {
    expect(externalUrlOf('mailto:someone@example.com', OPENS_HTTPS)).toHaveProperty('refused');
    expect(externalUrlOf('mailto:someone@example.com?subject=a report', OPENS_WEB))
      .toEqual({ href: 'mailto:someone@example.com?subject=a%20report' });
  });

  it('F12: a mail link keeps only to, cc, bcc, subject and body, whatever their case', () => {
    const keep = (raw: string) => externalUrlOf(raw, OPENS_WEB);
    expect(keep('mailto:a@example.com?subject=hi&attach=%2Fetc%2Fhosts&Body=x%20y&X-Mailer=z&cc=b@example.com&In-Reply-To=%3Cm%3E&bcc=c@example.com&TO=d@example.com#top'))
      .toEqual({ href: 'mailto:a@example.com?subject=hi&Body=x%20y&cc=b@example.com&bcc=c@example.com&TO=d@example.com' });
    expect(keep('mailto:a@example.com?attach=/etc/hosts&attachment=x')).toEqual({ href: 'mailto:a@example.com' });
    expect(keep('mailto:a@example.com?%E0%A4%A=1&subject=s')).toEqual({ href: 'mailto:a@example.com?subject=s' });
    expect(keep('mailto:?to=a@example.com&subject=s')).toEqual({ href: 'mailto:?to=a@example.com&subject=s' });
    expect(keep('https://example.com/a?attach=1&x=2#top')).toEqual({ href: 'https://example.com/a?attach=1&x=2#top' });
  });

  it('F5: a user name or a password, whatever the scheme allowed', () => {
    refusedByBoth([
      'https://user:pw@example.com/',
      'https://user@example.com/',
      'https://:pw@example.com/',
      'https://github.com@attacker.example/',
      'http://user:pw@example.com/',
    ]);
  });

  it('F6: anything that is not an absolute URL', () => {
    refusedByBoth([undefined, null, 42, {}, ['https://example.com/'], '', '/releases', 'example.com/x', 'https:', 'https://', '//example.com/x']);
  });

  it('F7: a spelling read otherwise by the parser is held to what it parses to', () => {
    refusedByBoth([' file:///etc/hosts', '\tjavascript:void(0)', 'java\nscript:void(0)', 'fi\tle:///etc/hosts', 'https://us\ter:pw@example.com/']);
    expect(externalUrlOf('HTTPS://Example.COM/a', OPENS_HTTPS)).toEqual({ href: 'https://example.com/a' });
    expect(externalUrlOf(' https://exa\tmple.com/ ', OPENS_HTTPS)).toEqual({ href: 'https://example.com/' });
  });
});

describe('openExternalUrl: what reaches the system', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { warn.mockRestore(); });

  it('F8: the URL as parsed is what opens', () => {
    expect(openExternalUrl('https://example.com/a b?q=<x>', OPENS_HTTPS, 'the test')).toBe(true);
    expect(opened()).toEqual(['https://example.com/a%20b?q=%3Cx%3E']);
  });

  it('F9: a refusal opens nothing and logs where and why, never the URL', () => {
    expect(openExternalUrl('https://user:s3cret@example.com/?token=abc123', OPENS_HTTPS, 'the test')).toBe(false);
    expect(openExternalUrl('file:///etc/hosts?token=abc123', OPENS_HTTPS, 'the test')).toBe(false);
    expect(opened()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
    for (const [line] of warn.mock.calls) {
      expect(String(line)).toContain('the test');
      expect(String(line)).not.toMatch(/s3cret|abc123|etc\/hosts|example\.com/);
    }
  });

  it('a page the system fails to open is logged, never thrown', async () => {
    openExternal.mockRejectedValueOnce(new Error('no application'));
    expect(openExternalUrl('https://example.com/', OPENS_HTTPS, 'the test')).toBe(true);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  });
});

describe('hardenWindow: the window\'s two ways out', () => {
  type Nav = (event: { preventDefault: () => void }, url: string) => void;
  function fakeWindow() {
    const on = new Map<string, Nav>();
    let openHandler: ((d: { url: string }) => { action: string }) | undefined;
    const window = {
      webContents: {
        on: (event: string, fn: Nav) => { on.set(event, fn); },
        setWindowOpenHandler: (fn: typeof openHandler) => { openHandler = fn; },
      },
    };
    hardenWindow(window as unknown as BrowserWindow);
    return {
      /** Did the window itself go there. */
      follow: (url: string) => {
        const preventDefault = vi.fn();
        on.get('will-navigate')!({ preventDefault }, url);
        return preventDefault.mock.calls.length === 0;
      },
      open: (url: string) => openHandler!({ url }),
    };
  }
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { warn.mockRestore(); });

  const refused = ['file:///etc/hosts', 'tars-e2e-scheme://open', 'https://user:pw@example.com/', 'javascript:void(0)', 'smb://host/share'];

  it('F10: a link it follows to anything but a web page reaches nothing, and the window stays', () => {
    const w = fakeWindow();
    for (const url of refused) expect(w.follow(url), url).toBe(false);
    expect(opened()).toEqual([]);
  });

  it('F10: a window it opens to anything but a web page reaches nothing, and no window opens', () => {
    const w = fakeWindow();
    for (const url of refused) expect(w.open(url), url).toEqual({ action: 'deny' });
    expect(opened()).toEqual([]);
  });

  it('F11: an https: or http: page goes to the browser either way, as parsed, and the window stays', () => {
    const w = fakeWindow();
    expect(w.follow('https://example.com/a b')).toBe(false);
    expect(w.follow('http://example.com/followed')).toBe(false);
    expect(w.open('https://example.com/opened')).toEqual({ action: 'deny' });
    expect(w.open('http://example.com/plain')).toEqual({ action: 'deny' });
    expect(opened()).toEqual(['https://example.com/a%20b', 'http://example.com/followed', 'https://example.com/opened', 'http://example.com/plain']);
  });

  it('F3: a mail link goes to the system either way, and the window stays', () => {
    const w = fakeWindow();
    expect(w.follow('mailto:someone@example.com')).toBe(false);
    expect(w.open('mailto:other@example.com')).toEqual({ action: 'deny' });
    expect(w.open('mailto:third@example.com?attach=/etc/hosts&subject=s')).toEqual({ action: 'deny' });
    expect(opened()).toEqual(['mailto:someone@example.com', 'mailto:other@example.com', 'mailto:third@example.com?subject=s']);
  });
});
