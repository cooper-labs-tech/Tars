// The app pw-view.mjs drives (S9 of the Audit): a visible window with a WebContentsView on the 'artifacts'
// session, as view.cjs builds it, showing a page that records every click it receives and whether it was trusted.
// The view's webContents is reachable from the main process as global.__view, for the sendInputEvent fallback.
const { app, BrowserWindow, WebContentsView, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CSP } = require('./page.cjs');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-pw-')));
require('electron').protocol.registerSchemesAsPrivileged([{ scheme: 'tars-artifact', privileges: { standard: true, secure: true } }]);

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
body { margin: 0; font: 16px sans-serif; } h1 { margin: 40px; padding: 20px; background: #ddd; width: 300px; }
</style></head><body><h1 id="title">The title</h1>
<script>
window.__clicks = [];
document.addEventListener('click', (e) => window.__clicks.push({ target: e.target.id, isTrusted: e.isTrusted, x: e.clientX, y: e.clientY }), true);
</script></body></html>`;

app.whenReady().then(async () => {
  const ses = session.fromPartition('artifacts');
  ses.protocol.handle('tars-artifact', () => new Response(PAGE, { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': CSP } }));
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !(d.url.startsWith('tars-artifact://') || d.url.startsWith('data:') || d.url.startsWith('blob:')) }));
  const win = new BrowserWindow({ width: 1000, height: 800, x: 40, y: 40 });
  await win.loadURL('data:text/html,<title>APP</title><body style="margin:0">the app</body>');
  const view = new WebContentsView({ webPreferences: { partition: 'artifacts', sandbox: true, contextIsolation: true, nodeIntegration: false } });
  view.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  win.contentView.addChildView(view);
  view.setBounds({ x: 100, y: 100, width: 700, height: 500 });
  await view.webContents.loadURL('tars-artifact://a1/v1/index.html');
  global.__view = view.webContents;
});
