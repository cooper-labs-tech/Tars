import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { moveTestHome } from '../setup/test-home';

/**
 * The commands Tars writes into a CLI's configuration, run from a folder whose
 * path a shell would cut.
 *
 * Found by the owner's test of 2.0.7: in a sandbox build, under
 * ".../release/mac-arm64/Tars Sandbox.app/...", every prompt and every tool of
 * a claude agent printed "UserPromptSubmit hook failed /bin/sh: .../Tars: No
 * such file or directory". Claude Code runs a hook's command with /bin/sh -c,
 * and Tars wrote the .sh path bare on darwin and linux, as it had since #22.
 *
 * How it can fail, written before the code:
 *  1. A space in the hooks path: /bin/sh cuts the command there, and the hook
 *     never runs (the defect above). Claude, Gemini and the status line.
 *  2. A single quote in the path ("O'Brien"): an unescaped quote opens a
 *     string that never closes, or closes Tars's own quoting early.
 *  3. A `$` or a backtick in the path: expanded by the shell, so another file
 *     runs, or a command of the folder's name does.
 *  4. A double quote in the path: the same, for a command quoted with double
 *     quotes.
 *  5. A command an older Tars wrote, the bare path (a space in it included),
 *     is not taken for Tars's once the command is quoted: a second entry is
 *     added beside it, and the old one keeps failing at every prompt. It is
 *     Tars's, and replaced in its place, with its matcher and timeout.
 *  6. The user quoted Tars's command themselves ("<path>" or '<path>'): it is
 *     Tars's all the same, and is replaced, not doubled.
 *  7. Two of Tars's entries for one event (the bare one and a quoted one, from
 *     two versions): the hook runs twice. One is kept.
 *  8. Another tool's hook, or the user's own, of the same file name
 *     (~/.claude/hooks/notification.sh, a hooks folder with no Tars runner,
 *     the installed Dorothy's): taken for Tars's by its name and repointed.
 *     It was, on darwin and linux, where the match was `command.includes(file)`.
 *     It is never touched; Tars's own entry goes beside it.
 *  9. The status line (statusline.sh under ~/.tars): written bare, so a HOME
 *     with a space breaks it; and turning it off no longer recognises the
 *     quoted form, or the bare one an older Tars wrote, as Tars's, and leaves
 *     it behind; or takes a user's own status line for Tars's.
 * 10. Gemini: legacyShCommand and isTarsHooksFile no longer recognise an
 *     older Tars's `gemini/<file>` command once it is quoted, so its former
 *     UserPromptSubmit entry stays and runs a second time.
 * 11. Windows: a user name with a space (C:\Users\Some User\...) cuts the Node
 *     runner's path, or an older Tars's bare .sh there is not recognised and
 *     stays beside the runner.
 * 12. The quoting is done in several places, each its own way (qwen-code.ts
 *     had its own): one shared function, and what it writes reads back, as one
 *     shell word, to the path it was given. A command that is more than one
 *     word, or expands anything, is not taken for a path.
 * 13. A second start rewrites the settings file though nothing changed.
 * 14. (The Audit's NO-MERGE at 3cbcd8f632.) The hooks folder moves at each
 *     launch without the user doing anything, and the old one is gone: an
 *     AppImage mounts at a new /tmp/.mount_Tars<random>, macOS's App
 *     Translocation runs a downloaded Tars from a new
 *     .../AppTranslocation/<random>/d/Tars.app, and the app moved to
 *     Applications leaves its first path behind. A rule that knows an old
 *     hook only while its folder exists keeps the dead one and adds one more
 *     per launch, each failing at every prompt. A vanished folder is Tars's by
 *     the shape of a packaged Tars's path (Tars<anything>.app/Contents/
 *     Resources/app.asar.unpacked, .mount_Tars<random>/resources/
 *     app.asar.unpacked, Tars/resources/app.asar.unpacked), never by the
 *     file name alone: a
 *     vanished Dorothy, or a user's own scripts/hooks/on-stop.sh, is never
 *     Tars's.
 */

