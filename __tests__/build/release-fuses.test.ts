import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { minimatch } from 'minimatch';

/**
 * The release build's Electron fuses and macOS entitlements: Tars's own signed binary runs only Tars's code (the
 * Audit's F1). It hardens every Tars.
 *
 * How it fails, written before the config:
 *  1. The build sets no fuses, so Electron's defaults ship: NODE_OPTIONS read, `--inspect` taken, no asar integrity,
 *     the app loadable from outside its archive.
 *  2. The NODE_OPTIONS fuse stays on: Tars reads `NODE_OPTIONS`.
 *  3. The inspect fuse stays on: Tars's main process takes `--inspect`.
 *  4. The asar integrity fuse, or the only-from-asar one, stays off: the app's code can be swapped beside its archive.
 *  5. The RunAsNode fuse is turned off while Tars still runs its own binary as Node (the MCP servers through
 *     utils/mcp-node.ts, services/mcp-shared.ts, services/heavy-slot-cli.ts, tars-slot): every MCP server would stop
 *     starting. It stays on, on purpose; library validation (7) narrows F1, on macOS.
 *  6. The app is packed without an asar archive while only-from-asar is on: it would not start at all.
 *  7. The entitlements keep `com.apple.security.cs.disable-library-validation`: a run-as-node Tars then loads native
 *     code signed by anyone.
 *  8. A native module Tars does not know ships (only better-sqlite3 and node-pty are signed and loaded by Tars), or a
 *     foreign-function interface package is among the production dependencies: either would let a run-as-node Tars
 *     reach the system by another way than its own two modules.
 *
 *  9. An unsigned test build (electron:pack, never signed) is killed at its start on Apple Silicon: setting the fuses
 *     changes bytes of the Electron binary after its ad-hoc linker signature, and only a release identity signs it
 *     again. Found by the PR's measurement (exit 137, "code has no resources but signature indicates they must be
 *     present"), and written here before its fix: the fuses re-sign ad hoc (`resetAdHocDarwinSignature`), which a
 *     release build's own signing then replaces.
 * 10. A production package that carries prebuilt native code with no install script ships, which case 8 cannot see:
 *     `files` packs `node_modules/**`, so only electron-builder's pruning and the `files` negations keep one out. Found
 *     by listing the packed app's binaries (the Audit's re-read of PR 0): next's optional `@next/swc-*` and
 *     `@img/sharp-*` (a .node each and libvips's .dylib) were inside, the existing `!node_modules/@next/swc*` matching
 *     the folder's name and nothing in it. Every such package installed here must be excluded by a negation that
 *     matches the files inside it. `scripts/check-release-fuses.mjs` lists the packed app's own binaries as the proof.
 *     And sharp's own JavaScript (`node_modules/sharp`, next's optional dependency, the loader of those binaries) ships
 *     in the asar while nothing Tars runs imports it (QA's pack-2 on #729): a package nothing in `electron/` requires
 *     is kept out too.
 *
 * The packed app's fuses are read back from the binary itself, and NODE_OPTIONS and --inspect probed on it, by the
 * measurement in the PR (scripts/check-release-fuses.mjs); this file holds the build's own config to them.
 */

const root = path.resolve(__dirname, '../..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  build: { asar?: boolean; files: string[]; electronFuses?: Record<string, boolean>; mac: { entitlements: string; entitlementsInherit?: string } };
};
const fuses = pkg.build.electronFuses ?? {};

describe('the release build\'s fuses', () => {
  it('1 to 4. NODE_OPTIONS and --inspect off; the app only from its archive, checked', () => {
    expect(pkg.build.electronFuses, '1: the build sets fuses').toBeTruthy();
    expect(fuses.enableNodeOptionsEnvironmentVariable, '2: NODE_OPTIONS').toBe(false);
    expect(fuses.enableNodeCliInspectArguments, '3: --inspect').toBe(false);
    expect(fuses.enableEmbeddedAsarIntegrityValidation, '4: asar integrity').toBe(true);
    expect(fuses.onlyLoadAppFromAsar, '4: only from the archive').toBe(true);
  });

  it('5. RunAsNode stays on while Tars runs its own binary as Node', () => {
    const usesRunAsNode = ['electron/utils/mcp-node.ts', 'electron/services/mcp-shared.ts', 'electron/services/heavy-slot-cli.ts']
      .some(f => fs.readFileSync(path.join(root, f), 'utf8').includes('ELECTRON_RUN_AS_NODE'));
    expect(usesRunAsNode).toBe(true);
    expect(fuses.runAsNode).toBe(true);
  });

  it('6. the app is packed in an asar archive', () => {
    expect(pkg.build.asar).not.toBe(false);
  });

  it('9. an unsigned test build still starts on Apple Silicon: the fuses re-sign it ad hoc', () => {
    expect(fuses.resetAdHocDarwinSignature).toBe(true);
  });
});

