import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'crypto';
import { anchoredManifest, debuggingSwitch, unpackedProblems, enforcePackagedIntegrity } from '../../../electron/core/packaged-integrity';

/**
 * A packaged Tars runs only its own code (the Audit's H2 and H3 on #591, for the first signed release). Two checks
 * run before the first window of a packaged build:
 * - the debugging switches: started with --remote-debugging-port or --remote-debugging-pipe (a DevTools by another
 *   door) or --inspect (one for the main process, beside the fuse), it quits;
 * - what lives outside the archive: the archive check (the asar integrity fuse) covers app.asar only, so the files
 *   that must stay on disk (the shell hooks every CLI runs, electron/resources, the MCP bundles, the state mod, the
 *   native modules' packages) are hashed after packing into Resources/unpacked-manifest.json, whose own hash
 *   Info.plist carries on macOS (sealed by the signature, as ElectronAsarIntegrity is), and checked here.
 *
 * How it can fail, written before the code:
 * P1. A debugging switch gets through: with a value (`=9222`) or with its value as the next word, with one dash (Chromium
 *     takes both), in capitals, or on Windows with a slash; any `--inspect` form (`--inspect-brk`, `--inspect-port`).
 * P2. A word that is not a switch is taken for one: a deep link, a file named like a switch after `--`, or a switch
 *     whose name only starts like one (`--remote-debugging-portal` is not Chromium's).
 * P3. An unpacked file changed by one byte, missing, or replaced passes; or a manifest entry that climbs out of the
 *     resources folder (`../`, an absolute path) is read instead of refused.
 * P4. A packaged build with no manifest, or one it cannot read, starts anyway.
 * P6. On macOS, a manifest Info.plist does not name, or names with another hash, is trusted; or one that cannot be
 *     parsed. On Windows and Linux, where nothing seals it, the manifest is required all the same.
 * P5. A packaged build starts despite a problem, or shows nothing (the owner must read why it quit), or a development
 *     build is checked (it keeps --inspect for debugging, and has no manifest).
 */

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('P1. the debugging switches are found', () => {
  for (const argv of [
    ['--remote-debugging-port=9222'], ['--remote-debugging-port', '9222'], ['--remote-debugging-pipe'],
    ['-remote-debugging-port=0'], ['--REMOTE-DEBUGGING-PORT=1'], ['--inspect'], ['--inspect=0'], ['--inspect-brk'],
    ['--inspect-port=9229'], ['--inspect-brk=127.0.0.1:9229'], ['--debug'], ['--debug-brk'],
  ]) {
    it(argv.join(' '), () => {
      expect(debuggingSwitch(['/Applications/Tars.app/Contents/MacOS/Tars', ...argv], 'darwin')).not.toBeNull();
    });
  }
  it('on Windows, with a slash', () => {
    expect(debuggingSwitch(['C:\\Tars\\Tars.exe', '/remote-debugging-port=9222'], 'win32')).not.toBeNull();
  });
});

describe('P2. what is not a switch is not taken for one', () => {
  for (const argv of [
    ['tars://open?inspect=1'], ['--remote-debugging-portal'], ['--', '--inspect'], ['/remote-debugging-port=1'],
    ['--no-sandbox'], ['--user-data-dir=/tmp/x'],
  ]) {
    it(argv.join(' '), () => {
      expect(debuggingSwitch(['/Applications/Tars.app/Contents/MacOS/Tars', ...argv], 'darwin')).toBeNull();
    });
  }
});

describe('P3. the unpacked files are checked against the manifest', () => {
  const files: Record<string, string> = {
    'app.asar.unpacked/hooks/on-stop.sh': 'echo stop\n',
    'mcp-orchestrator/dist/bundle.js': 'console.log(1)\n',
  };
  const manifest = { version: 1, files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha(v)])) };
  const reader = (disk: Record<string, string>) => (p: string) => {
    const rel = p.replace(/^\/res\//, '');
    if (!(rel in disk)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return Buffer.from(disk[rel]);
  };
  it('all as built: nothing to say', () => {
    expect(unpackedProblems(manifest, '/res', reader(files))).toEqual([]);
  });
  it('one byte changed', () => {
    const p = unpackedProblems(manifest, '/res', reader({ ...files, 'app.asar.unpacked/hooks/on-stop.sh': 'echo stoq\n' }));
    expect(p).toEqual(['changed: app.asar.unpacked/hooks/on-stop.sh']);
  });
  it('missing', () => {
    const rest = Object.fromEntries(Object.entries(files).filter(([k]) => k !== 'mcp-orchestrator/dist/bundle.js'));
    expect(unpackedProblems(manifest, '/res', reader(rest))).toEqual(['missing: mcp-orchestrator/dist/bundle.js']);
  });
  it('an entry that climbs out is refused, never read', () => {
    const read = vi.fn(reader(files));
    for (const bad of ['../etc/passwd', '/etc/passwd', 'hooks/../../x', 'C:\\x']) {
      expect(unpackedProblems({ version: 1, files: { [bad]: 'a'.repeat(64) } }, '/res', read)).toEqual([`refused: ${bad}`]);
    }
    expect(read).not.toHaveBeenCalled();
  });
  it('P4. no manifest, or one of another shape', () => {
    expect(unpackedProblems(null, '/res', reader(files))).toEqual(['no manifest of the unpacked files']);
    expect(unpackedProblems({ version: 2, files: {} } as never, '/res', reader(files))).toEqual(['no manifest of the unpacked files']);
  });
});

