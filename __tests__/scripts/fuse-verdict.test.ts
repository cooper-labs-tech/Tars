import { describe, it, expect } from 'vitest';
// @ts-expect-error: an .mjs script of the repo, no types
import { verdict } from '../../scripts/fuse-verdict.mjs';

/**
 * What scripts/check-release-fuses.mjs concludes from its probes (scripts/fuse-verdict.mjs), by the build it was run on.
 *
 * A packaged Tars reaches no login keychain during the check: an app is only started with `--use-mock-keychain`. A
 * release refuses that switch and quits (core/debugging-guard.ts), so on a build without the fuse check's mark only
 * the probes that need no running app are made, and the main process's `--inspect` port is left to the owner's signed
 * build. The fuse check's build (`tarsFuseCheck`, a release's config under another name) allows that switch alone, so
 * every probe runs there.
 *
 * How it fails, written before the code:
 *  1. The main process's `--inspect` probe passes as "port shut" while the app had already quit (the Audit's I-6).
 *  2. On the fuse check's build, DevTools answer, or the app was not refused (it went on running) under
 *     `--remote-debugging-port`.
 *  3. On a build without the mark, the weakening switch is not refused (the app goes on running).
 *  4. On a build without the mark, the `--inspect` probe is counted as passed, or as failed, instead of left to the
 *     signed build and said.
 *  5. A test build (`tarsSandbox`) passes the check, which is for a release's config.
 *  6. The witness, stock Electron, does not show what a probe looks for, and the check still passes.
 *  7. The fuses, run as Node, NODE_OPTIONS, SIGUSR1 or the native code are wrong, and the check still passes.
 *  9. The proxy's binary (the CLIProxyAPI plan's PR 1, `extraResources` to `cliproxy/`) is refused at its own path, or
 *     allowed anywhere else, or another native file in its folder is allowed; or a build without it fails, as if it
 *     were required like better-sqlite3 and node-pty.
 *  8. A refusal is judged by its exit code alone: an exit 1 from another early exit (the sandbox guard, say) passes as
 *     the refusal probed. The guard's own line, "[tars] started with --<switch>", must name the switch probed (the
 *     Audit's I-8 on #735).
 */

const fuses = { RunAsNode: 'on', EnableNodeOptionsEnvironmentVariable: 'off', EnableNodeCliInspectArguments: 'off', EnableEmbeddedAsarIntegrityValidation: 'on', OnlyLoadAppFromAsar: 'on' };
const asNode = { runAsNode: true, nodeOptionsRan: false, sigusr1InspectorAsTarsRunsIt: false };
const witness = { runAsNode: true, nodeOptionsRan: true, sigusr1InspectorWithoutFlag: true, remoteDebugging: { answered: true, exit: 'running' }, mainInspector: { opened: true, stillRunning: true }, weakening: { exit: 'running', stillRunning: true } };
const native = ['better-sqlite3', 'node-pty'];

const fuseCheckBuild = () => ({
  mark: 'fuseCheck',
  tars: { fuses: { ...fuses }, nativePackages: [...native], probes: { ...asNode, remoteDebugging: { answered: false, exit: 1, refused: 'remote-debugging-port' }, mainInspector: { opened: false, stillRunning: true }, weakening: { exit: 'running', stillRunning: true, refused: null } } },
  witness: structuredClone(witness),
});
const releaseBuild = () => ({
  mark: 'none',
  tars: { fuses: { ...fuses }, nativePackages: [...native], probes: { ...asNode, remoteDebugging: { answered: false, exit: 1, refused: 'remote-debugging-port' }, mainInspector: null, weakening: { exit: 1, stillRunning: false, refused: 'use-mock-keychain' } } },
  witness: structuredClone(witness),
});

