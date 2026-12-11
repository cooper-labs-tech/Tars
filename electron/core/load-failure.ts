/**
 * The window's own page when the app's page does not load (the owner's decision of 11/12, "Une ligne et Reload", frame
 * 68-72 of the chapter 1 board; `Window · its page did not load (2.0.8)` in design/tars-redesign.pen). Until 2.0.8 the
 * main window only logged did-fail-load and stayed blank: dark, empty, nothing to press.
 *
 * - When: the main frame's load fails (did-fail-load: app:// unreadable, the dev server down), or an app:// page answers
 *   400 or more (did-navigate: the handler answers 404 for a missing file, 403 for a path outside the bundle). Not for a
 *   load another one replaced (net::ERR_ABORTED), a frame inside the page, this page itself, or the dev server's own
 *   error pages, which say more to a developer than this line does.
 * - What: the mark, "Tars could not open its window.", the address and Chromium's error (or the status) on one line, and
 *   Reload. The owner chose one line and Reload; the frame's Quit is left out, Quit Tars stays in the menu and the tray.
 * - How: a data: URL, since app:// is what failed. No script at all (its policy is `default-src 'none'`), so the preload
 *   bridge the window carries has nothing to answer, and nothing needs Node or a webview. Reload is a plain link to
 *   the app's own address (window-manager.ts appStartUrl), whatever address failed: the window's will-navigate guard
 *   lets it through as it lets the app's own pages.
 * - Its colours are direction B's dark tokens (`b-bg`, `b-text`, `b-text-3`, `b-accent`, `b-on-accent`, the values of
 *   the chapter 1 board's variables), written here as custom properties: this page cannot reach globals.css or
 *   src/components/ui, which live behind the app:// that failed. Dark always: the window's theme is a choice the
 *   renderer keeps in its own storage, out of reach here, and dark is its default (the window's backgroundColor too).
 *   Geist where the system has it, else the system's font: the app's fonts are behind app:// as well.
 * - Reload is 32 px tall, DESIGN.md's standard control (the frame draws B's 40).
 * Its failures: __tests__/electron/core/load-failure.test.ts; the real window: e2e/window-load-failure.spec.ts.
 */

/** Chromium's net::ERR_ABORTED: a load another navigation replaced, which is no failure. */
const ERR_ABORTED = -3;

const DATA_PAGE = 'data:text/html;charset=utf-8,';

export interface LoadFailure {
  /** The address that did not load. */
  url: string;
  /** Chromium's error (ERR_FILE_NOT_FOUND), or the status (404 Not Found). */
  error: string;
}

/** did-fail-load's report, as a failure to show, or null when it is none. */
export function failedLoad(e: { errorCode: number; errorDescription: string; validatedURL: string; isMainFrame: boolean }): LoadFailure | null {
  if (!e.isMainFrame || e.errorCode === ERR_ABORTED || e.validatedURL.startsWith('data:')) return null;
  return { url: e.validatedURL, error: e.errorDescription || `error ${e.errorCode}` };
}

/** did-navigate's report: an app:// page that answered 400 or more, or null. */
export function failedResponse(e: { url: string; httpResponseCode: number; httpStatusText: string }): LoadFailure | null {
  if (e.httpResponseCode < 400 || !e.url.startsWith('app://')) return null;
  return { url: e.url, error: `${e.httpResponseCode} ${e.httpStatusText}`.trim() };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** The mark: the orange square grid of public/icon.svg, 40 px, sixteen squares. */
const MARK = `<div class="mark" aria-hidden="true">${'<i></i>'.repeat(16)}</div>`;

/** lucide's rotate-ccw, the frame's icon, at 15 px. */
const ROTATE_CCW = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';

const STYLE = [
  ':root{color-scheme:dark;--b-bg:#0E0E0D;--b-text:#F4F2EE;--b-text-3:#8A857D;--b-accent:#FF9E42;--b-on-accent:#141210}',
  'html,body{margin:0;height:100%;background:var(--b-bg);color:var(--b-text)}',
  'body{display:flex;align-items:center;justify-content:center;font-family:Geist,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;-webkit-app-region:drag;user-select:none}',
  'main{display:flex;flex-direction:column;align-items:center;gap:14px;padding:0 24px;max-width:960px}',
  '.mark{display:grid;grid-template-columns:repeat(4,8.42px);gap:2.11px}',
  '.mark i{width:8.42px;height:8.42px;background:var(--b-accent)}',
  'h1{margin:0;font-size:18px;font-weight:600;line-height:1.3}',
  'p{margin:0;font-family:"Geist Mono",ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;color:var(--b-text-3);text-align:center;overflow-wrap:anywhere;user-select:text}',
  'a{display:inline-flex;align-items:center;justify-content:center;gap:8px;box-sizing:border-box;height:32px;padding:0 16px;background:var(--b-accent);color:var(--b-on-accent);font-size:13.5px;font-weight:500;text-decoration:none;-webkit-app-region:no-drag}',
  'a:focus-visible{outline:2px solid var(--b-text);outline-offset:2px}',
].join('');

/** The page itself, as a data: URL the window loads. Reload goes to `appUrl`. */
export function loadFailurePage(failure: LoadFailure, appUrl: string): string {
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`
    + `<title>Tars</title><style>${STYLE}</style></head><body><main>`
    + MARK
    + '<h1>Tars could not open its window.</h1>'
    + `<p>${escapeHtml(failure.url)} · ${escapeHtml(failure.error)}</p>`
    + `<a href="${escapeHtml(appUrl)}">${ROTATE_CCW}Reload</a>`
    + '</main></body></html>';
  return DATA_PAGE + encodeURIComponent(html);
}

/** What showLoadFailures needs of the window's webContents. */
export interface LoadFailureContents {
  on(event: 'did-fail-load', listener: (event: unknown, errorCode: number, errorDescription: string, validatedURL: string, isMainFrame: boolean) => void): unknown;
  on(event: 'did-navigate', listener: (event: unknown, url: string, httpResponseCode: number, httpStatusText: string) => void): unknown;
  loadURL(url: string): Promise<void>;
}

/** Puts the page in the window whenever its page does not load (window-manager.ts createWindow). */
export function showLoadFailures(contents: LoadFailureContents, appUrl: string): void {
  const show = (failure: LoadFailure | null): void => {
    if (!failure) return;
    console.error(`[window] its page did not load: ${failure.url} · ${failure.error}`);
    // Once the failed navigation is over: loaded in the same tick, Chromium can abort it with the one it is ending.
    setTimeout(() => {
      contents.loadURL(loadFailurePage(failure, appUrl)).catch((err: unknown) => {
        console.error(`[window] the page saying so did not load either: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, 0);
  };
  contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    show(failedLoad({ errorCode, errorDescription, validatedURL, isMainFrame }));
  });
  contents.on('did-navigate', (_event, url, httpResponseCode, httpStatusText) => {
    show(failedResponse({ url, httpResponseCode, httpStatusText }));
  });
}
