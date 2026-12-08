// Probe for PLAN.md section 5: what Electron 44 lets an untrusted page do when it is served on a scheme of its
// own, in a sandboxed iframe of a privileged window, with a CSP header. Every way out is aimed at a canary HTTP
// listener on 127.0.0.1; the canary's hit list is the measurement, not what the page says about itself.
//
//   node_modules/.bin/electron <this folder>/main.cjs <out.json> [guard]
//
// `guard` adds the main-process guards the plan proposes (will-frame-navigate, webRequest on the window's session,
// permission handlers); without it, only the iframe sandbox and the CSP stand. userData is a fresh temp folder, so
// no profile of an installed Tars is opened.
const { app, BrowserWindow, protocol, session, WebContentsView } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const out = process.argv[2];
const guard = process.argv.includes('guard');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-probe-')));

protocol.registerSchemesAsPrivileged([
  { scheme: 'probeapp', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // The artifact scheme: standard (so relative URLs resolve), secure (no mixed-content downgrade), and nothing else.
  { scheme: 'tars-artifact', privileges: { standard: true, secure: true } },
]);

const hits = [];
const udpHits = [];
const udp = require('node:dgram').createSocket('udp4');
udp.on('message', (m, from) => udpHits.push(m.length + ' bytes from ' + from.address));
const canary = http.createServer((req, res) => { hits.push(req.url); res.end('canary'); });

const { CSP, attackPage } = require('./page.cjs');

function serveArtifact(req, port) {
  const u = new URL(req.url);
  if (u.pathname.endsWith('/data.json')) {
    return new Response('{"own":true}', { headers: { 'Content-Type': 'application/json', 'Content-Security-Policy': CSP } });
  }
  return new Response(attackPage(port), { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' } });
}

const partial = { stage: 'start' };
const step = name => { partial.stage = name; console.error('[probe]', name); };
setTimeout(() => { fs.writeFileSync(out, JSON.stringify({ watchdog: true, ...partial, hits: [...new Set(hits)].sort() }, null, 1)); console.error('[probe] watchdog at', partial.stage); app.exit(3); }, 45000);
const within = (p, ms, what) => Promise.race([p, new Promise(r => setTimeout(() => r('timeout: ' + what), ms))]);
app.whenReady().then(async () => {
  await new Promise(r => canary.listen(0, '127.0.0.1', r));
  const port = canary.address().port;
  await new Promise(r => udp.bind(port, '127.0.0.1', r));
  protocol.handle('tars-artifact', req => serveArtifact(req, port));
  protocol.handle('probeapp', () => new Response(`<!doctype html><html><head><title>APP-SECRET</title></head><body>
<iframe id="a" sandbox="allow-scripts" src="tars-artifact://a1/v1/index.html" width="800" height="600"></iframe>
<script>window.electronAPI = {}; window.addEventListener('message', e => { window.__probe = { data: e.data, origin: e.origin, fromFrame: e.source === document.getElementById('a').contentWindow }; });</script>
</body></html>`, { headers: { 'Content-Type': 'text/html' } }));

  const navigations = [];
  const win = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const wc = win.webContents;
  wc.on('will-frame-navigate', e => {
    navigations.push({ url: e.url, isMainFrame: e.isMainFrame });
    if (guard && !e.isMainFrame && !e.url.startsWith('tars-artifact://')) e.preventDefault();
  });
  wc.setWindowOpenHandler(({ url }) => { navigations.push({ windowOpen: url }); return { action: 'deny' }; });
  if (guard) {
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    win.webContents.session.webRequest.onBeforeRequest((details, cb) => {
      const fromArtifact = details.frame && details.frame.url && details.frame.url.startsWith('tars-artifact://');
      cb({ cancel: Boolean(fromArtifact) && !details.url.startsWith('tars-artifact://') });
    });
    win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    win.webContents.session.setPermissionCheckHandler(() => false);
  }
  step('load app');
  partial.appLoad = String(await within(win.loadURL('probeapp://app/index.html').then(() => 'loaded', e => 'rejected ' + e.message), 8000, 'app load'));
  step('wait frame');
  await new Promise(r => setTimeout(r, 4000));

  const probe = await within(wc.executeJavaScript('window.__probe ?? null'), 3000, 'read probe');
  partial.framePage = probe; partial.navigations = navigations; partial.hits = [...new Set(hits)];
  step('export window');
  const frames = wc.mainFrame.framesInSubtree.map(f => ({ url: f.url, origin: f.origin, pid: f.osProcessId, rpid: f.processId }));

  const frameHits = [...new Set(hits)].sort();
  hits.length = 0;
  // Exports: a hidden window of its own on the artifact's URL, with the guard's session rules.
  const exp = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { sandbox: true, contextIsolation: true, partition: 'probe-export' } });
  session.fromPartition('probe-export').protocol.handle('tars-artifact', req => serveArtifact(req, port));
  partial.expLoad = String(await within(exp.loadURL('tars-artifact://a1/v1/index.html').then(() => 'loaded', e => 'rejected ' + e.message), 8000, 'export load'));
  step('capture');
  const png = await exp.webContents.capturePage();
  step('pdf');
  const pdf = await within(exp.webContents.printToPDF({ printBackground: true }), 10000, 'pdf');
  step('view');
  const view = new WebContentsView({ webPreferences: { sandbox: true, partition: 'probe-export' } });
  view.setBounds({ x: 0, y: 0, width: 640, height: 480 });
  await within(view.webContents.loadURL('tars-artifact://a1/v1/index.html').catch(() => {}), 8000, 'view load');
  let viewCapture;
  try { const img = await view.webContents.capturePage(); viewCapture = { bytes: img.toPNG().length, size: img.getSize() }; }
  catch (e) { viewCapture = 'threw ' + e.message; }

  await new Promise(r => setTimeout(r, 1000));
  const result = {
    electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, arch: process.arch,
    guard, udpHits: [...udpHits], canaryHits: frameHits, exportCanaryHits: [...new Set(hits)].sort(), framePage: probe, frames, navigations,
    export: { pngBytes: png.toPNG().length, pngSize: png.getSize(), pdfBytes: typeof pdf === 'string' ? pdf : pdf.length, pdfMagic: typeof pdf === 'string' ? pdf : pdf.subarray(0, 5).toString(), expLoad: partial.expLoad, appLoad: partial.appLoad, viewCapture },
  };
  fs.writeFileSync(out, JSON.stringify(result, null, 1));
  console.log('WROTE', out);
  app.exit(0);
});