const onWindows = process.platform === 'win32';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-hook-quoting-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const CLAUDE_FILES: Array<[string, string, string | undefined]> = [
  ['PostToolUse', 'post-tool-use.sh', '*'],
  ['Stop', 'on-stop.sh', undefined],
  ['StopFailure', 'stop-failure.sh', undefined],
  ['SessionStart', 'session-start.sh', '*'],
  ['SessionEnd', 'session-end.sh', '*'],
  ['Notification', 'notification.sh', '*'],
  ['PermissionRequest', 'permission-request.sh', undefined],
  ['TaskCompleted', 'task-completed.sh', undefined],
  ['UserPromptSubmit', 'user-prompt-submit.sh', undefined],
];
const GEMINI_FILES: Array<[string, string]> = [
  ['AfterTool', 'post-tool-use.sh'],
  ['AfterAgent', 'on-stop.sh'],
  ['SessionStart', 'session-start.sh'],
  ['SessionEnd', 'session-end.sh'],
  ['Notification', 'notification.sh'],
  ['BeforeAgent', 'user-prompt-submit.sh'],
];
const QWEN_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PermissionRequest', 'SessionEnd', 'PostToolUse'];

/** The folders of 1 to 4: a space, a single quote, a `$` and a backtick, a double quote, and all at once. */
const AWKWARD = ['Tars Sandbox.app', "O'Brien", 'cost $HOME `id`', 'say "hi"', `it's $5 "x" y`];

const PROBE = '#!/bin/sh\nprintf \'ran %s\' "$0"\n';

/** A Tars hooks folder under `parent`: tars-hook.sh beside every script, each a probe that names itself. */
function hooksIn(parent: string): string {
  const hooks = path.join(parent, 'hooks');
  fs.mkdirSync(path.join(hooks, 'gemini'), { recursive: true });
  fs.writeFileSync(path.join(hooks, 'tars-hook.sh'), '# Tars\n');
  fs.writeFileSync(path.join(hooks, 'tars-hook.mjs'), '// Tars\n');
  for (const [, file] of CLAUDE_FILES) fs.writeFileSync(path.join(hooks, file), PROBE, { mode: 0o755 });
  for (const [, file] of GEMINI_FILES) fs.writeFileSync(path.join(hooks, 'gemini', file), PROBE, { mode: 0o755 });
  return hooks;
}
let n = 0;
/** A fresh folder named `name` (its parent unique), holding a Tars hooks folder. */
const tarsHooks = (name: string) => hooksIn(path.join(tmp, `t${n++}`, name));

