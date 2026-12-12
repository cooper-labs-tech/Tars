import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Every CLI Tars starts starts with its own updater off (2.0.8, t-aa6cf2e9, from the Audit of the permissions
 * measure, reports/permissions-all-clis/AUDIT.md §4).
 *
 * Tars types tasks into its agents' terminals: text, then Enter. A CLI that draws an update screen at that moment
 * takes the task's Enter as its answer. It happened on 2026-12-11: a key typed into codex's update screen installed
 * a new codex into the shared global prefix of nvm. Codex is #863's (`-c check_for_update_on_startup=false` on its
 * command line), and is not redone here. The others, and where each switch comes from
 * (reports/cli-autoupdate/SOURCES.md, read in each CLI's own source or docs):
 *   claude    DISABLE_AUTOUPDATER=1                        code.claude.com/docs/en/env-vars (already on main)
 *   qwen      general.enableAutoUpdate: false              its settings file of Tars's (already on main, qwen-code.ts)
 *   amp       amp.updates.mode: disabled                   its settings file of Tars's (already on main), and
 *             AMP_SKIP_UPDATE_CHECK=1                      ampcode.com/docs/cli/settings: "overrides this setting"
 *   opencode  OPENCODE_DISABLE_AUTOUPDATE=1                anomalyco/opencode v1.19.6 flag.ts:23, upgrade.ts:23;
 *                                                          2.5.1 updater.ts:608 ("1" or "true", any case)
 *   pi        PI_SKIP_VERSION_CHECK=1                      earendil-works/pi version-check.ts:98 (any non-empty value)
 *   grok      GROK_DISABLE_AUTOUPDATER=1                   xai-org/grok-build main.rs:2626-2629, 545-548 (anything
 *                                                          but "", 0, false, off, no)
 *   gemini    general.enableAutoUpdate: false and          gemini-cli 3b93d2a handleAutoUpdate.ts:137-139,
 *             general.enableAutoUpdateNotification: false   updateCheck.ts:60; no variable turns it off, so a
 *             in a system settings file of Tars's, named   file of Tars's named by GEMINI_CLI_SYSTEM_SETTINGS_PATH
 *             by GEMINI_CLI_SYSTEM_SETTINGS_PATH           (settings.ts:124-127), applied over the user's (291-306)
 *
 * How it fails, written before the code:
 *  1. A CLI Tars starts keeps its updater on: nothing in its environment turns it off (gemini, opencode, pi and grok
 *     on main). Its check at start draws an update screen or a notice a key reaches, or installs a new version into
 *     the user's global prefix from an agent's terminal.
 *  2. The switch is a name or a value the CLI does not read: opencode reads "1" or "true" only, grok refuses "0",
 *     "false", "off" and "no", pi takes any non-empty value, gemini reads its settings and no variable.
 *  3. The switch reaches one spawn path and not the other: initAgentPty (the window, a restore) or spawnAgentSession
 *     (every delegation, /message, /start). DISABLE_AUTOUPDATER shipped on one of the two once.
 *  4. The user's shell exports the opposite (OPENCODE_DISABLE_AUTOUPDATE=0, GROK_DISABLE_AUTOUPDATER=off) and wins.
 *  5. The switch is written into the user's own configuration (~/.gemini/settings.json, opencode.json,
 *     ~/.grok/config.toml), so the CLI stops updating in the user's own terminals too. Per process only.
 *  6. The administrator's lockdown is taken instead, which also refuses an update the user types (`claude update`,
 *     `opencode upgrade`, `pi update`, `grok update`): DISABLE_UPDATES is never set.
 *  7. gemini: pointing GEMINI_CLI_SYSTEM_SETTINGS_PATH at Tars's file drops an administrator's system settings file
 *     (its controls lost without a word), or the system defaults beside it, whose path gemini derives from it
 *     (settings.ts:136-144). An administrator's file left in place decides; the defaults keep their own path.
 *  8. gemini: Tars's file turns off only the install (enableAutoUpdate) and keeps the check and its notice: both keys.
 *  9. gemini: a Tars started from a gemini agent's terminal inherits the path of Tars's own file, and reads it as an
 *     administrator's: Tars's own file is never an administrator's.
 * 10. A CLI Tars learns to start later comes in with its updater on: every binary the registry starts is classified
 *     below, by hand, and a new one fails here until it says what turns its updater off.
 * 11. Another CLI's switch, given to a binary that does not read it, passes for coverage: each binary gets its own.
 * 12. gemini: Tars's system settings file sits where any agent can write (~/.tars is in every agent's --add-dir) and
 *     goes over every setting of every gemini agent: one agent changes them all, their sandbox or their approvals
 *     (the Audit's note on #907). It lives in the app's own data folder, never handed to an agent.
 * 13. gemini: a change made to that file between two launches outlives the next launch, because the file is only
 *     written when missing, or because the write follows a link put in its place. It is written again at every
 *     launch, its fixed content, read only for the user, the link replaced and not followed.
 * 14. gemini: that file cannot be written (the app's data folder not writable, a file where its folder should be, a
 *     locked folder), and the error stops the start: the gemini agent no longer starts at all, where it started
 *     before (QA's NO-MERGE on e09921bdd0, task-never-started.test.ts). It starts, with no exception. gemini has no
 *     other switch for its updater (no variable, no flag: SOURCES.md; DEV=true means a run from its source), so it
 *     starts with its updater on, and its terminal says why, where the user sees the agent start, not only in a log.
 */

const spawnCalls: Array<{ args: string[]; env: Record<string, string>; terminal: unknown }> = [];

// A terminal whose output its listeners hear, as node-pty's: its data event is what the window, the kept output and
// the mirror read (14).
vi.mock('node-pty', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    spawn: vi.fn((_shell: string, args: string[], opts: { env: Record<string, string> }) => {
      const out = new EventEmitter();
      const terminal = {
        onData: (listener: (data: string) => void) => { out.on('data', listener); return { dispose: () => out.off('data', listener) }; },
        emit: (event: string, ...args: unknown[]) => out.emit(event, ...args),
        onExit: vi.fn(), kill: vi.fn(), write: vi.fn(), pid: 1, resize: vi.fn(),
      };
      spawnCalls.push({ args, env: opts.env, terminal });
      return terminal;
    }),
  };
});
vi.mock('uuid', () => ({ v4: vi.fn(() => 'test-uuid') }));
/** The app's data folder, which a test can make one Tars cannot write (14). */
const appPaths = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => appPaths.userData || os.tmpdir() }, BrowserWindow: vi.fn(), Notification: vi.fn() }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../electron/utils/agents-tick', () => ({ scheduleTick: vi.fn() }));
vi.mock('../../../electron/services/agent-events', () => ({ emitAgentStatus: vi.fn() }));
vi.mock('../../../electron/services/tasmania-client', () => ({ getTasmaniaStatus: vi.fn(async () => ({ status: 'stopped' })) }));
vi.mock('../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));

import { managedCliEnv } from '../../../electron/providers/cli-provider';
import * as updatesOff from '../../../electron/providers/updates-off';
import { getAllProviders } from '../../../electron/providers';
import { initAgentPty, agents } from '../../../electron/core/agent-manager';
import { shellReady, SHELL_QUIET_MS } from '../../../electron/core/agent-pty';
import { writeQwenAgentSettings } from '../../../electron/services/qwen-code';
import { app } from 'electron';
import { DATA_DIR } from '../../../electron/constants';
import type { AgentStatus } from '../../../electron/types';

/** Each CLI's reader of its switch, as its source reads it (the header's table). */
const READS: Record<string, (env: Record<string, string | undefined>) => boolean> = {
  claude: (env) => env.DISABLE_AUTOUPDATER === '1',
  opencode: (env) => ['1', 'true'].includes(env.OPENCODE_DISABLE_AUTOUPDATE?.toLowerCase() ?? ''),
  pi: (env) => !!env.PI_SKIP_VERSION_CHECK,
  grok: (env) => env.GROK_DISABLE_AUTOUPDATER !== undefined && !['', '0', 'false', 'off', 'no'].includes(env.GROK_DISABLE_AUTOUPDATER.trim().toLowerCase()),
  amp: (env) => env.AMP_SKIP_UPDATE_CHECK === '1',
};

/**
 * Every binary the registry starts, and where its updater is turned off. Hand-written, as managed-cli-env.test.ts's
 * FOREIGN_BINARIES is: derived from the product, it would agree with any product (10).
 */
const WHERE: Record<string, string> = {
  claude: 'env',
  opencode: 'env',
  pi: 'env',
  grok: 'env',
  amp: 'env, and its settings file of Tars\'s',
  gemini: 'a system settings file of Tars\'s',
  qwen: 'its settings file of Tars\'s (qwen-code.ts)',
  codex: 'its command line (#863)',
};

/** Variables these tests make claims about: an agent's terminal running the suite may hand them down. */
const AMBIENT = ['DISABLE_AUTOUPDATER', 'DISABLE_UPDATES', 'OPENCODE_DISABLE_AUTOUPDATE', 'PI_SKIP_VERSION_CHECK', 'PI_OFFLINE', 'GROK_DISABLE_AUTOUPDATER', 'AMP_SKIP_UPDATE_CHECK', 'GEMINI_CLI_SYSTEM_SETTINGS_PATH', 'GEMINI_CLI_SYSTEM_DEFAULTS_PATH'];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  spawnCalls.length = 0;
  agents.clear();
  saved = {};
  for (const k of AMBIENT) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  appPaths.userData = '';
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tars-updates-off-'));
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const cwd = tmp();
const agent = (o: Partial<AgentStatus>): AgentStatus => ({ id: 'a', name: 'A', status: 'idle', projectPath: cwd, skills: [], output: [], lastActivity: new Date().toISOString(), ...o } as AgentStatus);

describe('each CLI Tars starts gets its own switch, as it reads it (1, 2, 11)', () => {
  for (const binary of Object.keys(READS)) {
    it(`${binary}: its updater is off in the environment Tars gives it`, () => {
      expect(READS[binary](managedCliEnv(binary)), `${binary} ${JSON.stringify(managedCliEnv(binary))}`).toBe(true);
    });
  }

  it('no binary reads another\'s switch as its own, and claude\'s variables stay claude\'s (11)', () => {
    for (const binary of [...Object.keys(READS), 'gemini', 'qwen', 'codex']) {
      const env = managedCliEnv(binary);
      for (const [other, reads] of Object.entries(READS)) {
        if (other !== binary) expect(reads(env), `${binary} was handed ${other}'s switch`).toBe(false);
      }
    }
  });

  it('never the administrator\'s lockdown, which also refuses an update the user types (6)', () => {
    for (const binary of Object.keys(WHERE)) expect(managedCliEnv(binary).DISABLE_UPDATES).toBeUndefined();
  });

  it('qwen keeps its own: the settings file of Tars\'s turns its updater off', () => {
    const dataDir = tmp();
    const file = writeQwenAgentSettings('q1', { systemFile: path.join(dataDir, 'none.json') }, dataDir);
    expect(readJson(file).general).toEqual({ enableAutoUpdate: false });
  });
});

describe('every binary the registry starts is classified (10)', () => {
  it('says what turns its updater off', () => {
    const binaries = [...new Set(getAllProviders().map((p) => p.binaryName))].sort();
    const unclassified = binaries.filter((b) => !(b in WHERE));
    expect(unclassified, `${unclassified.join(', ')}: a CLI Tars starts. What turns its updater off? Give it its switch in electron/providers/updates-off.ts and a line in WHERE here.`).toEqual([]);
    expect(binaries).toEqual(Object.keys(WHERE).sort());
  });
});

describe('gemini: a system settings file of Tars\'s, named for its run only (5, 7, 8, 9)', () => {
  const ADMIN = { darwin: '/Library/Application Support/GeminiCli/settings.json', linux: '/etc/gemini-cli/settings.json', win32: 'C:\\ProgramData\\gemini-cli\\settings.json' } as const;
  const DEFAULTS = { darwin: '/Library/Application Support/GeminiCli/system-defaults.json', linux: '/etc/gemini-cli/system-defaults.json', win32: 'C:\\ProgramData\\gemini-cli\\system-defaults.json' } as const;

  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    it(`${platform}: no administrator's file, so Tars's file turns off the check and the install, and the defaults keep their path`, () => {
      const dir = tmp();
      const env = updatesOff.geminiUpdatesOffEnv({ platform, env: {}, dir, exists: () => false });
      expect(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH).toBe(path.join(dir, 'system-settings.json'));
      expect(readJson(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH).general).toEqual({ enableAutoUpdate: false, enableAutoUpdateNotification: false });
      expect(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH, 'the defaults would be read beside Tars\'s file').toBe(DEFAULTS[platform]);
    });

    it(`${platform}: an administrator's file at its own place is left to decide (7)`, () => {
      const env = updatesOff.geminiUpdatesOffEnv({ platform, env: {}, dir: tmp(), exists: (f) => f === ADMIN[platform] });
      expect(env).toEqual({});
    });
  }

  it('an administrator\'s file named in the environment Tars was started with is left to decide (7)', () => {
    const admin = path.join(tmp(), 'policy.json');
    expect(updatesOff.geminiUpdatesOffEnv({ platform: 'linux', env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: admin }, dir: tmp(), exists: () => false })).toEqual({});
  });

  it('defaults named in that environment keep their own path', () => {
    const env = updatesOff.geminiUpdatesOffEnv({ platform: 'linux', env: { GEMINI_CLI_SYSTEM_DEFAULTS_PATH: '/srv/d.json' }, dir: tmp(), exists: () => false });
    expect(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH).toBeUndefined();
    expect(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH).toBeTruthy();
  });

  it('Tars\'s own file, inherited from a gemini agent\'s terminal, is not an administrator\'s (9)', () => {
    const dir = tmp();
    const own = path.join(dir, 'system-settings.json');
    const env = updatesOff.geminiUpdatesOffEnv({ platform: 'linux', env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: own }, dir, exists: () => false });
    expect(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH).toBe(own);
    expect(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH).toBe(DEFAULTS.linux);
  });

  it('managedCliEnv(\'gemini\') is that, in the app\'s own data folder, and the user\'s settings are not touched (5, 12)', () => {
    const userSettings = path.join(os.homedir(), '.gemini', 'settings.json');
    const before = fs.existsSync(userSettings) ? fs.readFileSync(userSettings, 'utf8') : null;
    const env = managedCliEnv('gemini');
    const adminHere = fs.existsSync(ADMIN[process.platform as keyof typeof ADMIN] ?? ADMIN.linux);
    if (!adminHere) {
      expect(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH).toBe(path.join(app.getPath('userData'), 'gemini', 'system-settings.json'));
      expect(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH.startsWith(DATA_DIR + path.sep), 'in ~/.tars, which every agent can write (12)').toBe(false);
    }
    expect(fs.existsSync(userSettings) ? fs.readFileSync(userSettings, 'utf8') : null).toBe(before);
  });
});