describe('the fuse check\'s verdict', () => {
  it('a good fuse check build and a good release pass, the release leaving the --inspect port to the signed build', () => {
    expect(verdict(fuseCheckBuild())).toEqual({ failures: [], leftToSignedBuild: [] });
    const r = verdict(releaseBuild());
    expect(r.failures).toEqual([]);
    expect(r.leftToSignedBuild).toHaveLength(1);
    expect(r.leftToSignedBuild[0]).toMatch(/--inspect/);
  });

  it('1. an app that quit before the --inspect window ended fails, port shut or not', () => {
    const r = fuseCheckBuild();
    r.tars.probes.mainInspector = { opened: false, stillRunning: false };
    expect(verdict(r).failures.join('\n')).toMatch(/quit/);
  });

  it('2. on the fuse check\'s build, DevTools answering, or the app not refused, fails', () => {
    const answered = fuseCheckBuild();
    answered.tars.probes.remoteDebugging = { answered: true, exit: 'running' };
    expect(verdict(answered).failures).not.toEqual([]);
    const notRefused = fuseCheckBuild();
    notRefused.tars.probes.remoteDebugging = { answered: false, exit: 'running' };
    expect(verdict(notRefused).failures).not.toEqual([]);
  });

  it('8. on the fuse check\'s build, an exit 1 that does not name --remote-debugging-port fails', () => {
    for (const refused of [null, 'use-mock-keychain', 'sandbox']) {
      const r = fuseCheckBuild();
      r.tars.probes.remoteDebugging = { answered: false, exit: 1, refused };
      expect(verdict(r).failures.join('\n'), String(refused)).toMatch(/remote-debugging-port/);
    }
  });

  it('8. on a release, an exit 1 that does not name --use-mock-keychain fails', () => {
    for (const refused of [null, 'remote-debugging-port']) {
      const r = releaseBuild();
      r.tars.probes.weakening = { exit: 1, stillRunning: false, refused };
      expect(verdict(r).failures.join('\n'), String(refused)).toMatch(/use-mock-keychain/);
    }
  });

  it('9. the proxy\'s binary passes at its exact path only, and is not required', () => {
    for (const at of ['cliproxy/cli-proxy-api', 'cliproxy/cli-proxy-api.exe']) {
      const r = fuseCheckBuild();
      r.tars.nativePackages.push(at);
      expect(verdict(r).failures, at).toEqual([]);
    }
    for (const at of ['cliproxy/bin/cli-proxy-api', 'elsewhere/cli-proxy-api', 'cliproxy/another-tool', 'app.asar.unpacked/cliproxy/cli-proxy-api']) {
      const r = fuseCheckBuild();
      r.tars.nativePackages.push(at);
      expect(verdict(r).failures.join('\n'), at).toMatch(/native code Tars does not load/);
    }
    expect(verdict(fuseCheckBuild()).failures).toEqual([]);
  });

  it('3. on a release, the weakening switch not refused fails', () => {
    const r = releaseBuild();
    r.tars.probes.weakening = { exit: 'running', stillRunning: true };
    expect(verdict(r).failures).not.toEqual([]);
  });

  it('4. on a release, an --inspect result is neither a pass nor a failure: the probe is not made there', () => {
    const r = releaseBuild();
    expect(verdict(r).failures).toEqual([]);
    expect(verdict(r).leftToSignedBuild).toHaveLength(1);
  });

  it('5. a test build fails the check', () => {
    const r = fuseCheckBuild();
    r.mark = 'sandbox';
    expect(verdict(r).failures).not.toEqual([]);
  });

  it.each([
    ['remote debugging', (w: typeof witness) => { w.remoteDebugging.answered = false; }],
    ['the main inspector', (w: typeof witness) => { w.mainInspector.opened = false; }],
    ['the weakening switch', (w: typeof witness) => { w.weakening.stillRunning = false; }],
    ['NODE_OPTIONS', (w: typeof witness) => { w.nodeOptionsRan = false; }],
    ['SIGUSR1', (w: typeof witness) => { w.sigusr1InspectorWithoutFlag = false; }],
  ])('6. a witness that does not bite on %s fails', (_name, spoil) => {
    const r = fuseCheckBuild();
    spoil(r.witness);
    expect(verdict(r).failures.join('\n')).toMatch(/witness/);
  });

  it.each([
    ['a fuse', (r: ReturnType<typeof fuseCheckBuild>) => { r.tars.fuses.EnableNodeOptionsEnvironmentVariable = 'on'; }],
    ['run as Node', (r: ReturnType<typeof fuseCheckBuild>) => { r.tars.probes.runAsNode = false; }],
    ['NODE_OPTIONS', (r: ReturnType<typeof fuseCheckBuild>) => { r.tars.probes.nodeOptionsRan = true; }],
    ['SIGUSR1', (r: ReturnType<typeof fuseCheckBuild>) => { r.tars.probes.sigusr1InspectorAsTarsRunsIt = true; }],
    ['a foreign native package', (r: ReturnType<typeof fuseCheckBuild>) => { r.tars.nativePackages.push('some-tool'); }],
    ['a missing native package', (r: ReturnType<typeof fuseCheckBuild>) => { r.tars.nativePackages = ['node-pty']; }],
  ])('7. %s wrong fails', (_name, spoil) => {
    const r = fuseCheckBuild();
    spoil(r);
    expect(verdict(r).failures).not.toEqual([]);
  });
});
