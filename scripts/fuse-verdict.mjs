/**
 * What scripts/check-release-fuses.mjs concludes from its probes, by the build it ran on (`mark`):
 * - 'fuseCheck': the fuse check's build, a release's config under another name, which allows --use-mock-keychain
 *   alone: every probe was made;
 * - 'none': a release, which refuses that switch: no app was started but to see it refused, and the main process's
 *   --inspect port is left to the owner's signed build (a running release could reach the login keychain);
 * - 'sandbox': a test build, which the check is not for.
 * Returns the failures, and what is left to the signed build.
 */
import { ALLOWED_NATIVE, ALLOWED_NATIVE_PATHS } from './native-binaries.mjs';

const WANT = { RunAsNode: 'on', EnableNodeOptionsEnvironmentVariable: 'off', EnableNodeCliInspectArguments: 'off', EnableEmbeddedAsarIntegrityValidation: 'on', OnlyLoadAppFromAsar: 'on' };

export function verdict({ mark, tars, witness }) {
  const failures = [];
  const leftToSignedBuild = [];
  const p = tars.probes;
  for (const [k, v] of Object.entries(WANT)) if (tars.fuses[k] !== v) failures.push(`fuse ${k} is ${tars.fuses[k]}, want ${v}`);
  if (!p.runAsNode) failures.push('Tars no longer runs as Node: its MCP servers would not start');
  if (p.nodeOptionsRan) failures.push('NODE_OPTIONS --require ran a script inside Tars');
  if (p.sigusr1InspectorAsTarsRunsIt !== false) failures.push('SIGUSR1 opened an inspector on Tars run as Node as Tars runs its MCP servers');
  const foreign = tars.nativePackages.filter(x => !ALLOWED_NATIVE.includes(x) && !ALLOWED_NATIVE_PATHS.includes(x));
  if (foreign.length) failures.push(`native code Tars does not load ships: ${foreign.join(', ')}`);
  for (const x of ALLOWED_NATIVE) if (!tars.nativePackages.includes(x)) failures.push(`${x} is missing from the native code: ${tars.nativePackages.join(', ')}`);

  if (mark === 'sandbox') failures.push('a test build (tarsSandbox): run the check on a release\'s config, the fuse check\'s build or a release');
  if (p.remoteDebugging?.answered) failures.push('--remote-debugging-port served DevTools on Tars');
  if (mark === 'fuseCheck') {
    // Refused means the guard's own line names this switch: another early exit 1 (the sandbox guard) proves nothing.
    if (p.remoteDebugging?.exit !== 1 || p.remoteDebugging?.refused !== 'remote-debugging-port') failures.push(`--remote-debugging-port was not refused by the guard (the app ended ${p.remoteDebugging?.exit}, the guard named ${p.remoteDebugging?.refused ?? 'no switch'})`);
    if (!p.mainInspector) failures.push('the main process\'s --inspect probe was not made');
    else {
      if (p.mainInspector.opened) failures.push('--inspect opened an inspector on Tars\'s main process');
      if (!p.mainInspector.stillRunning) failures.push('the app quit before the --inspect window ended: a shut port proves nothing then');
    }
    if (!p.weakening?.stillRunning) failures.push('the fuse check\'s build did not run with --use-mock-keychain, which it allows');
  }
  if (mark === 'none') {
    if (p.weakening?.exit !== 1 || p.weakening?.refused !== 'use-mock-keychain') failures.push(`a release did not refuse --use-mock-keychain by the guard (the app ended ${p.weakening?.exit}, the guard named ${p.weakening?.refused ?? 'no switch'})`);
    leftToSignedBuild.push('the main process\'s --inspect port: a running release could reach the login keychain, so it is measured on the owner\'s signed build');
  }

  const bites = {
    'run as Node': witness.runAsNode,
    'NODE_OPTIONS': witness.nodeOptionsRan,
    'SIGUSR1': witness.sigusr1InspectorWithoutFlag,
    'remote debugging': witness.remoteDebugging?.answered,
    'the main inspector': witness.mainInspector?.opened,
    'the weakening switch': witness.weakening?.stillRunning,
  };
  const blunt = Object.entries(bites).filter(([, v]) => !v).map(([k]) => k);
  if (blunt.length) failures.push(`the witness did not bite on ${blunt.join(', ')}`);
  return { failures, leftToSignedBuild };
}