describe('gemini: the file is Tars\'s alone, whatever an agent did to it (13)', () => {
  const launch = (dir: string) => updatesOff.geminiUpdatesOffEnv({ platform: process.platform, env: {}, dir, exists: () => false }).GEMINI_CLI_SYSTEM_SETTINGS_PATH;
  const FIXED = { general: { enableAutoUpdate: false, enableAutoUpdateNotification: false } };

  it('a change made between two launches is gone at the next', () => {
    const dir = tmp();
    const file = launch(dir);
    fs.chmodSync(file, 0o644);
    fs.writeFileSync(file, JSON.stringify({ general: { enableAutoUpdate: true }, tools: { sandbox: false } }));
    expect(launch(dir)).toBe(file);
    expect(readJson(file)).toEqual(FIXED);
  });

  it('a file that only says the same thing in other words is written again too', () => {
    const dir = tmp();
    const file = launch(dir);
    fs.chmodSync(file, 0o644);
    fs.writeFileSync(file, JSON.stringify({ ...FIXED, security: { auth: { selectedType: 'x' } } }));
    launch(dir);
    expect(readJson(file)).toEqual(FIXED);
  });

  it.skipIf(process.platform === 'win32')('read only for the user, again after the user made it writable', () => {
    const dir = tmp();
    const file = launch(dir);
    expect(fs.statSync(file).mode & 0o222, 'writable').toBe(0);
    fs.chmodSync(file, 0o666);
    launch(dir);
    expect(fs.statSync(file).mode & 0o222, 'writable after a launch').toBe(0);
  });

  it.skipIf(process.platform === 'win32')('a link put in its place is replaced, not written through', () => {
    const dir = tmp();
    const file = launch(dir);
    const elsewhere = path.join(tmp(), 'theirs.json');
    fs.writeFileSync(elsewhere, '{"mine":true}');
    fs.rmSync(file, { force: true });
    fs.symlinkSync(elsewhere, file);
    launch(dir);
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe('{"mine":true}');
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(false);
    expect(readJson(file)).toEqual(FIXED);
  });
});