describe('the macOS entitlements', () => {
  it('7. library validation is not disabled, for the app or what it starts', () => {
    for (const file of new Set([pkg.build.mac.entitlements, pkg.build.mac.entitlementsInherit].filter(Boolean) as string[])) {
      const xml = fs.readFileSync(path.join(root, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
      expect(xml, file).not.toContain('com.apple.security.cs.disable-library-validation');
    }
  });
});

describe('the native code Tars ships', () => {
  it('8. only better-sqlite3 and node-pty, and no foreign-function interface', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { dev?: boolean; devOptional?: boolean; hasInstallScript?: boolean }>;
    };
    const shipped = Object.entries(lock.packages).filter(([k, v]) => k && !v.dev && !v.devOptional);
    const native = shipped.filter(([, v]) => v.hasInstallScript).map(([k]) => k.replace(/^.*node_modules\//, '')).sort();
    expect(native).toEqual(['better-sqlite3', 'node-pty']);
    const ffi = shipped.map(([k]) => k.replace(/^.*node_modules\//, '')).filter(n => /(^|[/-])(ffi|koffi|ref-napi)([/-]|$)/i.test(n));
    expect(ffi).toEqual([]);
  });

  it('10. a production package with prebuilt native code is kept out of the package by a negation of build.files', () => {
    // What electron-builder packs: the tree of package.json's dependencies, each package's dependencies and optional
    // dependencies followed as Node resolves them. Not the lock's dev flags: it marks @img/sharp-* dev, and they shipped.
    const shipped = new Set<string>();
    const resolveFrom = (dir: string, name: string): string | undefined => {
      for (let d = dir; ; d = path.dirname(d)) {
        const p = path.join(d, 'node_modules', name);
        if (fs.existsSync(path.join(p, 'package.json'))) return p;
        if (d === root || d === path.dirname(d)) return undefined;
      }
    };
    const walk = (dir: string, deps: Record<string, string> | undefined) => {
      for (const name of Object.keys(deps ?? {})) {
        const p = resolveFrom(dir, name);
        if (!p || shipped.has(p)) continue;
        shipped.add(p);
        const m = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
        walk(p, { ...m.dependencies, ...m.optionalDependencies });
      }
    };
    const top = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
    walk(root, { ...top.dependencies, ...top.optionalDependencies });
    const nativeFile = /\.(node|dylib|so(\.\d+)*|dll)$/;
    const hasNative = (dir: string): string | undefined => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue;
        const p = path.join(dir, e.name);
        if (e.isFile() && nativeFile.test(e.name)) return p;
        if (e.isDirectory() && e.name !== 'node_modules') { const f = hasNative(p); if (f) return f; }
      }
      return undefined;
    };
    const negations = pkg.build.files.filter(f => f.startsWith('!')).map(f => f.slice(1));
    const notExcluded = [...shipped]
      .map(p => ({ k: path.relative(root, p).split(path.sep).join('/'), file: hasNative(p) }))
      .filter((x): x is { k: string; file: string } => !!x.file)
      .filter(({ k }) => !['node_modules/better-sqlite3', 'node_modules/node-pty'].includes(k))
      .filter(({ file }) => !negations.some(n => minimatch(path.relative(root, file).split(path.sep).join('/'), n)))
      .map(({ k }) => k)
      .sort();
    expect(notExcluded).toEqual([]);
  });

  it('10. sharp, the loader of the binaries kept out, ships only if something in electron/ requires it', () => {
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && e.name !== 'dist' && e.name !== 'node_modules') walk(p);
        else if (e.isFile() && /\.(ts|js|mjs|cjs)$/.test(e.name)) sources.push(fs.readFileSync(p, 'utf8'));
      }
    };
    walk(path.join(root, 'electron'));
    const requiresSharp = sources.some(s => /(require\(|import\(|from )\s*['"]sharp['"]/.test(s));
    const negations = pkg.build.files.filter(f => f.startsWith('!')).map(f => f.slice(1));
    const keptOut = negations.some(n => minimatch('node_modules/sharp/lib/index.js', n) && minimatch('node_modules/sharp/package.json', n));
    expect({ requiresSharp, keptOut }).toEqual({ requiresSharp: false, keptOut: true });
  });
});
