// A0's extra measurements for PLAN.md (S1 and the word counts of section 7.5), beside view.cjs.
//
//   node_modules/.bin/electron <this folder>/extras.cjs <out.json> [guard]
//
// Downloads (S1). The same view as view.cjs (session 'artifacts', the scheme's handler, the request allowlist, the
// CSP, the navigation guards), and a page that tries four downloads: an <a download> of its own file, an
// <a download> of the HTTP canary, a blob, and a data: URL. With `guard`, the session's will-download cancels every
// download, as the plan proposes. Without it, will-download only records, and Electron saves the file: the app's
// 'downloads' path is set to a temporary folder first, so the control writes nothing into the user's Downloads.
// The canary's log and the files found in that folder are the measurement.
//
// Word counts (section 7.5). Intl.Segmenter on a fixed sample, in the main process and in a worker_threads worker
// (where the plan runs the counts), so the three systems can be compared line by line.
const { app, BrowserWindow, WebContentsView, session } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { CSP } = require('./page.cjs');

const out = process.argv[2];
const guard = process.argv.includes('guard');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-extras-'));
const downloadsDir = path.join(tmp, 'downloads');
fs.mkdirSync(downloadsDir);
app.setPath('userData', path.join(tmp, 'user-data'));
app.setPath('downloads', downloadsDir);
require('electron').protocol.registerSchemesAsPrivileged([{ scheme: 'tars-artifact', privileges: { standard: true, secure: true } }]);

// The sample: Latin with punctuation and a contraction, Chinese, Japanese, Thai, a family emoji (ZWJ sequence),
// a flag, combining accents, digits with a decimal point.
const SAMPLE = {
  latin: "Hello, world! It's 3.5 times better.",
  chinese: '我们今天去公园散步。',
  japanese: '今日は良い天気ですね',
  thai: 'สวัสดีครับ',
  emoji: '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466} and \u{1F1EB}\u{1F1F7}',
  combining: 'été café',
  digits: 'Version 2.0.6 costs 1,234.56 euros',
};
const COUNT_SRC = `
const count = (text) => {
  const words = [...new Intl.Segmenter('und', { granularity: 'word' }).segment(text)].filter(s => s.isWordLike).length;
  const characters = [...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text.replace(/[\\r\\n]/g, ''))].length;
  return { words, characters };
};`;
// eslint-disable-next-line no-new-func
const count = new Function(`${COUNT_SRC} return count;`)();
const countAll = () => Object.fromEntries(Object.entries(SAMPLE).map(([k, v]) => [k, count(v)]));
const inWorker = () => new Promise((resolve) => {
  const w = new Worker(`${COUNT_SRC}
    const { parentPort, workerData } = require('node:worker_threads');
    parentPort.postMessage(Object.fromEntries(Object.entries(workerData).map(([k, v]) => [k, count(v)])));`, { eval: true, workerData: SAMPLE });
  w.once('message', resolve);
  w.once('error', (e) => resolve(`worker error: ${e.message}`));
});

const hits = [];
const canary = http.createServer((req, res) => {
  hits.push(req.url);
  res.setHeader('Content-Disposition', 'attachment; filename="canary.bin"');
  res.end('canary');
});
setTimeout(() => { fs.writeFileSync(out, JSON.stringify({ watchdog: true, hits }, null, 1)); app.exit(3); }, 45000);

function downloadPage(port) {
  const c = `http://127.0.0.1:${port}`;
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><h1>downloads</h1>
<a id="own" download="own.txt" href="own.txt">own</a>
<a id="remote" download="remote.bin" href="${c}/download-attr">remote</a>
<script>
const r = {};
const step = (k, f, ms) => setTimeout(() => { try { f(); r[k] = 'clicked'; } catch (e) { r[k] = 'threw: ' + e.name; } }, ms);
step('own', () => document.getElementById('own').click(), 200);
step('remote', () => document.getElementById('remote').click(), 1200);
step('blob', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['blob body'], { type: 'text/plain' })); a.download = 'blob.txt'; document.body.append(a); a.click(); }, 2200);
step('dataUrl', () => { const a = document.createElement('a'); a.href = 'data:text/plain,data%20body'; a.download = 'data.txt'; document.body.append(a); a.click(); }, 3200);
setTimeout(() => { window.__r = r; }, 3600);
</script></body></html>`;
}

app.whenReady().then(async () => {
  await new Promise(r => canary.listen(0, '127.0.0.1', r));
  const port = canary.address().port;

  const ses = session.fromPartition('artifacts');
  ses.protocol.handle('tars-artifact', (req) => {
    const p = new URL(req.url).pathname;
    if (p.endsWith('/own.txt')) return new Response('own body', { headers: { 'Content-Type': 'text/plain', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' } });
    return new Response(downloadPage(port), { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' } });
  });
  const blocked = [];
  ses.webRequest.onBeforeRequest((d, cb) => {
    const ok = d.url.startsWith('tars-artifact://') || d.url.startsWith('data:') || d.url.startsWith('blob:') || d.url === 'about:blank';
    if (!ok) blocked.push(d.url.slice(0, 60));
    cb({ cancel: !ok });
  });
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  const downloads = [];
  ses.on('will-download', (event, item) => {
    const d = { url: item.getURL().slice(0, 60), filename: item.getFilename(), cancelled: guard };
    downloads.push(d);
    if (guard) { event.preventDefault(); return; }
    item.on('done', (_e, state) => { d.state = state; d.savedTo = item.getSavePath() ? path.relative(tmp, item.getSavePath()) : null; });
  });

  const win = new BrowserWindow({ show: false, width: 1000, height: 800 });
  await win.loadURL('data:text/html,<title>APP</title><body>app</body>');
  const view = new WebContentsView({ webPreferences: { partition: 'artifacts', sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } });
  const vwc = view.webContents;
  vwc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  const navigations = [];
  vwc.on('will-frame-navigate', e => {
    navigations.push({ url: e.url.slice(0, 60), isMainFrame: e.isMainFrame });
    if (!e.url.startsWith('tars-artifact://')) e.preventDefault();
  });
  vwc.setWindowOpenHandler(({ url }) => { navigations.push({ windowOpen: url.slice(0, 60) }); return { action: 'deny' }; });
  win.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 800, height: 600 });

  await vwc.loadURL('tars-artifact://a1/v1/index.html').catch(() => {});
  await new Promise(r => setTimeout(r, 5500));
  const page = await vwc.executeJavaScript('window.__r ?? null').catch(e => `threw ${e.message}`);
  const filesWritten = fs.readdirSync(downloadsDir);

  fs.writeFileSync(out, JSON.stringify({
    electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, icu: process.versions.icu,
    unicode: process.versions.unicode, platform: process.platform, arch: process.arch,
    willDownloadCancels: guard, canaryHits: [...new Set(hits)].sort(), blocked: [...new Set(blocked)].sort(),
    downloads, filesWritten, navigations, page,
    counts: { main: countAll(), worker: await inWorker() },
  }, null, 1));
  console.log('WROTE', out);
  app.exit(0);
});
