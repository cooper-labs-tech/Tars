'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- loaded by electron-builder as a hook: CommonJS. */
/**
 * The manifest of the files a packaged Tars keeps outside its archive (the Audit's H2 on #591). The asar integrity fuse
 * checks app.asar only; what must stay on disk (asarUnpack: the shell hooks every CLI runs, electron/resources,
 * better-sqlite3 and node-pty; what electron-builder's smart unpack takes out, every package holding a native binary;
 * extraResources: the MCP bundles, the state mod) is hashed here, after packing, from what was actually packed:
 * Resources/unpacked-manifest.json, every file with its SHA256.
 *
 * Anchored where the archive's own check is: on macOS the manifest's SHA256 goes into Info.plist
 * (TarsUnpackedManifestSHA256), beside ElectronAsarIntegrity, before signing, so the signature seals both and a changed
 * manifest no longer matches. On Windows and Linux nothing seals either (SECURITY.md says so). A packaged build checks
 * the anchor, the manifest and every file before its first window (electron/core/packaged-integrity.ts), and the
 * release gate reads the anchor back (scripts/packaged-hardening.mjs).
 *
 * On macOS the manifest leaves out Mach-O files (the native modules, spawn-helper, the dylibs), told by their magic
 * bytes: the Developer ID signing rewrites each of them after afterPack (measured by the Audit on #864: re-signing
 * pty.node changes its SHA-256), so a hash taken here would never match a signed build. Their own signatures cover
 * them: the app's signature seals the nested code, and library validation checks each at load (allow-jit alone, so it
 * is on). On Windows and Linux they stay in the manifest; a Windows build signed later with Authenticode would rewrite
 * its .node and .dll files the same way, and would have to leave them out too (SECURITY.md says so).
 *
 * A first version wrote the manifest before packing, from the project's files; the first pack refused it, rightly:
 * electron-builder's smart unpack takes out every package with a native binary (here @img/sharp-*), decided from the
 * packed file set. Hashing what was packed cannot miss one. Its failures: __tests__/scripts/packaged-hardening.test.ts.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');

const MANIFEST = 'unpacked-manifest.json';
const ANCHOR_KEY = 'TarsUnpackedManifestSHA256';

function walk(dir, out, rel = '') {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, r);
    else if (e.isFile()) out.push([r, p]);
  }
}

/** What was packed outside the archive, keyed by its path in the resources folder: app.asar.unpacked/... and each
 * extraResources' "to". */
function packedFiles(resources, build, platform = process.platform) {
  const packed = new Map();
  const files = [];
  walk(path.join(resources, 'app.asar.unpacked'), files);
  for (const [rel, abs] of files) packed.set(`app.asar.unpacked/${rel}`, abs);
  for (const extra of build.extraResources || []) {
    const to = typeof extra === 'string' ? extra : (extra.to || extra.from);
    const dest = path.join(resources, ...to.split('/'));
    if (!fs.existsSync(dest)) continue;
    if (fs.statSync(dest).isDirectory()) {
      const inside = [];
      walk(dest, inside);
      for (const [rel, abs] of inside) packed.set(`${to}/${rel}`, abs);
    } else {
      packed.set(to, dest);
    }
  }
  if (platform === 'darwin' || platform === 'mas') {
    for (const [key, file] of [...packed]) if (isMachO(file)) packed.delete(key);
  }
  return packed;
}

const sha256 = (body) => createHash('sha256').update(body).digest('hex');

/** Mach-O, thin (32 or 64 bit, either byte order) or universal: what codesign signs in place. */
const MACHO = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', 'bebafeca']);
function isMachO(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4);
    return fs.readSync(fd, head, 0, 4, 0) === 4 && MACHO.has(head.toString('hex'));
  } finally {
    fs.closeSync(fd);
  }
}

/** The manifest's JSON, keys sorted, so the same files always give the same bytes. */
function manifestText(packed) {
  const files = {};
  for (const key of [...packed.keys()].sort()) files[key] = sha256(fs.readFileSync(packed.get(key)));
  return `${JSON.stringify({ version: 1, files }, null, 2)}\n`;
}

function resourcesDir(context) {
  if (context.electronPlatformName === 'darwin' || context.electronPlatformName === 'mas') {
    return path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  }
  return path.join(context.appOutDir, 'resources');
}

/** electron-builder's afterPack, before the fuses and the signature: writes the manifest, and on macOS its anchor. */
async function afterPack(context, run = execFileSync) {
  const resources = resourcesDir(context);
  const packed = packedFiles(resources, context.packager.config, context.electronPlatformName);
  const text = manifestText(packed);
  fs.writeFileSync(path.join(resources, MANIFEST), text);
  if (context.electronPlatformName === 'darwin' || context.electronPlatformName === 'mas') {
    run('plutil', ['-replace', ANCHOR_KEY, '-string', sha256(text), path.join(resources, '..', 'Info.plist')]);
  }
  console.log(`  • unpacked-manifest: ${packed.size} files outside the archive hashed into ${MANIFEST}`);
}

module.exports = { MANIFEST, ANCHOR_KEY, packedFiles, manifestText, resourcesDir, afterPack, sha256, isMachO };
