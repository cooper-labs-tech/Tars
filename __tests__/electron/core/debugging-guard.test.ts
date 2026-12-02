import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A packaged Tars refuses Chromium's remote debugging (the Audit's M1 on #729), and a switch that weakens its secret
 * store (the Audit's I-5).
 *
 * No Electron fuse covers `--remote-debugging-port`, `--remote-debugging-pipe` or `--remote-debugging-address`. A Tars
 * started with one serves DevTools, which runs code in its windows. `--use-mock-keychain` weakens the store Tars seals
 * its secrets with. So a packaged release quits at once when its command line carries one, before any other module
 * loads. Read through Chromium's own parser (`app.commandLine.hasSwitch`), which sees `--x`, `-x` and, on Windows, `/x`
 * alike.
 *
 * Two builds differ from a release, each fixed when it is built, by a mark in the package.json inside its asar
 * (core/sandbox-build.ts), which a release never carries, and nothing a running Tars reads from its environment, its
 * arguments or a file of its own:
 * - a test build (`npm run electron:pack`, "Tars Sandbox", `tarsSandbox: true`) is driven by Playwright, which starts an
 *   executable with `--inspect=0 --remote-debugging-port=0`: nothing is refused;
 * - the fuse check's build (OPERATIONS.md, "Tars Fuse Check", `tarsFuseCheck: true`), a release's config under another
 *   name: `--use-mock-keychain` alone is allowed, so `scripts/check-release-fuses.mjs` can start it without reaching
 *   the login keychain; the debugging switches stay refused.
 *
 * How it fails, written before the code:
 *  1. A packaged release started with any of the three debugging switches goes on starting.
 *  2. A development run (not packaged: `npm run dev`, the E2E suite's own Electron) is refused: Playwright drives it
 *     with those switches.
 *  3. A test build is refused: the packed E2E could no longer start it.
 *  4. A packaged release with none of them is refused.
 *  5. main.ts loads something before the guard, so the refusal comes after code has run.
 *  6. electron:pack builds the test build without the inspect fuse Playwright needs, or the release build (electron:build,
 *     `npm run release`) turns it on.
 *  7. A packaged release started with `--use-mock-keychain` goes on starting (I-5).
 *  8. The fuse check's build allows a debugging switch, or refuses `--use-mock-keychain`.
 *  9. A build script of the repository, or the build config every build starts from (`build.extraMetadata`), writes the
 *     fuse check's mark into a test build or a release (the Audit's I-9 on #735).
 * 10. (Added by QA after the code, at #729's gate: a mutant adding it to electron:build passed 1 to 6.) The release
 *     build carries the test build's mark, `tarsSandbox`: every release would then be exempt from the guard, and
 *     scripts/release.mjs never runs scripts/check-release-fuses.mjs on what it builds.
 */

vi.mock('electron', () => ({ app: { isPackaged: false, commandLine: { hasSwitch: () => false }, getAppPath: () => '/nowhere' } }));

import { refusedSwitch, DEBUGGING_SWITCHES } from '../../../electron/core/debugging-guard';

const only = (name: string) => (s: string) => s === name;
const none = () => false;
const release = { packaged: true, sandbox: false, fuseCheck: false };

describe('a packaged Tars and the switches it refuses', () => {
  it.each(['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address'])('1. a release started with --%s is refused', s => {
    expect(refusedSwitch({ ...release, hasSwitch: only(s) })).toBe(s);
  });

  it('1. the three debugging switches are the ones checked', () => {
    expect([...DEBUGGING_SWITCHES].sort()).toEqual(['remote-debugging-address', 'remote-debugging-pipe', 'remote-debugging-port']);
  });

  it('2. a development run is not refused', () => {
    expect(refusedSwitch({ ...release, packaged: false, hasSwitch: only('remote-debugging-port') })).toBeUndefined();
    expect(refusedSwitch({ ...release, packaged: false, hasSwitch: only('use-mock-keychain') })).toBeUndefined();
  });

  it('3. a test build is not refused', () => {
    expect(refusedSwitch({ ...release, sandbox: true, hasSwitch: only('remote-debugging-port') })).toBeUndefined();
  });

  it('4. a release with none of them starts', () => {
    expect(refusedSwitch({ ...release, hasSwitch: none })).toBeUndefined();
  });

  it('7. a release started with --use-mock-keychain is refused', () => {
    expect(refusedSwitch({ ...release, hasSwitch: only('use-mock-keychain') })).toBe('use-mock-keychain');
  });

  it('8. the fuse check\'s build allows --use-mock-keychain and nothing else', () => {
    const fuseCheck = { ...release, fuseCheck: true };
    expect(refusedSwitch({ ...fuseCheck, hasSwitch: only('use-mock-keychain') })).toBeUndefined();
    for (const s of DEBUGGING_SWITCHES) expect(refusedSwitch({ ...fuseCheck, hasSwitch: only(s) })).toBe(s);
    expect(refusedSwitch({ ...fuseCheck, hasSwitch: n => n === 'use-mock-keychain' || n === 'remote-debugging-port' })).toBe('remote-debugging-port');
  });
});

describe('where the guard runs, and the builds\' marks', () => {
  const root = path.resolve(__dirname, '../../..');
  const scripts = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;

  it('5. it is main.ts\'s first import', () => {
    const main = fs.readFileSync(path.join(root, 'electron', 'main.ts'), 'utf8');
    const firstImport = main.split('\n').find(l => /^import\b/.test(l));
    expect(firstImport).toBe("import './core/debugging-guard';");
  });

  it('6. electron:pack turns the inspect fuse on for the test build, and electron:build does not', () => {
    expect(scripts['electron:pack']).toContain('-c.electronFuses.enableNodeCliInspectArguments=true');
    expect(scripts['electron:pack']).toContain('-c.extraMetadata.tarsSandbox=true');
    expect(scripts['electron:build']).not.toContain('enableNodeCliInspectArguments');
    expect(scripts.release ?? '').not.toContain('enableNodeCliInspectArguments');
  });

  it('9. no build script of the repository writes the fuse check\'s mark, nor the build config every build starts from', () => {
    for (const [name, command] of Object.entries(scripts)) expect(command, name).not.toContain('tarsFuseCheck');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { build?: { extraMetadata?: Record<string, unknown> } };
    expect(pkg.build?.extraMetadata?.tarsFuseCheck).toBeUndefined();
  });

  it('10. the release build never carries the test build\'s mark', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string>; build?: { extraMetadata?: Record<string, unknown> } };
    expect(pkg.scripts['electron:build']).not.toContain('tarsSandbox');
    expect(pkg.scripts.release ?? '').not.toContain('tarsSandbox');
    // Nor the build config every build starts from.
    expect(pkg.build?.extraMetadata?.tarsSandbox).toBeUndefined();
  });
});
