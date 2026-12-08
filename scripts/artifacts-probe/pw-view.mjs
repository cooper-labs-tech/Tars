// S9 of the Audit, for A0: does Playwright reach a WebContentsView as a page, and do its clicks arrive trusted?
// And does the fallback, webContents.sendInputEvent from the main process, give a trusted click?
//
//   node <this folder>/pw-view.mjs <out.json>, from a folder whose node_modules holds electron and @playwright/test
//
// Playwright is the repo's (@playwright/test), resolved from the current directory.
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { _electron: electron } = require('@playwright/test');
const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];

const result = { playwright: require('@playwright/test/package.json').version };
const app = await electron.launch({ args: [path.join(here, 'pw-app.cjs')], timeout: 30000 });
try {
  const deadline = Date.now() + 15000;
  let page;
  while (!page && Date.now() < deadline) {
    page = app.context().pages().find((p) => p.url().startsWith('tars-artifact://'));
    if (!page) await new Promise((r) => setTimeout(r, 250));
  }
  result.pages = app.context().pages().map((p) => p.url().slice(0, 50));
  result.windows = app.windows().map((p) => p.url().slice(0, 50));
  result.viewFoundAsPage = !!page;
  if (page) {
    await page.waitForFunction(() => Array.isArray(window.__clicks), null, { timeout: 5000 });
    await page.click('#title');
    const box = await page.locator('#title').boundingBox();
    await page.mouse.click(box.x + 10, box.y + 10);
    result.playwrightClicks = await page.evaluate(() => window.__clicks.slice());
  }
  // The fallback: a click sent by the main process into the view's webContents.
  await app.evaluate(async () => {
    const wc = global.__view;
    wc.focus();
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: 60, y: 60, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 300));
  });
  result.allClicks = await app.evaluate(() => global.__view.executeJavaScript('window.__clicks.slice()'));
} catch (e) {
  result.error = String(e && e.stack || e).slice(0, 500);
} finally {
  await app.close().catch(() => {});
}
fs.writeFileSync(out, JSON.stringify(result, null, 1));
console.log('WROTE', out);
