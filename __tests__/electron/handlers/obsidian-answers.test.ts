import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What the Memory page reads when Tars cannot add or remove an Obsidian vault, or save a note in one
 * (electron/handlers/obsidian-handlers.ts): obsidian:addVault, writeFile and removeVault.
 *
 * How this can fail, written before the code:
 * 1. a channel answers with the error's own message: the note's path under the home and an errno, or the text around
 *    a broken setting quoted by JSON.parse, reach the page;
 * 2. the cause dropped, or its code missing;
 * 3. a cause Tars has no words for said in the error's words rather than not at all;
 * 4. the error not in the log;
 * 5. over-correction: the answers given on purpose (a vault not registered, a file outside the vault) changed.
 *
 * The settings are stood in for: setting them throws what a test plants. A note is written for real, in a vault in
 * the test's home.
 */

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<Record<string, unknown>>>(),
  fail: null as unknown,
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<Record<string, unknown>>) => { h.handlers.set(channel, fn); } },
}));

import { registerObsidianHandlers } from '../../../electron/handlers/obsidian-handlers';
import type { AppSettings } from '../../../electron/types';

const call = (channel: string, ...args: unknown[]) => {
  const fn = h.handlers.get(channel);
  if (!fn) throw new Error(`${channel} is not registered`);
  return fn({}, ...args);
};

const HOME = os.homedir();
const VAULT = fs.mkdtempSync(path.join(HOME, 'notes-'));
const SETTINGS = path.join(HOME, '.tars', 'app-settings.json');
let settings = { obsidianVaultPaths: [VAULT] } as unknown as AppSettings;

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.handlers.clear();
  h.fail = null;
  settings = { obsidianVaultPaths: [VAULT] } as unknown as AppSettings;
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  registerObsidianHandlers({
    getAppSettings: () => settings,
    setAppSettings: (next: AppSettings) => {
      if (h.fail) throw h.fail;
      settings = next;
    },
    saveAppSettings: () => {},
  });
});
afterEach(() => {
  errored.mockRestore();
  warned.mockRestore();
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(HOME);
  for (const p of planted) expect(text).not.toContain(p);
}

/** What setting the settings can throw: [what, the error, the clause Tars adds, its code, words the page must not show]. */
const CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${SETTINGS}'`), { code: 'EACCES', errno: -13, syscall: 'open', path: SETTINGS }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'app-settings.json']],
  ['a JSON snippet with a key and its value',
    () => new SyntaxError('Unexpected token \'p\', ..."apiKey":"sk-planted-0042"... is not valid JSON'),
    ': what it read was not valid', 'malformed', ['apiKey', 'sk-planted-0042', 'Unexpected token']],
  ['a path under the home, and no cause Tars can name',
    () => new Error(`could not rename ${SETTINGS}.tmp over ${SETTINGS}`),
    '', undefined, ['rename', 'app-settings.json']],
];

/** Each channel that changes the settings: [channel, its arguments, Tars's sentence, the rest of its answer]. */
const CHANNELS: Array<[string, unknown[], string, Record<string, unknown>]> = [
  ['obsidian:addVault', [path.join(HOME, 'other-notes')], 'Tars could not add the vault.', { success: false }],
  ['obsidian:removeVault', [VAULT], 'Tars could not remove the vault.', { success: false }],
];

const CASES = CHANNELS.flatMap(([channel, args, sentence, rest]) =>
  CARRIERS.map(([what, planted, clause, code, words]) => [channel, what, args, sentence, rest, planted, clause, code, words] as const));

describe('what the Memory page reads when an Obsidian call fails', () => {
  it.each(CASES)('%s, on %s: its own sentence, the clause and code when they fit, the error in the log',
    async (channel, _what, args, sentence, rest, planted, clause, code, words) => {
      const err = planted();
      h.fail = err;
      const answer = await call(channel, ...args);
      expect(answer).toEqual({ ...rest, error: `${sentence.replace(/\.$/, '')}${clause}.`, ...(code ? { code } : {}) });
      holdsNone(answer.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it('5. keeps the answers given on purpose', async () => {
    expect(await call('obsidian:writeFile', path.join(VAULT, 'a.md'), 'x', path.join(HOME, 'unknown-vault')))
      .toEqual({ error: 'Vault path not registered' });
    expect(await call('obsidian:writeFile', path.join(HOME, 'elsewhere.md'), 'x', VAULT))
      .toEqual({ error: 'File path is outside vault' });
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a note the system will not write', () => {
  it('is said in Tars\'s sentence with the clause and code, the error in the log', async () => {
    const note = path.join(VAULT, 'locked.md');
    fs.writeFileSync(note, 'before');
    fs.chmodSync(note, 0o444);
    try {
      const answer = await call('obsidian:writeFile', note, 'after', VAULT);
      expect(answer).toEqual({ error: 'Tars could not save this note: the system did not allow it.', code: 'denied' });
      holdsNone(answer.error, 'EACCES', 'locked.md');
      expect(logged()).toMatch(/EACCES/);
      expect(fs.readFileSync(note, 'utf-8')).toBe('before');
    } finally {
      fs.chmodSync(note, 0o644);
    }
  });
});
