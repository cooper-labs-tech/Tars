/**
 * The native code a packaged Tars carries in its resources, by package (scripts/check-release-fuses.mjs). Only
 * better-sqlite3 and node-pty may carry any: under library validation the release signs every binary of the bundle
 * with Tars's Team ID, so any other would load in a Tars run as Node.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The packages allowed to carry native code, and required to: Tars loads both. */
export const ALLOWED_NATIVE = ['better-sqlite3', 'node-pty'];

/**
 * Native files allowed by their exact path in the resources folder, not required: the proxy Tars builds
 * (scripts/cliproxy/build.mjs), placed there by extraResources. The same binary at another path, or another native file
 * in its folder, is not allowed.
 */
export const ALLOWED_NATIVE_PATHS = ['cliproxy/cli-proxy-api', 'cliproxy/cli-proxy-api.exe'];

/** The resources folder of an .app, or of the folder an executable sits in (Windows, Linux). */
export function resourcesOf(app) {
  return app.endsWith('.app') ? path.join(app, 'Contents', 'Resources') : path.join(path.dirname(app), 'resources');
}

/** The package a path inside the bundle belongs to: the last `node_modules/<name>` in it, or the path itself. */
export function packageOf(file) {
  const all = [...file.split(path.sep).join('/').matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)/g)];
  return all.length ? all[all.length - 1][1] : file;
}

/**
 * Whether the first bytes of a file are native code: Mach-O (32 and 64 bits, either byte order), a universal Mach-O
 * (which a Java class file starts like: its next four bytes are a version of 45 or more, a fat header's an arch count),
 * ELF, or PE (`MZ`). By content, never by name: node-pty's spawn-helper has no extension.
 */
export function isNative(head) {
  if (head.length < 4) return false;
  const be = head.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(be)) return true;
  if (be === 0xcafebabe || be === 0xcafebabf) return head.length >= 8 && head.readUInt32BE(4) > 0 && head.readUInt32BE(4) < 45;
  if (be === 0x7f454c46) return true;
  return head[0] === 0x4d && head[1] === 0x5a;
}

/** The first 8 bytes of a file on disk. */
function headOf(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(8);
    return b.subarray(0, fs.readSync(fd, b, 0, 8, 0));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Every package (or path, outside node_modules) that carries native code, inside the app's asar (each file's first
 * bytes read at its offset in the archive) and anywhere else in its resources folder (every file read), sorted.
 */
export function nativeBinaries(app) {
  const resources = resourcesOf(app);
  const files = [];
  const asarFile = path.join(resources, 'app.asar');
  if (fs.existsSync(asarFile)) {
    const { header, headerSize } = require('@electron/asar').getRawHeader(asarFile);
    const fd = fs.openSync(asarFile, 'r');
    try {
      const walk = (node, rel) => {
        for (const [name, child] of Object.entries(node.files ?? {})) {
          if (child.files) walk(child, `${rel}${name}/`);
          else if (!child.unpacked && !child.link && child.offset !== undefined && child.size > 0) {
            const b = Buffer.alloc(8);
            const n = fs.readSync(fd, b, 0, 8, 8 + headerSize + Number(child.offset));
            if (isNative(b.subarray(0, n))) files.push(`${rel}${name}`);
          }
        }
      };
      walk(header, '');
    } finally {
      fs.closeSync(fd);
    }
  }
  // The whole resources folder, not only the asar's unpacked files: the extraResources (mods/tars-state, the mcp-*
  // bundles) sit beside it (the Audit's I-7). The asar itself was read above, by its header.
  const walkDir = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (rel === '' && e.name === 'app.asar') continue;
      if (e.isDirectory()) walkDir(p, `${rel}${e.name}/`);
      else if (e.isFile() && isNative(headOf(p))) files.push(`${rel}${e.name}`);
    }
  };
  if (fs.existsSync(resources)) walkDir(resources, '');
  return [...new Set(files.map(packageOf))].sort();
}
