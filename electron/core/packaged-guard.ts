import { app, dialog } from 'electron';
import * as fs from 'fs';
import { anchoredManifest, enforcePackagedIntegrity } from './packaged-integrity';

/**
 * Imported by main.ts right after the sandbox guard, the compile cache and the uncaught guard, which start nothing, and
 * before any module that does: a packaged build started with a debugging switch, or whose unpacked files are not as
 * built, quits here (core/packaged-integrity.ts). The manifest sits beside
 * the archive, in the resources folder, and on macOS Info.plist names its hash (scripts/unpacked-manifest.cjs).
 */
const read = (file: string) => fs.readFileSync(file);
const t0 = Date.now();
const loaded = app.isPackaged ? anchoredManifest(process.platform, process.resourcesPath, read) : { manifest: null };

enforcePackagedIntegrity({
  isPackaged: app.isPackaged,
  argv: process.argv,
  platform: process.platform,
  manifest: loaded.manifest,
  manifestProblem: loaded.problem,
  resourcesPath: process.resourcesPath,
  read,
  exit: (code) => { app.exit(code); process.exit(code); },
  // Written to stderr first: the box waits for a click, and whoever started Tars from a terminal reads why there.
  showError: (title, body) => { console.error(`[packaged-guard] ${title}: ${body}`); dialog.showErrorBox(title, body); },
});

// What the check cost, said once (the Audit's N1 on #864): every file outside the archive is read and hashed.
if (app.isPackaged && loaded.manifest && typeof loaded.manifest === 'object') {
  const files = Object.keys((loaded.manifest as { files?: Record<string, string> }).files ?? {}).length;
  console.log(`[packaged-guard] checked ${files} files in ${Date.now() - t0} ms`);
}
