/**
 * Imported first by main.ts, before any other module: a packaged release started with one of Chromium's remote
 * debugging switches, or with a switch that weakens its secret store, quits at once. No Electron fuse covers them:
 * DevTools served on the first run code in Tars's windows, and the second weakens what Tars seals its secrets with.
 * Read through Chromium's own parser (`app.commandLine.hasSwitch`), which sees `--x`, `-x` and, on Windows, `/x` alike.
 * process.exit, as core/sandbox-guard.ts: app.exit returns, and the imports after this one would run.
 *
 * Two builds differ, each by a mark in the package.json inside its asar, written when it is built (core/sandbox-build.ts)
 * and never carried by a release:
 * - a development run is not packaged, and a test build (`npm run electron:pack`, `tarsSandbox: true`) is driven by
 *   Playwright with the debugging switches: nothing is refused;
 * - the fuse check's build (`tarsFuseCheck: true`, OPERATIONS.md) is a release's config under another name, started by
 *   scripts/check-release-fuses.mjs with --use-mock-keychain so that it reaches no login keychain: that switch alone is
 *   allowed there.
 */
import { app } from 'electron';
import { isFuseCheckBuild, isSandboxBuild } from './sandbox-build';

export const DEBUGGING_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address'] as const;
const WEAKENING_SWITCHES = ['use-mock-keychain'] as const;

/** The switch a packaged release was started with that it refuses, if any; undefined for a development run or a test build. */
export function refusedSwitch(o: { packaged: boolean; sandbox: boolean; fuseCheck: boolean; hasSwitch: (name: string) => boolean }): string | undefined {
  if (!o.packaged || o.sandbox) return undefined;
  const refused: readonly string[] = o.fuseCheck ? DEBUGGING_SWITCHES : [...DEBUGGING_SWITCHES, ...WEAKENING_SWITCHES];
  return refused.find(s => o.hasSwitch(s));
}

const refused = refusedSwitch({
  packaged: app.isPackaged,
  sandbox: app.isPackaged && isSandboxBuild(app.getAppPath()),
  fuseCheck: app.isPackaged && isFuseCheckBuild(app.getAppPath()),
  hasSwitch: name => app.commandLine.hasSwitch(name),
});
if (refused) {
  console.error(`[tars] started with --${refused}: a release of Tars does not take it, and quits`);
  process.exit(1);
}
