/**
 * Imported first by main.ts, before any other module: a packaged release started with one of Chromium's remote
 * debugging switches quits at once. No Electron fuse covers them, and DevTools served on them run code in Tars's
 * windows. Read through Chromium's own parser (`app.commandLine.hasSwitch`), which sees `--x`, `-x` and, on Windows,
 * `/x` alike. process.exit, as core/sandbox-guard.ts: app.exit returns, and the imports after this one would run.
 *
 * A development run is not packaged, and a test build (`npm run electron:pack`) carries `tarsSandbox: true` in the
 * package.json inside its checked asar, written when it is built (core/sandbox-build.ts): Playwright drives both with
 * these switches. A release never carries that mark.
 */
import { app } from 'electron';
import { isSandboxBuild } from './sandbox-build';

export const DEBUGGING_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address'] as const;

/** The switch a packaged release was started with, if any; undefined for a development run or a test build. */
export function debuggingRefusal(o: { packaged: boolean; sandbox: boolean; hasSwitch: (name: string) => boolean }): string | undefined {
  if (!o.packaged || o.sandbox) return undefined;
  return DEBUGGING_SWITCHES.find(s => o.hasSwitch(s));
}

const refused = debuggingRefusal({
  packaged: app.isPackaged,
  sandbox: app.isPackaged && isSandboxBuild(app.getAppPath()),
  hasSwitch: name => app.commandLine.hasSwitch(name),
});
if (refused) {
  console.error(`[tars] started with --${refused}: a release of Tars does not serve remote debugging, and quits`);
  process.exit(1);
}
