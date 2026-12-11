import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';

/**
 * What turns each CLI's own updater off, for the runs Tars starts (2.0.8).
 *
 * Tars types tasks into its agents' terminals: text, then Enter. A CLI that draws an update screen at that moment
 * takes the task's Enter as its answer, and one that updates itself in the background installs into the user's
 * global prefix from an agent's terminal. On 2026-12-11 a key typed into codex's update screen installed a new codex
 * into the shared global prefix of nvm (reports/permissions-all-clis/AUDIT.md §4). So each CLI starts with its
 * updater off, by the switch it reads itself, for that run only: never written into the user's configuration, and
 * never the lockdown that also refuses an update the user types in that terminal (`claude update`, `opencode
 * upgrade`, `pi update`, `grok update` all still work). Tars updates the CLIs it updates once, on purpose
 * (services/cli-updater.ts).
 *
 * One line per CLI, read in its own source or docs (reports/cli-autoupdate/SOURCES.md):
 * - claude: DISABLE_AUTOUPDATER=1, "disable automatic background updates. Manual `claude update` still works"
 *   (code.claude.com/docs/en/env-vars). DISABLE_UPDATES would also refuse `claude update`.
 * - opencode: OPENCODE_DISABLE_AUTOUPDATE, read as "1" or "true" in any case, before the config's `autoupdate`
 *   (anomalyco/opencode v1.19.6 packages/core/src/flag/flag.ts:3-6, 23 and cli/upgrade.ts:23; 2.5.1
 *   packages/cli/src/services/updater.ts:608).
 * - pi: PI_SKIP_VERSION_CHECK, any non-empty value (earendil-works/pi packages/coding-agent/src/utils/
 *   version-check.ts:98). Not PI_OFFLINE, which also stops the model catalogue's refresh.
 * - grok: GROK_DISABLE_AUTOUPDATER, anything but "", 0, false, off or no, "suppress auto-updater for this process"
 *   (xai-org/grok-build crates/codegen/xai-grok-pager-bin/src/main.rs:545-548, 2626-2629).
 * - amp: AMP_SKIP_UPDATE_CHECK=1, which "overrides this setting and disables all update checks"
 *   (ampcode.com/docs/cli/settings, and the strings of its binary). Its settings file of Tars's says
 *   `amp.updates.mode: disabled` too (amp-provider.ts), but is skipped when the user's own cannot be read.
 * - gemini: no variable turns it off. Two settings do, general.enableAutoUpdateNotification (the check itself,
 *   ui/utils/updateCheck.ts:60) and general.enableAutoUpdate (the install, utils/handleAutoUpdate.ts:137-139), in a
 *   system settings file of Tars's that GEMINI_CLI_SYSTEM_SETTINGS_PATH names (config/settings.ts:124-127), which
 *   gemini applies over the user's and the project's (settings.ts:291-306). Below, geminiUpdatesOffEnv.
 * - qwen: general.enableAutoUpdate false, in the settings file of Tars's each agent runs with (services/qwen-code.ts).
 * - codex: `-c check_for_update_on_startup=false` on its command line (codex-provider.ts, #863).
 */
const UPDATES_OFF: Record<string, () => Record<string, string>> = {
  claude: () => ({ DISABLE_AUTOUPDATER: '1' }),
  opencode: () => ({ OPENCODE_DISABLE_AUTOUPDATE: '1' }),
  pi: () => ({ PI_SKIP_VERSION_CHECK: '1' }),
  grok: () => ({ GROK_DISABLE_AUTOUPDATER: '1' }),
  amp: () => ({ AMP_SKIP_UPDATE_CHECK: '1' }),
  gemini: () => geminiUpdatesOffEnv(),
};

/** The environment that turns off the updater of the CLI `binaryName` names, for one run; {} for another binary. */
export function updatesOffEnv(binaryName: string): Record<string, string> {
  return UPDATES_OFF[binaryName]?.() ?? {};
}

/** Where gemini reads its system settings by default, the file through which an administrator enforces controls (settings.ts:124-134). */
function geminiAdministratorFile(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return '/Library/Application Support/GeminiCli/settings.json';
  if (platform === 'win32') return 'C:\\ProgramData\\gemini-cli\\settings.json';
  return '/etc/gemini-cli/settings.json';
}

/**
 * The folder of the system settings file of Tars's that gemini agents run with: in the app's own data folder, which
 * no agent is handed. Not under ~/.tars, which is in every agent's --add-dir: that file goes over every setting of
 * every gemini agent, so one agent writing it would change them all, their sandbox or their approvals included (the
 * Audit's note on #907).
 */
function geminiSettingsDir(): string {
  return path.join(app.getPath('userData'), 'gemini');
}

/** What the file says, and nothing else. */
const GEMINI_UPDATES_OFF = `${JSON.stringify({ general: { enableAutoUpdate: false, enableAutoUpdateNotification: false } }, null, 2)}\n`;

/**
 * Writes the file again, whatever is there: its fixed content, read only for the user. A change made to it between
 * two launches is gone at the next. A link put in its place is replaced, never written through: the new file is
 * renamed over the name, and only a file that is no link is made writable first, which a rename over it needs on
 * Windows.
 */
function writeFixedFile(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tars-${process.pid}.tmp`;
  try {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, text, { mode: 0o444 });
    fs.chmodSync(tmp, 0o444);
    let current: fs.Stats | undefined;
    try { current = fs.lstatSync(file); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
    if (current && !current.isSymbolicLink()) fs.chmodSync(file, 0o644);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * GEMINI_CLI_SYSTEM_SETTINGS_PATH naming a file of Tars's that turns off gemini's update check and its install, with
 * the system defaults kept where gemini would have read them: gemini looks for those beside the system settings file
 * unless GEMINI_CLI_SYSTEM_DEFAULTS_PATH names them (settings.ts:136-144).
 *
 * An administrator's file decides instead, and Tars names nothing: theirs at its place, or the one the environment
 * Tars was started with names. Pointing gemini at Tars's file would drop its controls without a word, as it did for
 * Qwen Code's (the Audit's M1 on #461). Tars's own file, inherited by a Tars started from a gemini agent's terminal,
 * is not an administrator's.
 */
export function geminiUpdatesOffEnv({ platform = process.platform, env = process.env, dir = geminiSettingsDir(), exists = fs.existsSync }: {
  platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; dir?: string; exists?: (file: string) => boolean;
} = {}): Record<string, string> {
  const own = path.join(dir, 'system-settings.json');
  const named = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH?.trim();
  if (named && path.resolve(named) !== path.resolve(own)) return {};
  const admin = geminiAdministratorFile(platform);
  if (exists(admin)) return {};
  writeFixedFile(own, GEMINI_UPDATES_OFF);
  const sep = platform === 'win32' ? path.win32 : path.posix;
  return {
    GEMINI_CLI_SYSTEM_SETTINGS_PATH: own,
    ...(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH?.trim() ? {} : { GEMINI_CLI_SYSTEM_DEFAULTS_PATH: sep.join(sep.dirname(admin), 'system-defaults.json') }),
  };
}
