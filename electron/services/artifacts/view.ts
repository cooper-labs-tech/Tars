import { session, WebContentsView, type BrowserWindow, type Session } from 'electron';
import type { ArtifactStore } from './store';
import type { ArtifactViewControl, Bounds } from '../../handlers/artifacts-handlers';
import { ARTIFACT_CSP, ARTIFACT_SCHEME, artifactResponse, navigationAllowed, requestAllowed } from './view-protocol';

/**
 * The view a published page runs in (§5.2 of the artifacts plan, measured on 2026-12-07 with canaries: 0 HTTP,
 * 0 UDP). A page is an agent's code. An iframe in the window let its own navigation and WebRTC out; a
 * WebContentsView of its own, on a session of its own, with these guards, let nothing out:
 *
 * - the `artifacts` session is in memory (no "persist:"): nothing a page stores outlives the run. Its only protocol
 *   handler is the tars-artifact scheme's (view-protocol.ts), which the app's own session never gets, so the window
 *   cannot load an artifact, and an artifact cannot load the app;
 * - every request of the session goes through requestAllowed (the shown artifact's own origin, data: and blob:):
 *   the rest is cancelled and counted;
 * - every permission is refused, every download cancelled (S1: without it, a page wrote into the user's Downloads);
 * - on the view: navigation within the same artifact only (will-frame-navigate, every frame), no window
 *   (setWindowOpenHandler: the window is told the address, to offer copying it, never to open it), no webview, and
 *   WebRTC kept off UDP (disable_non_proxied_udp: without it, 5 STUN packets got out of a view);
 * - a dead proxy on the session (SOCKS5 on 127.0.0.1:9, loopback not bypassed), set before the first load: WebRTC's
 *   sockets pass no request allowlist and no CSP rule, and with no proxy, disable_non_proxied_udp still let WebRTC
 *   reach a TURN server over TCP (the Audit's B1 on #854: 2 connections, 1,914 bytes, to a canary). Through the dead
 *   proxy they reach nothing; with SOCKS5 a TURN host's name is handed to the proxy, never looked up. It holds
 *   against the page, not against a process of the account that would listen on that port (SECURITY.md §12);
 * - webPreferences: sandbox, context isolation, no Node, no webview tag, and no preload in A1 (the comment picker's
 *   comes with A2). No app IPC channel answers this view (core/ipc.ts).
 *
 * One view at a time, created on first show, laid over the main window's content at the rectangle the window
 * reports. Nothing the window draws can cover it: the window hides it while a menu or a dialog is open (hide), and
 * shows the capture it answers in its place.
 */

export const ARTIFACTS_PARTITION = 'artifacts';

export interface ArtifactViewDeps {
  getMainWindow: () => BrowserWindow | null;
  store: () => ArtifactStore | null;
  /** Tells the window something about the view: artifacts:linkRefused, artifacts:unresponsive. */
  tell: (channel: string, payload: unknown) => void;
}

export interface ArtifactView extends ArtifactViewControl {
  /** The artifact the view shows, or null. */
  current(): string | null;
  /** The requests the session refused since the start: their addresses, cut, for the log and the E2E. */
  refused(): string[];
}

