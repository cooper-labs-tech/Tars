/**
 * The native code a packaged Tars carries in its resources, by package (scripts/check-release-fuses.mjs). Only
 * better-sqlite3 and node-pty may carry any: under library validation the release signs every binary of the bundle
 * with Tars's Team ID, so any other would load in a Tars run as Node.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The packages allowed to carry native code. */
export const ALLOWED_NATIVE = ['better-sqlite3', 'node-pty'];

/** The resources folder of an .app, or of the folder an executable sits in (Windows, Linux). */
export function resourcesOf(app) {
  return app.endsWith('.app') ? path.join(app, 'Contents', 'Resources') : path.join(path.dirname(app), 'resources');
}

/** The package a path inside the bundle belongs to: the first `node_modules/<name>` in it, or the path itself. */
export function packageOf(file) {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file.split(path.sep).join('/'));
  return m ? m[1] : file;
}

/**
 * Every package (or path, outside node_modules) that carries a native binary, inside the app's asar and unpacked
 * beside it, sorted.
 */
export function nativeBinaries(app) {
  const resources = resourcesOf(app);
  const native = /\.(node|dylib|so(\.\d+)*|dll)$/;
  const files = [];
  const asarFile = path.join(resources, 'app.asar');
  if (fs.existsSync(asarFile)) for (const f of require('@electron/asar').listPackage(asarFile)) if (native.test(f)) files.push(f.replace(/^[\\/]/, ''));
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, `${rel}${e.name}/`);
      else if (native.test(e.name)) files.push(`${rel}${e.name}`);
    }
  };
  const unpacked = path.join(resources, 'app.asar.unpacked');
  if (fs.existsSync(unpacked)) walk(unpacked, '');
  return [...new Set(files.map(packageOf))].sort();
}