describe('P5. before the first window', () => {
  const base = { platform: 'darwin' as NodeJS.Platform, resourcesPath: '/res', read: () => Buffer.from('') };
  it('a packaged build with a debugging switch quits, saying why', () => {
    const exit = vi.fn(); const showError = vi.fn();
    enforcePackagedIntegrity({ ...base, isPackaged: true, argv: ['Tars', '--inspect'], manifest: { version: 1, files: {} }, exit, showError });
    expect(exit).toHaveBeenCalledWith(1);
    expect(showError.mock.calls[0][1]).toMatch(/--inspect/);
  });
  it('a packaged build with a changed file quits, naming it', () => {
    const exit = vi.fn(); const showError = vi.fn();
    enforcePackagedIntegrity({
      ...base, isPackaged: true, argv: ['Tars'], exit, showError,
      manifest: { version: 1, files: { 'app.asar.unpacked/hooks/a.sh': sha('x') } }, read: () => Buffer.from('y'),
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(showError.mock.calls[0][1]).toContain('app.asar.unpacked/hooks/a.sh');
  });
  it('a packaged build as built starts', () => {
    const exit = vi.fn(); const showError = vi.fn();
    enforcePackagedIntegrity({ ...base, isPackaged: true, argv: ['Tars'], manifest: { version: 1, files: {} }, exit, showError });
    expect(exit).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });
  it('a development build is not checked', () => {
    const exit = vi.fn(); const showError = vi.fn();
    enforcePackagedIntegrity({ ...base, isPackaged: false, argv: ['electron', '--inspect'], manifest: null, exit, showError });
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('P6. the manifest\'s anchor', () => {
  const text = Buffer.from('{"version":1,"files":{}}\n');
  const anchor = sha(text.toString());
  const plistWith = (h: string) => Buffer.from(`<plist><dict><key>TarsUnpackedManifestSHA256</key><string>${h}</string></dict></plist>`);
  const reader = (files: Record<string, Buffer>) => (p: string) => {
    const hit = Object.keys(files).find((k) => p.endsWith(k));
    if (!hit) throw new Error('ENOENT');
    return files[hit];
  };
  it('macOS, named and matching: the manifest', () => {
    expect(anchoredManifest('darwin', '/App.app/Contents/Resources', reader({ 'unpacked-manifest.json': text, 'Info.plist': plistWith(anchor) })))
      .toEqual({ manifest: { version: 1, files: {} } });
  });
  it('macOS, not named, or another hash: refused', () => {
    expect(anchoredManifest('darwin', '/r', reader({ 'unpacked-manifest.json': text, 'Info.plist': Buffer.from('<plist/>') })).problem)
      .toBe('Info.plist names no manifest of the unpacked files');
    expect(anchoredManifest('darwin', '/r', reader({ 'unpacked-manifest.json': text, 'Info.plist': plistWith('d'.repeat(64)) })).problem)
      .toBe('the manifest of the unpacked files is not the one this build was signed with');
  });
  it('no manifest, or one that cannot be parsed', () => {
    expect(anchoredManifest('linux', '/r', reader({})).problem).toBe('no manifest of the unpacked files');
    expect(anchoredManifest('linux', '/r', reader({ 'unpacked-manifest.json': Buffer.from('{') })).problem).toBe('the manifest of the unpacked files cannot be read');
  });
  it('Windows and Linux: no anchor asked, the manifest required', () => {
    expect(anchoredManifest('win32', '/r', reader({ 'unpacked-manifest.json': text }))).toEqual({ manifest: { version: 1, files: {} } });
  });
  it('a problem with the manifest quits a packaged build, saying it', () => {
    const exit = vi.fn(); const showError = vi.fn();
    enforcePackagedIntegrity({ platform: 'darwin', resourcesPath: '/r', read: () => Buffer.from(''), isPackaged: true, argv: ['Tars'], manifest: null,
      manifestProblem: 'the manifest of the unpacked files is not the one this build was signed with', exit, showError });
    expect(exit).toHaveBeenCalledWith(1);
    expect(showError.mock.calls[0][1]).toContain('not the one this build was signed with');
  });
});