/** What /bin/sh -c makes of `command`, as Claude Code and Gemini CLI run a hook. */
function sh(command: string, env: NodeJS.ProcessEnv = process.env) {
  const r = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', input: '{}', env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
function expectRuns(command: string, script: string) {
  const r = sh(command);
  expect(r.stderr, command).toBe('');
  expect(r.status, command).toBe(0);
  expect(r.stdout, command).toBe(`ran ${script}`);
}

let home = '';
let restoreHome: () => void = () => {};
beforeEach(() => {
  home = fs.mkdtempSync(path.join(tmp, 'home-'));
  restoreHome = moveTestHome(home);
});
afterEach(() => {
  restoreHome();
  vi.resetModules();
  vi.doUnmock('../../electron/constants');
});

type Hook = { type: string; command: string; timeout?: number };
type Entry = { matcher?: string; hooks: Hook[] };
const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf-8'));
const claudeFile = () => path.join(home, '.claude', 'settings.json');
const geminiFile = () => path.join(home, '.gemini', 'settings.json');
function seed(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
const entry = (command: string, timeout = 30, matcher?: string): Entry =>
  ({ hooks: [{ type: 'command', command, timeout }], ...(matcher ? { matcher } : {}) });

async function configureClaude(hooksDir: string, platform: NodeJS.Platform) {
  const { ClaudeProvider } = await import('../../electron/providers/claude-provider');
  const p = new ClaudeProvider();
  expect(p.configDir.startsWith(home), `would write into ${p.configDir}`).toBe(true);
  await (p.configureHooks as (d: string, pl?: NodeJS.Platform) => Promise<void>)(hooksDir, platform);
}
async function configureGemini(hooksDir: string, platform: NodeJS.Platform) {
  const { GeminiProvider } = await import('../../electron/providers/gemini-provider');
  const p = new GeminiProvider();
  expect(p.configDir.startsWith(home), `would write into ${p.configDir}`).toBe(true);
  await (p.configureHooks as (d: string, pl?: NodeJS.Platform) => Promise<void>)(hooksDir, platform);
}
/** Every command of one event. */
const commands = (hooks: Record<string, Entry[] | undefined>, type: string) =>
  (hooks[type] ?? []).flatMap(e => e.hooks.map(h => h.command));

describe.skipIf(onWindows)('1 to 4: every command Tars writes on darwin and linux runs from an awkward folder', () => {
  for (const platform of ['darwin', 'linux'] as const) {
    it.each(AWKWARD)(`Claude (${platform}): %s`, async name => {
      const hooks = tarsHooks(name);
      await configureClaude(hooks, platform);
      const table = read(claudeFile()).hooks;
      for (const [type, file] of CLAUDE_FILES) {
        expect(commands(table, type), type).toHaveLength(1);
        expectRuns(commands(table, type)[0], path.join(hooks, file));
      }
    });

    it.each(AWKWARD)(`Gemini (${platform}): %s`, async name => {
      const hooks = tarsHooks(name);
      await configureGemini(hooks, platform);
      const table = read(geminiFile()).hooks;
      for (const [type, file] of GEMINI_FILES) {
        expect(commands(table, type), type).toHaveLength(1);
        expectRuns(commands(table, type)[0], path.join(hooks, 'gemini', file));
      }
    });

    it.each(AWKWARD)(`Qwen Code (${platform}): %s`, async name => {
      const hooks = tarsHooks(name);
      const { qwenHookTable } = await import('../../electron/services/qwen-code');
      const table = qwenHookTable(hooks, platform) as unknown as Record<string, Entry[]>;
      expect(Object.keys(table).sort()).toEqual([...QWEN_EVENTS].sort());
      for (const type of QWEN_EVENTS) {
        const [command] = commands(table, type);
        const r = sh(command);
        expect(r.status, `${type}: ${r.stderr}`).toBe(0);
        expect(r.stdout.startsWith(`ran ${hooks}${path.sep}`), type).toBe(true);
      }
    });
  }
});

describe.skipIf(onWindows)('5 to 8 and 13: Tars\'s own entries are recognised, other ones never touched', () => {
  it('5. replaces the bare command an older Tars wrote, in its place, matcher and timeout kept', async () => {
    const hooks = tarsHooks('Tars Sandbox.app');
    const theirs = entry('/usr/local/bin/notify-me', 5);
    seed(claudeFile(), { model: 'opus', hooks: {
      Stop: [entry(path.join(hooks, 'on-stop.sh'), 45), theirs],
      PostToolUse: [entry(path.join(hooks, 'post-tool-use.sh'), 30, 'Bash')],
    } });
    await configureClaude(hooks, 'darwin');
    const s = read(claudeFile());
    expect(s.model).toBe('opus');
    expect(s.hooks.Stop).toHaveLength(2);
    expect(s.hooks.Stop[0].hooks[0].timeout).toBe(45);
    expectRuns(s.hooks.Stop[0].hooks[0].command, path.join(hooks, 'on-stop.sh'));
    expect(s.hooks.Stop[1]).toEqual(theirs);
    expect(s.hooks.PostToolUse).toHaveLength(1);
    expect(s.hooks.PostToolUse[0].matcher).toBe('Bash');
    expectRuns(s.hooks.PostToolUse[0].hooks[0].command, path.join(hooks, 'post-tool-use.sh'));
  });

  it('5. replaces an older Tars\'s bare command from another Tars folder, a space in it', async () => {
    const older = tarsHooks('Old Tars.app');
    const hooks = tarsHooks('Tars Sandbox.app');
    seed(claudeFile(), { hooks: { UserPromptSubmit: [entry(path.join(older, 'user-prompt-submit.sh'))] } });
    await configureClaude(hooks, 'darwin');
    const all = commands(read(claudeFile()).hooks, 'UserPromptSubmit');
    expect(all).toHaveLength(1);
    expectRuns(all[0], path.join(hooks, 'user-prompt-submit.sh'));
  });

  it.each([
    ['double quotes', (p: string) => `"${p}"`],
    ['single quotes', (p: string) => `'${p}'`],
    ['a backslash before the space', (p: string) => p.replace(/ /g, '\\ ')],
  ])('6. replaces Tars\'s command the user quoted with %s, and adds no second one', async (_how, quote) => {
    const hooks = tarsHooks('Tars Sandbox.app');
    seed(claudeFile(), { hooks: { Notification: [entry(quote(path.join(hooks, 'notification.sh')), 30, '*')] } });
    await configureClaude(hooks, 'darwin');
    const all = commands(read(claudeFile()).hooks, 'Notification');
    expect(all).toHaveLength(1);
    expectRuns(all[0], path.join(hooks, 'notification.sh'));
  });

  it('7. keeps one of two Tars entries for an event, bare and quoted', async () => {
    const hooks = tarsHooks('Tars Sandbox.app');
    const file = path.join(hooks, 'session-start.sh');
    seed(claudeFile(), { hooks: { SessionStart: [entry(file, 30, '*'), entry(`'${file}'`, 30, '*')] } });
    await configureClaude(hooks, 'darwin');
    const all = commands(read(claudeFile()).hooks, 'SessionStart');
    expect(all).toHaveLength(1);
    expectRuns(all[0], file);
  });

  it('8. never touches another tool\'s or the user\'s own hook of the same name (Claude)', async () => {
    const hooks = tarsHooks('Tars Sandbox.app');
    const userOwn = path.join(home, '.claude', 'hooks', 'notification.sh');
    const otherTool = path.join(tmp, `o${n++}`, 'Other Tool', 'hooks', 'on-stop.sh');
    fs.mkdirSync(path.dirname(userOwn), { recursive: true });
    fs.mkdirSync(path.dirname(otherTool), { recursive: true });
    fs.writeFileSync(userOwn, PROBE, { mode: 0o755 });
    fs.writeFileSync(otherTool, PROBE, { mode: 0o755 });
    const mine = entry(userOwn, 7, '*');
    const tool = entry(`"${otherTool}"`, 9);
    seed(claudeFile(), { hooks: { Notification: [mine], Stop: [tool] } });
    await configureClaude(hooks, 'darwin');
    const s = read(claudeFile()).hooks;
    expect(s.Notification[0]).toEqual(mine);
    expect(s.Stop[0]).toEqual(tool);
    expect(s.Notification).toHaveLength(2);
    expect(s.Stop).toHaveLength(2);
    expectRuns(s.Notification[1].hooks[0].command, path.join(hooks, 'notification.sh'));
    expectRuns(s.Stop[1].hooks[0].command, path.join(hooks, 'on-stop.sh'));
  });

  it('8. never touches another tool\'s or the user\'s own hook of the same name (Gemini)', async () => {
    const hooks = tarsHooks('Tars Sandbox.app');
    const userOwn = path.join(home, '.gemini', 'hooks', 'gemini', 'on-stop.sh');
    fs.mkdirSync(path.dirname(userOwn), { recursive: true });
    fs.writeFileSync(userOwn, PROBE, { mode: 0o755 });
    const mine = entry(`'${userOwn}'`, 10000);
    seed(geminiFile(), { hooks: { AfterAgent: [mine] } });
    await configureGemini(hooks, 'darwin');
    const s = read(geminiFile()).hooks;
    expect(s.AfterAgent[0]).toEqual(mine);
    expect(s.AfterAgent).toHaveLength(2);
    expectRuns(s.AfterAgent[1].hooks[0].command, path.join(hooks, 'gemini', 'on-stop.sh'));
  });

  it('13. a second start writes nothing (Claude and Gemini)', async () => {
    const hooks = tarsHooks('Tars Sandbox.app');
    await configureClaude(hooks, 'darwin');
    await configureGemini(hooks, 'darwin');
    const before = [fs.readFileSync(claudeFile(), 'utf8'), fs.readFileSync(geminiFile(), 'utf8')];
    // Whole seconds: a file system keeps no finer time for utimes to give back exactly.
    const old = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    fs.utimesSync(claudeFile(), old, old);
    fs.utimesSync(geminiFile(), old, old);
    await configureClaude(hooks, 'darwin');
    await configureGemini(hooks, 'darwin');
    expect([fs.readFileSync(claudeFile(), 'utf8'), fs.readFileSync(geminiFile(), 'utf8')]).toEqual(before);
    expect(fs.statSync(claudeFile()).mtimeMs).toBe(old.getTime());
    expect(fs.statSync(geminiFile()).mtimeMs).toBe(old.getTime());
  });
});

describe.skipIf(onWindows)('10: Gemini\'s older entries, bare or quoted', () => {
  it.each([
    ['bare', (p: string) => p],
    ['single-quoted', (p: string) => `'${p.replace(/'/g, `'\\''`)}'`],
    ['double-quoted', (p: string) => `"${p}"`],
  ])('legacyShCommand and isTarsHooksFile take a %s gemini command in a folder with a space for Tars\'s', async (_how, quote) => {
    const { legacyShCommand, isTarsHooksFile } = await import('../../electron/utils/hook-command');
    const hooks = tarsHooks("Tars Sandbox's.app");
    const file = path.join(hooks, 'gemini', 'user-prompt-submit.sh');
    expect(isTarsHooksFile(file, 'gemini/user-prompt-submit.sh', path.join(home, '.gemini'), hooks)).toBe(true);
    const isOurs = legacyShCommand('gemini/user-prompt-submit.sh', path.join(home, '.gemini'), hooks);
    expect(isOurs(quote(file))).toBe(true);
    // The user's own, under .gemini, quoted the same way: never Tars's.
    expect(isOurs(quote(path.join(home, '.gemini', 'hooks', 'gemini', 'user-prompt-submit.sh')))).toBe(false);
    // More than the path: not a path.
    expect(isOurs(`${quote(file)}; rm -rf ~`)).toBe(false);
    expect(isOurs(`bash ${quote(file)}`)).toBe(false);
  });

  it('removes an older Tars\'s quoted UserPromptSubmit entry, keeps the user\'s', async () => {
    const hooks = tarsHooks('Tars Sandbox.app');
    const mine = entry('/Users/me/bin/log-prompt.sh', 5000);
    seed(geminiFile(), { hooks: { UserPromptSubmit: [entry(`'${path.join(hooks, 'gemini', 'user-prompt-submit.sh')}'`, 10000), mine] } });
    await configureGemini(hooks, 'darwin');
    const s = read(geminiFile()).hooks;
    expect(s.UserPromptSubmit).toEqual([mine]);
    expect(commands(s, 'BeforeAgent')).toHaveLength(1);
    expectRuns(commands(s, 'BeforeAgent')[0], path.join(hooks, 'gemini', 'user-prompt-submit.sh'));
  });
});

describe.skipIf(onWindows)('9: the status line under a HOME with a space', () => {
  async function statusline(dataDir: string) {
    vi.doMock('../../electron/constants', async importOriginal => {
      const actual = await importOriginal<typeof import('../../electron/constants')>();
      return { ...actual, DATA_DIR: dataDir, dataPath: (...s: string[]) => path.join(dataDir, ...s) };
    });
    return import('../../electron/utils/statusline');
  }

  it.each(AWKWARD)('is wired so /bin/sh runs it, and turns off cleanly (%s)', async name => {
    const awkwardHome = path.join(tmp, `h${n++}`, name);
    fs.mkdirSync(awkwardHome, { recursive: true });
    restoreHome();
    home = awkwardHome;
    restoreHome = moveTestHome(home);
    const dataDir = path.join(home, '.tars');
    const s = await statusline(dataDir);
    s.enableStatusLine({ platform: 'darwin' });
    const script = path.join(dataDir, 'statusline.sh');
    fs.writeFileSync(script, PROBE, { mode: 0o755 });
    const line = read(claudeFile()).statusLine;
    expect(line.type).toBe('command');
    expectRuns(line.command, script);

    s.disableStatusLine({ platform: 'darwin' });
    expect(read(claudeFile()).statusLine).toBeUndefined();
  });

  it('turns off the bare status line an older Tars wrote, and leaves a user\'s own', async () => {
    const dataDir = path.join(home, '.tars');
    const s = await statusline(dataDir);
    seed(claudeFile(), { statusLine: { type: 'command', command: path.join(dataDir, 'statusline.sh'), padding: 1 } });
    s.disableStatusLine({ platform: 'darwin' });
    expect(read(claudeFile()).statusLine).toBeUndefined();

    const theirs = { type: 'command', command: `'${path.join(home, 'bin', 'my line.sh')}'` };
    seed(claudeFile(), { statusLine: theirs });
    s.disableStatusLine({ platform: 'darwin' });
    expect(read(claudeFile()).statusLine).toEqual(theirs);
  });
});

describe('11: Windows, a user name with a space', () => {
  it('quotes the runner\'s path whole', async () => {
    const { nodeHookCommand } = await import('../../electron/utils/hook-command');
    expect(nodeHookCommand('C:\\Users\\Some User\\AppData\\Local\\Programs\\Tars\\resources\\app.asar.unpacked\\hooks\\tars-hook.mjs', 'on-stop'))
      .toBe('node "C:/Users/Some User/AppData/Local/Programs/Tars/resources/app.asar.unpacked/hooks/tars-hook.mjs" on-stop');
  });

  it('wires Claude on the runner from a folder with a space, and replaces an older Tars\'s bare .sh there', async () => {
    const hooks = tarsHooks('Some User');
    seed(claudeFile(), { hooks: { Stop: [entry(path.join(hooks, 'on-stop.sh'), 30)] } });
    await configureClaude(hooks, 'win32');
    const s = read(claudeFile()).hooks;
    const runner = path.join(hooks, 'tars-hook.mjs').replace(/\\/g, '/');
    expect(commands(s, 'Stop')).toEqual([`node "${runner}" on-stop`]);
    expect(commands(s, 'UserPromptSubmit')).toEqual([`node "${runner}" user-prompt-submit`]);
  });
});

describe('12: one quoting, read back as one shell word', () => {
  const VALUES = ['/a/b', '/Tars Sandbox.app/hooks/on-stop.sh', "/O'Brien/x", '/cost $HOME `id`/x', '/say "hi"/x', "/it's $5 \"x\" y/x", '/tab\there/x', '/new\nline/x'];

  it.each(VALUES)('shellWord(shellQuote(%j)) is the value itself', async value => {
    const { shellQuote, shellWord } = await import('../../electron/utils/shell-quote');
    expect(shellWord(shellQuote(value))).toBe(value);
  });

  it.skipIf(onWindows).each(VALUES)('/bin/sh reads shellQuote(%j) as that one word', async value => {
    const { shellQuote } = await import('../../electron/utils/shell-quote');
    const r = spawnSync('/bin/sh', ['-c', `printf '%s' ${shellQuote(value)}`], { encoding: 'utf8' });
    expect(r.stdout).toBe(value);
  });

  it.each([
    ['"/a/b c"', '/a/b c'],
    ["'/a/b c'", '/a/b c'],
    ['/a/b\\ c', '/a/b c'],
    ['"/a/\\$x \\"q\\" \\\\"', '/a/$x "q" \\'],
    ["'/it'\\''s'", "/it's"],
    ['  /a/b  ', '/a/b'],
  ])('shellWord(%j) is %j', async (command, value) => {
    const { shellWord } = await import('../../electron/utils/shell-quote');
    expect(shellWord(command)).toBe(value);
  });

  it.each([
    '/a/b c', '/a/$HOME', '"/a/$HOME"', '/a/`id`', '"/a/`id`"', "'/a/b", '"/a/b', '/a/b; rm x', '/a/b && x',
    '/a/b | x', '/a/b > x', '/a/*', '~/x', '#x', '', '   ', '/a/b\\',
  ])('shellWord(%j) is not one literal word', async command => {
    const { shellWord } = await import('../../electron/utils/shell-quote');
    expect(shellWord(command)).toBeUndefined();
  });

  it('the providers\' shellQuote is that one function', async () => {
    const shared = await import('../../electron/utils/shell-quote');
    const providers = await import('../../electron/providers/cli-provider');
    expect(providers.shellQuote).toBe(shared.shellQuote);
  });
});

describe('14: a hooks folder that moved at each launch, the old one gone', () => {
  /** A packaged Tars's hooks folder at `appRoot` (the folder that holds app.asar.unpacked), with its probes. */
  function packaged(appRoot: string): string {
    const parent = path.join(appRoot);
    const hooks = hooksIn(path.join(parent, 'app.asar.unpacked'));
    return hooks;
  }
  /** Launch Tars from `hooks`, then quit, and the folder goes (an AppImage unmounted, a translocation ended). */
  async function launchAndVanish(cli: 'claude' | 'gemini', hooks: string, last: boolean) {
    if (cli === 'claude') await configureClaude(hooks, 'darwin');
    else await configureGemini(hooks, 'darwin');
    if (!last) fs.rmSync(path.dirname(path.dirname(hooks)), { recursive: true, force: true });
  }
  const userOwnStop = () => {
    const file = path.join(tmp, `u${n++}`, 'scripts', 'hooks', 'on-stop.sh');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, PROBE, { mode: 0o755 });
    return file;
  };

  const SHAPES: Array<[string, (i: number) => string]> = [
    ['an AppImage mount', i => path.join(tmp, `m${n}-${i}`, `.mount_Tars${'ABC'[i]}x9Q`, 'resources')],
    ['macOS App Translocation', i => path.join(tmp, `v${n}-${i}`, 'AppTranslocation', `6F1C-${i}`, 'd', 'Tars.app', 'Contents', 'Resources')],
    ['a sandbox build that moved', i => path.join(tmp, `s${n}-${i}`, 'release', 'mac-arm64', 'Tars Sandbox.app', 'Contents', 'Resources')],
    ['a Linux package folder', i => path.join(tmp, `o${n}-${i}`, 'opt', 'Tars', 'resources')],
  ];

  for (const cli of ['claude', 'gemini'] as const) {
    it.skipIf(onWindows).each(SHAPES)(`${cli}: three launches from %s leave one working hook per event`, async (_shape, at) => {
      const user = userOwnStop();
      const userEntry = entry(user, 7);
      const file = cli === 'claude' ? claudeFile() : geminiFile();
      const stopType = cli === 'claude' ? 'Stop' : 'AfterAgent';
      seed(file, { hooks: { [stopType]: [userEntry] } });
      let hooks = '';
      for (let i = 0; i < 3; i++) {
        hooks = packaged(at(i));
        await launchAndVanish(cli, hooks, i === 2);
      }
      const table = read(file).hooks;
      const files = cli === 'claude' ? CLAUDE_FILES.map(([t, f]) => [t, f]) : GEMINI_FILES.map(([t, f]) => [t, `gemini/${f}`]);
      for (const [type, rel] of files) {
        const all = commands(table, type).filter(c => c !== user);
        expect(all, type).toHaveLength(1);
        expectRuns(all[0], path.join(hooks, rel));
      }
      expect(table[stopType][0]).toEqual(userEntry);
    });
  }

  it.skipIf(onWindows)('a translocated launch, then the app moved to Applications: one hook per event', async () => {
    const translocated = packaged(path.join(tmp, `t${n++}`, 'private', 'var', 'folders', 'xy', 'T', 'AppTranslocation', 'A1B2', 'd', 'Tars.app', 'Contents', 'Resources'));
    await launchAndVanish('claude', translocated, false);
    const moved = packaged(path.join(tmp, `a${n++}`, 'Applications', 'Tars.app', 'Contents', 'Resources'));
    await launchAndVanish('claude', moved, true);
    const table = read(claudeFile()).hooks;
    for (const [type, file] of CLAUDE_FILES) {
      expect(commands(table, type), type).toHaveLength(1);
      expectRuns(commands(table, type)[0], path.join(moved, file));
    }
  });

  it.skipIf(onWindows).each([
    ['a vanished Dorothy', () => path.join(tmp, `d${n++}`, 'Dorothy.app', 'Contents', 'Resources', 'app.asar.unpacked', 'hooks', 'on-stop.sh')],
    ['a vanished Dorothy AppImage', () => path.join(tmp, `d${n++}`, '.mount_Dorothy1', 'resources', 'app.asar.unpacked', 'hooks', 'on-stop.sh')],
    ['a user\'s own scripts/hooks, gone', () => path.join(tmp, `g${n++}`, 'someone', 'scripts', 'hooks', 'on-stop.sh')],
    ['a vanished Tars-named folder that is not a packaged app', () => path.join(tmp, `g${n++}`, 'Tars', 'hooks', 'on-stop.sh')],
    ['a Tars.app shape under ~/.claude', () => path.join(home, '.claude', 'Tars.app', 'Contents', 'Resources', 'app.asar.unpacked', 'hooks', 'on-stop.sh')],
  ])('never takes %s for Tars\'s', async (_what, place) => {
    const hooks = tarsHooks('Tars Sandbox.app');
    const theirs = entry(`'${place()}'`, 9);
    seed(claudeFile(), { hooks: { Stop: [theirs] } });
    await configureClaude(hooks, 'darwin');
    const s = read(claudeFile()).hooks;
    expect(s.Stop[0]).toEqual(theirs);
    expect(s.Stop).toHaveLength(2);
  });

  it.each([
    ['/Volumes/Gone/Applications/Tars.app/Contents/Resources/app.asar.unpacked/hooks/on-stop.sh', true],
    ['/private/var/folders/x1/T/AppTranslocation/0A1B/d/Tars.app/Contents/Resources/app.asar.unpacked/hooks/on-stop.sh', true],
    ['/Users/me/Downloads/Tars Sandbox.app/Contents/Resources/app.asar.unpacked/hooks/gemini/on-stop.sh', true],
    ['/tmp/.mount_TarsQx81/resources/app.asar.unpacked/hooks/on-stop.sh', true],
    ['/opt/Tars/resources/app.asar.unpacked/hooks/on-stop.sh', true],
    ['C:\\Users\\Some User\\AppData\\Local\\Programs\\Tars\\resources\\app.asar.unpacked\\hooks\\on-stop.sh', true],
    ['/Applications/Dorothy.app/Contents/Resources/app.asar.unpacked/hooks/on-stop.sh', false],
    ['/opt/Other/resources/app.asar.unpacked/hooks/on-stop.sh', false],
    ['/Users/someone/scripts/hooks/on-stop.sh', false],
    ['/Users/someone/Tars/hooks/on-stop.sh', false],
    ['/Users/someone/.claude/Tars.app/Contents/Resources/app.asar.unpacked/hooks/on-stop.sh', false],
  ])('isTarsHooksFile(%s), its folder gone: %s', async (file, ours) => {
    const { isTarsHooksFile } = await import('../../electron/utils/hook-command');
    const rel = file.replace(/\\/g, '/').split('/hooks/')[1];
    expect(isTarsHooksFile(file, rel, path.join(home, '.claude'), path.join(tmp, 'this-app', 'hooks'))).toBe(ours);
  });

  it('Windows: an older Tars\'s bare .sh in a vanished Programs\\Tars is replaced by the runner', async () => {
    const hooks = tarsHooks('Some User');
    const gone = 'C:\\Users\\Some User\\AppData\\Local\\Programs\\Tars\\resources\\app.asar.unpacked\\hooks\\on-stop.sh';
    seed(claudeFile(), { hooks: { Stop: [entry(gone, 30)] } });
    await configureClaude(hooks, 'win32');
    const runner = path.join(hooks, 'tars-hook.mjs').replace(/\\/g, '/');
    expect(commands(read(claudeFile()).hooks, 'Stop')).toEqual([`node "${runner}" on-stop`]);
  });
});