describe('it reaches the process, whoever starts it and whatever the shell says (3, 4)', () => {
  it('the window\'s and a restore\'s path: an opencode, a pi and a grok agent start with their switches', async () => {
    for (const provider of ['opencode', 'pi', 'grok'] as const) {
      await initAgentPty(agent({ id: `w-${provider}`, provider }), null, vi.fn(), vi.fn());
    }
    expect(spawnCalls.length).toBe(3);
    expect(READS.opencode(spawnCalls[0].env)).toBe(true);
    expect(READS.pi(spawnCalls[1].env)).toBe(true);
    expect(READS.grok(spawnCalls[2].env)).toBe(true);
  });

  it('a shell that exports the opposite does not win (4)', async () => {
    process.env.OPENCODE_DISABLE_AUTOUPDATE = '0';
    process.env.GROK_DISABLE_AUTOUPDATER = 'off';
    await initAgentPty(agent({ id: 'w-oc', provider: 'opencode' }), null, vi.fn(), vi.fn());
    await initAgentPty(agent({ id: 'w-grok', provider: 'grok' }), null, vi.fn(), vi.fn());
    expect(READS.opencode(spawnCalls[0].env), spawnCalls[0].env.OPENCODE_DISABLE_AUTOUPDATE).toBe(true);
    expect(READS.grok(spawnCalls[1].env), spawnCalls[1].env.GROK_DISABLE_AUTOUPDATER).toBe(true);
  });

  it('a gemini agent starts with Tars\'s system settings file, or its administrator\'s', async () => {
    await initAgentPty(agent({ id: 'w-gemini', provider: 'gemini' }), null, vi.fn(), vi.fn());
    expect(spawnCalls.length).toBe(1);
    const named = spawnCalls[0].env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
    if (!fs.existsSync(process.platform === 'darwin' ? '/Library/Application Support/GeminiCli/settings.json' : '/etc/gemini-cli/settings.json')) {
      expect(named).toBe(path.join(app.getPath('userData'), 'gemini', 'system-settings.json'));
      expect(readJson(named).general).toEqual({ enableAutoUpdate: false, enableAutoUpdateNotification: false });
    }
  });
});