/** Where the session's connections go: nowhere (a closed loopback port), so WebRTC over TCP reaches nothing. */
export const DEAD_PROXY = { proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' };

/** The session's walls, installed once; resolves once the dead proxy is in place. */
function wallSession(ses: Session, current: () => string | null, store: () => ArtifactStore | null, refusedLog: string[]): Promise<void> {
  ses.protocol.handle(ARTIFACT_SCHEME, (request) => {
    const s = store();
    const a = s
      ? artifactResponse(s, request.url)
      : { status: 503, headers: { 'Content-Type': 'text/plain', 'Content-Security-Policy': ARTIFACT_CSP, 'X-Content-Type-Options': 'nosniff' }, body: Buffer.from('The artifacts store is not open.') };
    return new Response(new Uint8Array(a.body), { status: a.status, headers: a.headers });
  });
  ses.webRequest.onBeforeRequest((details, callback) => {
    const ok = requestAllowed(details.url, current());
    if (!ok) {
      refusedLog.push(details.url.slice(0, 200));
      if (refusedLog.length > 500) refusedLog.shift();
      console.warn(`[artifacts] the page of ${current() ?? 'no artifact'} asked for ${details.url.slice(0, 120)}: refused`);
    }
    callback({ cancel: !ok });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (event, item) => {
    console.warn(`[artifacts] the page of ${current() ?? 'no artifact'} tried to download ${item.getURL().slice(0, 120)}: cancelled`);
    event.preventDefault();
  });
  return ses.setProxy(DEAD_PROXY);
}

export function createArtifactView(deps: ArtifactViewDeps): ArtifactView {
  let view: WebContentsView | null = null;
  let shown: string | null = null;
  let host: BrowserWindow | null = null;
  const refusedLog: string[] = [];
  let walled: Promise<void> | null = null;

  const ses = () => {
    const s = session.fromPartition(ARTIFACTS_PARTITION);
    walled ??= wallSession(s, () => shown, deps.store, refusedLog);
    return s;
  };

  function ensureView(): WebContentsView {
    if (view && !view.webContents.isDestroyed()) return view;
    view = new WebContentsView({
      webPreferences: { session: ses(), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, javascript: true },
    });
    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.on('will-frame-navigate', (event) => {
      if (navigationAllowed(event.url, shown)) return;
      event.preventDefault();
      console.warn(`[artifacts] the page of ${shown ?? 'no artifact'} tried to navigate to ${event.url.slice(0, 120)}: refused`);
      if (event.isMainFrame) deps.tell('artifacts:linkRefused', { id: shown, url: event.url.slice(0, 2048) });
    });
    wc.setWindowOpenHandler(({ url }) => {
      console.warn(`[artifacts] the page of ${shown ?? 'no artifact'} tried to open a window on ${url.slice(0, 120)}: refused`);
      deps.tell('artifacts:linkRefused', { id: shown, url: url.slice(0, 2048) });
      return { action: 'deny' };
    });
    wc.on('will-attach-webview', (event) => event.preventDefault());
    wc.on('unresponsive', () => deps.tell('artifacts:unresponsive', { id: shown }));
    return view;
  }

  function attach(v: WebContentsView): void {
    const win = deps.getMainWindow();
    if (!win || win.isDestroyed()) throw new Error('No window to show the artifact in.');
    if (host !== win) {
      if (host && !host.isDestroyed()) host.contentView.removeChildView(v);
      win.contentView.addChildView(v);
      host = win;
    }
    v.setVisible(true);
  }

  return {
    async show(url: string, artifactId: string, bounds: Bounds) {
      const v = ensureView();
      // No page loads before the dead proxy is set: a refusal to set it refuses the show.
      await walled;
      shown = artifactId;
      attach(v);
      v.setBounds(bounds);
      try {
        await v.webContents.loadURL(url);
      } catch (error) {
        // A page that navigates away while it loads rejects its load; what the page did is the walls' to refuse.
        console.warn(`[artifacts] ${url.slice(0, 120)} did not load whole: ${error instanceof Error ? error.message : error}`);
      }
    },
    setBounds(bounds: Bounds) {
      view?.setBounds(bounds);
    },
    async hide() {
      if (!view || view.webContents.isDestroyed()) return null;
      let capture: string | null = null;
      try {
        capture = (await view.webContents.capturePage()).toDataURL();
      } catch {
        capture = null;
      }
      view.setVisible(false);
      return capture;
    },
    zoom(factor: number) {
      view?.webContents.setZoomFactor(factor);
    },
    current: () => shown,
    refused: () => [...refusedLog],
  };
}
