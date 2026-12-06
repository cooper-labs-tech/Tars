import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What the template pages read when a template or team template call fails (electron/handlers/template-handlers.ts,
 * team-template-handlers.ts): template:list, create, update, delete, export, import, duplicate, and
 * teamTemplate:list, create, delete.
 *
 * Each reads and writes its store under ~/.tars. What fs throws there names the store's path, under the home, and
 * an errno; the page shows the answer's `error` as it is.
 *
 * How this can fail, written before the code:
 * 1. a channel answers with fs's message: the home's path and the errno reach the page;
 * 2. the cause dropped: the page says it failed and not why, when Tars can say it (the system did not allow it,
 *    the disk is full), or the code the window can act on is missing from the answer;
 * 3. a cause Tars has no words for said in fs's words rather than not at all;
 * 4. the error not in the log: nobody can find what happened;
 * 5. a list that fails takes the built-ins with it: the page has nothing to show;
 * 6. over-correction: the role a team member asks for, refused by agent-role.ts in a sentence of Tars's (a
 *    Refusal), swallowed into the channel's own sentence.
 *
 * fs is stood in for by itself, with one difference: the call a test names throws what the test planted, once the
 * test has set up what it needs. One case runs on the real fs alone: a store the system will not write.
 */

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<Record<string, unknown>>>(),
  fail: { at: '', err: null as unknown },
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<Record<string, unknown>>) => { h.handlers.set(channel, fn); } },
}));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const planted = <T extends (...args: never[]) => unknown>(name: string, fn: T) => ((...args: Parameters<T>) => {
    if (h.fail.at === name) throw h.fail.err;
    return fn(...args);
  }) as T;
  const mkdirSync = planted('mkdirSync', actual.mkdirSync);
  const writeFileSync = planted('writeFileSync', actual.writeFileSync);
  return { ...actual, default: { ...actual, mkdirSync, writeFileSync }, mkdirSync, writeFileSync };
});

import { registerTemplateHandlers } from '../../../electron/handlers/template-handlers';
import { registerTeamTemplateHandlers, BUILTIN_TEAM_TEMPLATES } from '../../../electron/handlers/team-template-handlers';
import { BUILTIN_TEMPLATES } from '../../../electron/constants/builtin-templates';

const call = (channel: string, ...args: unknown[]) => {
  const fn = h.handlers.get(channel);
  if (!fn) throw new Error(`${channel} is not registered`);
  return fn({}, ...args);
};

const HOME = os.homedir();
const DATA = path.join(HOME, '.tars');
const STORE = path.join(DATA, 'templates.json');

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fs.rmSync(DATA, { recursive: true, force: true });
  h.handlers.clear();
  h.fail.at = '';
  h.fail.err = null;
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  registerTemplateHandlers();
  registerTeamTemplateHandlers();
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

/** What fs can throw at the store: [what, the error, the clause Tars adds, its code, words of it the page must not show]. */
const CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${STORE}'`), { code: 'EACCES', errno: -13, syscall: 'open', path: STORE }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'templates.json']],
  ['a full disk',
    () => Object.assign(new Error(`ENOSPC: no space left on device, write '${STORE}'`), { code: 'ENOSPC', errno: -28, syscall: 'write', path: STORE }),
    ': the disk is full', 'disk-full', ['ENOSPC', 'no space left', 'templates.json']],
  ['a path and a JSON snippet with a key, and no cause Tars can name',
    () => new Error(`could not keep ${STORE}: ..."apiKey":"sk-planted-0042"...`),
    '', undefined, ['apiKey', 'sk-planted-0042', 'templates.json']],
];

const file = (...templates: unknown[]) => ({ version: 1, kind: 'tars.agent-template', exportedAt: '2026-12-06T00:00:00Z', templates });
const made = async (channel: string, input: unknown, key: string) => ((await call(channel, input))[key] as { id: string }).id;

/**
 * Each channel: [channel, what it is given (made before the failure is planted), the fs call it fails at, Tars's
 * sentence, the rest of its answer]. A list and an export fail where the store's folder is made: ~/.tars is gone.
 */
const CHANNELS: Array<[string, () => Promise<unknown[]>, string, string, Record<string, unknown>]> = [
  ['template:list', async () => [], 'mkdirSync', 'Tars could not read the templates.',
    { templates: BUILTIN_TEMPLATES.map(b => ({ ...b, overridden: false })) }],
  ['template:create', async () => [{ displayName: 'Shipper' }], 'writeFileSync', 'Tars could not save the template.', { success: false }],
  ['template:update', async () => [{ id: BUILTIN_TEMPLATES[0].id, displayName: 'Renamed' }], 'writeFileSync',
    'Tars could not save the changes.', { success: false }],
  ['template:delete', async () => [await made('template:create', { displayName: 'Shipper' }, 'template')], 'writeFileSync',
    'Tars could not delete the template.', { success: false }],
  ['template:export', async () => [[]], 'mkdirSync', 'Tars could not export the templates.', { success: false }],
  ['template:import', async () => [file({ displayName: 'Shipper' })], 'writeFileSync', 'Tars could not import the templates.', { success: false }],
  ['template:duplicate', async () => [BUILTIN_TEMPLATES[0].id], 'writeFileSync', 'Tars could not duplicate the template.', { success: false }],
  ['teamTemplate:list', async () => [], 'mkdirSync', 'Tars could not read the teams.', { teams: BUILTIN_TEAM_TEMPLATES }],
  ['teamTemplate:create', async () => [{ name: 'Crew', members: [{ name: 'Dev' }] }], 'writeFileSync', 'Tars could not save the team.', { success: false }],
  ['teamTemplate:delete', async () => [await made('teamTemplate:create', { name: 'Crew', members: [{ name: 'Dev' }] }, 'team')], 'writeFileSync',
    'Tars could not delete the team.', { success: false }],
];

const CASES = CHANNELS.flatMap(([channel, given, at, sentence, rest]) =>
  CARRIERS.map(([what, planted, clause, code, words]) => [channel, what, given, at, sentence, rest, planted, clause, code, words] as const));

describe('what the template pages read when a call fails', () => {
  it.each(CASES)('%s, on %s: its own sentence, the clause and code when they fit, the error in the log',
    async (channel, _what, given, at, sentence, rest, planted, clause, code, words) => {
      const args = await given();
      const err = planted();
      h.fail = { at, err };
      const answer = await call(channel, ...args);
      expect(answer).toEqual({ ...rest, error: `${sentence.replace(/\.$/, '')}${clause}.`, ...(code ? { code } : {}) });
      holdsNone(answer.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it('6. passes the role\'s refusal word for word', async () => {
    expect(await call('teamTemplate:create', { name: 'Crew', members: [{ name: 'Dev', role: 'admin' }] }))
      .toEqual({ success: false, error: 'Invalid role: admin' });
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a store the system will not write, on the real fs', () => {
  it('is said in Tars\'s words, the errno in the log', async () => {
    expect((await call('template:create', { displayName: 'First' })).success).toBe(true);
    fs.chmodSync(STORE, 0o400);
    try {
      const answer = await call('template:create', { displayName: 'Second' });
      expect(answer).toEqual({ success: false, error: 'Tars could not save the template: the system did not allow it.', code: 'denied' });
      holdsNone(answer.error, 'EACCES', 'templates.json');
      expect(logged()).toMatch(/EACCES/);
    } finally {
      fs.chmodSync(STORE, 0o600);
    }
  });
});
