import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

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
 *
 * The packed app's fuses are read back from the binary itself, and NODE_OPTIONS and --inspect probed on it, by the
 * measurement in the PR (scripts/check-release-fuses.mjs); this file holds the build's own config to them.
 */

const root = path.resolve(__dirname, '../..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  build: { asar?: boolean; electronFuses?: Record<string, boolean>; mac: { entitlements: string; entitlementsInherit?: string } };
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
});