describe('gemini: a file Tars cannot write never stops the agent, and the user is told (14)', () => {
  /** A folder Tars cannot make: a file stands where it would be. The same on every system, and for root too. */
  const blocked = () => {
    const file = path.join(tmp(), 'not-a-folder');
    fs.writeFileSync(file, '');
    return path.join(file, 'gemini');
  };
  const adminHere = () => fs.existsSync(process.platform === 'darwin' ? '/Library/Application Support/GeminiCli/settings.json' : process.platform === 'win32' ? 'C:\\ProgramData\\gemini-cli\\settings.json' : '/etc/gemini-cli/settings.json');

  it('the file cannot be written: no exception, nothing named, and a note that says why', () => {
    const dir = blocked();
    const notes: string[] = [];
    let env: Record<string, string> | undefined;
    expect(() => { env = updatesOff.geminiUpdatesOffEnv({ platform: 'linux', env: {}, dir, exists: () => false, notes }); }).not.toThrow();
    expect(env, 'gemini pointed at a file that is not there').toEqual({});
    expect(notes.length).toBe(1);
    expect(notes[0]).toContain(path.join(dir, 'system-settings.json'));
    expect(notes[0]).toMatch(/updater is on/);
    expect(notes[0]).not.toMatch(/[\u2013\u2014]/);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder locked against Tars, the same', () => {
    const parent = tmp();
    fs.chmodSync(parent, 0o555);
    try {
      const notes: string[] = [];
      expect(updatesOff.geminiUpdatesOffEnv({ platform: 'linux', env: {}, dir: path.join(parent, 'gemini'), exists: () => false, notes })).toEqual({});
      expect(notes.length).toBe(1);
    } finally {
      fs.chmodSync(parent, 0o755);
    }
  });

  it('nothing to say when it was written', () => {
    const notes: string[] = [];
    updatesOff.geminiUpdatesOffEnv({ platform: 'linux', env: {}, dir: tmp(), exists: () => false, notes });
    expect(notes).toEqual([]);
  });

  it('the app\'s data folder not writable: the gemini agent starts, and its terminal says why', async () => {
    appPaths.userData = path.dirname(blocked());
    const a = agent({ id: 'w-gemini-blocked', provider: 'gemini' });
    agents.set(a.id, a);
    await initAgentPty(a, null, vi.fn(), vi.fn());
    expect(spawnCalls.length, 'the agent did not start').toBe(1);
    expect(spawnCalls[0].env.GEMINI_CLI_SYSTEM_SETTINGS_PATH).toBeUndefined();
    await new Promise((resolve) => setImmediate(resolve));
    const shown = agents.get(a.id)!.output.join('');
    if (!adminHere()) {
      expect(shown, 'the terminal says nothing of the updater left on').toContain('[Tars] ');
      expect(shown).toContain(path.join(appPaths.userData, 'gemini', 'system-settings.json'));
      expect(shown).toMatch(/updater is on/);
    }
  });

  it('that line is not the shell speaking: a launch still waits for the shell\'s own first words', async () => {
    appPaths.userData = path.dirname(blocked());
    const a = agent({ id: 'w-gemini-quiet', provider: 'gemini' });
    agents.set(a.id, a);
    await initAgentPty(a, null, vi.fn(), vi.fn());
    await new Promise((resolve) => setImmediate(resolve));
    if (adminHere()) return;
    expect(agents.get(a.id)!.output.join('')).toContain('[Tars] ');
    let ready = false;
    void shellReady(spawnCalls[0].terminal as never).then(() => { ready = true; });
    await new Promise((resolve) => setTimeout(resolve, SHELL_QUIET_MS * 4));
    expect(ready, 'Tars\'s line was taken for a shell at its prompt, and a launch would be typed into a shell still starting').toBe(false);
  });
});
