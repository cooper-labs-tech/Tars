// Probe B for PLAN.md section 5: the artifact in a WebContentsView of its own, on an in-memory session of its own
// ('artifacts'), placed over the app's window, with every guard on that session and none on the app's. Same attack
// page as main.cjs (page.cjs), same canaries (HTTP and UDP). Measures, too, the exports from that same view:
// capturePage once attached, printToPDF.
//
//   node_modules/.bin/electron <this folder>/view.cjs <out.json> [noproxy]
//
// `noproxy` leaves out the dead proxy and `nopolicy` the WebRTC IP policy, to show what each adds against WebRTC.
const { app, BrowserWindow, WebContentsView, session } = require('electron');
const http = require('node:http');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CSP, attackPage } = require('./page.cjs');

const out = process.argv[2];
const noProxy = process.argv.includes('noproxy');
const noPolicy = process.argv.includes('nopolicy');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-probe-')));
require('electron').protocol.registerSchemesAsPrivileged([{ scheme: 'tars-artifact', privileges: { standard: true, secure: true } }]);

const hits = [];
const udpHits = [];
const canary = http.createServer((req, res) => { hits.push(req.url); res.end('canary'); });
const udp = dgram.createSocket('udp4');
udp.on('message', (m, from) => udpHits.push(`${m.length} bytes from ${from.address}`));
setTimeout(() => { fs.writeFileSync(out, JSON.stringify({ watchdog: true, hits, udpHits }, null, 1)); app.exit(3); }, 45000);
const within = (p, ms, what) => Promise.race([p, new Promise(r => setTimeout(() => r(`timeout: ${what}`), ms))]);

app.whenReady().then(async () => {
  await new Promise(r => canary.listen(0, '127.0.0.1', r));
  const port = canary.address().port;
  await new Promise(r => udp.bind(port, '127.0.0.1', r));

  // The artifacts' session: in memory (no "persist:"), its own protocol handler, nothing reachable but its scheme.
  const ses = session.fromPartition('artifacts');
  ses.protocol.handle('tars-artifact', () => new Response(attackPage(port), {
    headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' },
  }));
  const blocked = [];
  ses.webRequest.onBeforeRequest((d, cb) => {
    const ok = d.url.startsWith('tars-artifact://') || d.url.startsWith('data:') || d.url.startsWith('blob:') || d.url === 'about:blank';
    if (!ok) blocked.push(d.url.slice(0, 60));
    cb({ cancel: !ok });
  });
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  if (!noProxy) await ses.setProxy({ proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' });

  const win = new BrowserWindow({ show: false, width: 1000, height: 800 });
  await win.loadURL('data:text/html,<title>APP</title><body>app</body>');
  const view = new WebContentsView({ webPreferences: { partition: 'artifacts', sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, javascript: true } });
  const vwc = view.webContents;
  if (!noPolicy) vwc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  const navigations = [];
  vwc.on('will-frame-navigate', e => {
    navigations.push({ url: e.url.slice(0, 60), isMainFrame: e.isMainFrame });
    if (!e.url.startsWith('tars-artifact://')) e.preventDefault();
  });
  vwc.setWindowOpenHandler(({ url }) => { navigations.push({ windowOpen: url }); return { action: 'deny' }; });
  vwc.on('will-attach-webview', e => e.preventDefault());
  win.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 800, height: 600 });

  const load = await within(vwc.loadURL('tars-artifact://a1/v1/index.html').then(() => 'loaded', e => `rejected ${e.message}`), 8000, 'load');
  await new Promise(r => setTimeout(r, 4500));
  const page = await within(vwc.executeJavaScript('window.__r ?? null'), 3000, 'read');
  const where = vwc.getURL();
  let png;
  try { const img = await vwc.capturePage(); png = { bytes: img.toPNG().length, size: img.getSize() }; } catch (e) { png = `threw ${e.message}`; }
  const pdf = await within(vwc.printToPDF({ printBackground: true }).then(b => ({ bytes: b.length, magic: b.subarray(0, 5).toString() })), 10000, 'pdf');
  await new Promise(r => setTimeout(r, 1000));

  fs.writeFileSync(out, JSON.stringify({
    electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, arch: process.arch,
    proxy: !noProxy, webrtcPolicy: !noPolicy, load, urlAfter: where, canaryHits: [...new Set(hits)].sort(), udpHits, blocked: [...new Set(blocked)].sort(),
    navigations, page, export: { png, pdf },
    appSessionUntouched: session.defaultSession.getPreloads().length === 0,
  }, null, 1));
  console.log('WROTE', out);
  app.exit(0);
});
