import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error: an .mjs script of the repo, no types
import { nativeBinaries } from '../../scripts/native-binaries.mjs';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const asar = require('@electron/asar') as { createPackage: (src: string, dest: string) => Promise<void> };

/**
 * The fuse check knows the packaged app's native code whole (the Audit's I-2 on #729): by its first bytes, not its
 * name. node-pty's spawn-helper has no extension, and neither would another package's prebuilt tool.
 *
 * How it fails, written before the code:
 *  1. An executable with no extension, in a package other than the two Tars loads, is not seen (a Mach-O here).
 *  2. node-pty's spawn-helper, an extensionless Mach-O, is counted under another name than node-pty.
 *  3. An ELF or a PE (Linux's and Windows's native code) with no native extension is not seen, inside the asar or
 *     unpacked beside it.
 *  4. A universal (fat) Mach-O is not seen, or a Java class file, which starts with the same four bytes, is taken for one.
 *  5. A script, a JSON file or a text file is taken for native code, by its name or its contents.
 *  6. A native binary in a package nested under another one is counted under the outer package.
 *  7. A native binary elsewhere in the resources folder (the extraResources: mods/tars-state, the mcp-* bundles) is not
 *     seen: only the asar and its unpacked folder were walked (the Audit's I-7). Named by its path from there.
 */

const MACHO_64 = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]);
const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
const PE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(62)]);
const FAT_MACHO = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02]);
const JAVA_CLASS = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x34]);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'native-binaries-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** A fake .app: `unpacked` files beside the asar, `packed` files inside it, `resources` files elsewhere in Resources. */
async function app(name: string, files: { unpacked?: Record<string, Buffer | string>; packed?: Record<string, Buffer | string>; resources?: Record<string, Buffer | string> }): Promise<string> {
  const root = path.join(scratch, `${name}.app`);
  const resources = path.join(root, 'Contents', 'Resources');
  const write = (base: string, all: Record<string, Buffer | string>) => {
    for (const [rel, data] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
      fs.writeFileSync(path.join(base, rel), data, { mode: 0o755 });
    }
  };
  const src = path.join(scratch, `${name}-src`);
  write(src, { 'package.json': '{"name":"t"}', ...(files.packed ?? {}) });
  fs.mkdirSync(resources, { recursive: true });
  await asar.createPackage(src, path.join(resources, 'app.asar'));
  write(path.join(resources, 'app.asar.unpacked'), files.unpacked ?? {});
  write(resources, files.resources ?? {});
  return root;
}

const allowed = {
  'node_modules/better-sqlite3/build/Release/better_sqlite3.node': MACHO_64,
  'node_modules/node-pty/build/Release/pty.node': MACHO_64,
};

describe('the native code a packaged Tars carries, by its first bytes', () => {
  it('1. an extensionless Mach-O in another package is seen', async () => {
    const a = await app('one', { unpacked: { ...allowed, 'node_modules/some-tool/bin/tool': MACHO_64 } });
    expect(nativeBinaries(a)).toEqual(['better-sqlite3', 'node-pty', 'some-tool']);
  });

  it('2. node-pty\'s spawn-helper is node-pty\'s', async () => {
    const a = await app('two', { unpacked: { ...allowed, 'node_modules/node-pty/build/Release/spawn-helper': MACHO_64 } });
    expect(nativeBinaries(a)).toEqual(['better-sqlite3', 'node-pty']);
  });

  it('3. an ELF inside the asar and a PE beside it, with no native extension, are seen', async () => {
    const a = await app('three', { packed: { 'node_modules/elf-pkg/prebuilt/run': ELF }, unpacked: { ...allowed, 'node_modules/pe-pkg/bin/run.bin': PE } });
    expect(nativeBinaries(a)).toEqual(['better-sqlite3', 'elf-pkg', 'node-pty', 'pe-pkg']);
  });

  it('4. a fat Mach-O is seen, a Java class is not', async () => {
    const a = await app('four', { unpacked: { ...allowed, 'node_modules/fat-pkg/tool': FAT_MACHO, 'node_modules/java-pkg/A.class': JAVA_CLASS } });
    expect(nativeBinaries(a)).toEqual(['better-sqlite3', 'fat-pkg', 'node-pty']);
  });

  it('5. scripts, JSON and text are not native code, whatever they are named', async () => {
    const a = await app('five', {
      packed: { 'node_modules/js-pkg/index.js': 'module.exports = 1', 'node_modules/js-pkg/fake.node': 'not a binary' },
      unpacked: { ...allowed, 'node_modules/sh-pkg/run': '#!/bin/sh\necho hi\n', 'node_modules/json-pkg/data.json': '{}' },
    });
    expect(nativeBinaries(a)).toEqual(['better-sqlite3', 'node-pty']);
  });

  it('7. a native binary elsewhere in the resources is seen, by its path; icons, strings and bundles are not', async () => {
    const a = await app('seven', {
      unpacked: { ...allowed },
      resources: {
        'mcp-x/dist/tool': MACHO_64,
        'mcp-x/dist/bundle.js': 'module.exports = 1',
        'mods/tars-state/index.mjs': 'export {}',
        'en.lproj/locale.pak': 'not native',
        'icon.icns': Buffer.from('icns'),
      },
    });
    expect(nativeBinaries(a)).toEqual(['better-sqlite3', 'mcp-x/dist/tool', 'node-pty']);
  });

  it('6. a native binary in a nested package is that package\'s', async () => {
    const a = await app('six', { unpacked: { ...allowed, 'node_modules/outer/node_modules/inner/build/inner.node': MACHO_64 } });
    expect(nativeBinaries(a)).toEqual(['better-sqlite3', 'inner', 'node-pty']);
  });
});
