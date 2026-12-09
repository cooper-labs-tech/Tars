import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What the Vault's project folders answer the window when the system refuses (electron/services/vault-project-files.ts):
 * a folder of a place looked at, a subfolder's or a place's list, a folder counted in a list, a file opened, a file
 * saved. The window shows each answer as it is.
 *
 * How this can fail, written before the code:
 * 1. a folder of a place the system will not let Tars look at answers the errno code (EACCES) or the error's message (a
 *    path under the home) in its sentence, or hands the window an `errno` field, which it never reads, even for a
 *    folder that is gone;
 * 2. a subfolder's list or a place's list that cannot be read: the same;
 * 3. a folder of a list that cannot be counted holds the errno code or the message as its `error`: it must say why in
 *    words ("it could not be read" when Tars has none), and still be said, never dropped nor shown as empty;
 * 4. a file that cannot be opened answers "It could not be read: <errno or message>";
 * 5. a save that fails answers "Could not save: <errno or message> on <name>": it must name the file and the cause in
 *    words (the disk is full, the system did not allow it);
 * 6. the cause dropped where Tars has words for it, or a clause where it has none (too many files open, an error with
 *    no code);
 * 7. the error not in the log, or logged at error level, where error reports take it: a folder or a file the system
 *    refuses is no fault of Tars's;
 * 8. over-correction: what is gone keeps its own answer (a folder "is no longer there.", a file "This file is no longer
 *    there."), and what the Vault refuses on purpose (a heavy folder, a link) keeps its words.
 *
 * The folders are real, under the test's home; `fs` throws what a test plants when one call reaches one path.
 */

const h = vi.hoisted(() => ({ plant: null as null | { call: string; at: string; err: unknown } }));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  /** `name`, which throws what the test planted when any of its arguments names the planted path. */
  const failing = (name: 'lstatSync' | 'readdirSync' | 'openSync' | 'renameSync') => (...args: unknown[]) => {
    const p = h.plant;
    if (p && p.call === name && args.some(a => String(a) === p.at)) throw p.err;
    return (actual[name] as (...a: unknown[]) => unknown)(...args);
  };
  const mocked = { ...actual, lstatSync: failing('lstatSync'), readdirSync: failing('readdirSync'), openSync: failing('openSync'), renameSync: failing('renameSync') };
  return { ...mocked, default: mocked };
});

import { DATA_DIR } from '../../../electron/constants';
import { ensureProjectFiles } from '../../../electron/utils/project-files';
import { listProjectFiles, listProjectPlace, readProjectFile, writeProjectFile } from '../../../electron/services/vault-project-files';

let key: string;
/** The project's folder where it really is: what the Vault looks at. */
let real: string;
let warned: ReturnType<typeof vi.spyOn>;
let errored: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.plant = null;
  fs.rmSync(path.join(DATA_DIR, 'project-files'), { recursive: true, force: true });
  const project = path.join(os.homedir(), 'projects', 'harbor');
  fs.mkdirSync(project, { recursive: true });
  const dir = ensureProjectFiles(project).dir!;
  key = path.basename(dir);
  fs.mkdirSync(path.join(dir, 'reports', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'reports', 'a.md'), '# a');
  real = fs.realpathSync.native(dir);
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  h.plant = null;
  warned.mockRestore();
  errored.mockRestore();
});

/** Everything Tars logged, as text. */
const logged = () => [...warned.mock.calls, ...errored.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(os.homedir());
  for (const p of planted) expect(text).not.toContain(p);
}

type Carrier = [string, (at: string) => Error, string, string[]];
/** What the system can throw at a path: [what, the error, Tars's words for it, words the window must not read]. */
const CARRIERS: Carrier[] = [
  ['the system refusing',
    at => Object.assign(new Error(`EACCES: permission denied, scandir '${at}'`), { code: 'EACCES', errno: -13, syscall: 'scandir', path: at }),
    'the system did not allow it', ['EACCES', 'permission denied', 'scandir']],
  ['an argument Tars passed wrongly, which Tars has no words for (EMFILE is named since QA\'s F1 on #847)',
    at => Object.assign(new Error(`EINVAL: invalid argument, scandir '${at}'`), { code: 'EINVAL', errno: -22, syscall: 'scandir', path: at }),
    '', ['EINVAL', 'invalid argument']],
  ['an error with no code, naming a path',
    () => new Error(`gone while read, see ${os.homedir()}/.ssh/id_ed25519`),
    '', ['gone while read', '.ssh']],
];

/** Each answer: [what, the call that fails, where under the project's folder, the call the window makes, its code, Tars's sentence]. */
const SITES: Array<[string, string, string[], () => unknown, string, string]> = [
  ['a folder of a place looked at', 'lstatSync', ['reports', 'deep'], () => listProjectPlace(key, ['reports', 'deep']), 'unreadable', 'deep could not be read'],
  ['a subfolder\'s list', 'readdirSync', ['reports'], () => listProjectFiles(key, 'reports'), 'unreadable', 'reports could not be read'],
  ['a place\'s list', 'readdirSync', ['reports', 'deep'], () => listProjectPlace(key, ['reports', 'deep']), 'unreadable', 'deep could not be read'],
  ['a file opened', 'openSync', ['reports', 'a.md'], () => readProjectFile(key, ['reports'], 'a.md'), 'unreadable', 'It could not be read'],
];
const CASES = SITES.flatMap(site => CARRIERS.map(carrier => [site[0], carrier[0], site, carrier] as const));

/** What a save can meet: [what, the error, Tars's words for it, words the window must not read]. */
const SAVES: Carrier[] = [
  ['a full disk',
    at => Object.assign(new Error(`ENOSPC: no space left on device, rename '${at}.tmp' -> '${at}'`), { code: 'ENOSPC', errno: -28, syscall: 'rename', path: at }),
    'the disk is full', ['ENOSPC', 'no space left', 'rename']],
  ['the system refusing',
    at => Object.assign(new Error(`EACCES: permission denied, rename '${at}.tmp' -> '${at}'`), { code: 'EACCES', errno: -13, syscall: 'rename', path: at }),
    'the system did not allow it', ['EACCES', 'permission denied', 'rename']],
  ['an error with no code, naming a path',
    () => new Error(`gone while written, see ${os.homedir()}/.ssh/id_ed25519`),
    '', ['gone while written', '.ssh']],
];

describe('what the Vault says when the system refuses', () => {
  it.each(CASES)('1, 2, 4, 6, 7. %s, on %s: the sentence, the clause in words, no errno, the log',
    (_site, _what, [, call, under, answer, code, sentence], [, planted, words, banned]) => {
      const at = path.join(real, ...under);
      const err = planted(at);
      h.plant = { call, at, err };
      const said = answer();
      expect(said).toEqual({ code, error: `${sentence}${words ? `: ${words}` : ''}.` });
      holdsNone((said as { error: string }).error, ...banned);
      expect(logged()).toContain(err.message);
      expect(errored).not.toHaveBeenCalled();
    });

  it.each(CARRIERS)('3, 6, 7. a folder counted in a list, on %s: why in words, still said, the log', (_what, planted, words, banned) => {
    const at = path.join(real, 'reports', 'deep');
    const err = planted(at);
    h.plant = { call: 'readdirSync', at, err };
    const listed = listProjectPlace(key, ['reports']);
    if ('error' in listed) throw new Error(listed.error);
    const deep = listed.entries.find(e => e.name === 'deep');
    expect(deep).toEqual({ name: 'deep', type: 'folder', error: words || 'it could not be read' });
    holdsNone((deep as { error: string }).error, ...banned);
    expect(listed.entries.map(e => e.name)).toEqual(['deep', 'a.md']);
    expect(logged()).toContain(err.message);
    expect(errored).not.toHaveBeenCalled();
  });

  it.each(SAVES)('5, 6, 7. a save, on %s: the file named, the clause in words, the log', (_what, planted, words, banned) => {
    const at = path.join(real, 'reports', 'new.md');
    const err = planted(at);
    h.plant = { call: 'renameSync', at, err };
    const said = writeProjectFile(key, ['reports'], 'new.md', '# new', null);
    expect(said).toEqual({ code: 'unwritable', error: `Could not save new.md${words ? `: ${words}` : ''}.` });
    holdsNone((said as { error: string }).error, ...banned);
    expect(fs.existsSync(at)).toBe(false);
    expect(logged()).toContain(err.message);
    expect(errored).not.toHaveBeenCalled();
  });

  it('1, 8. what is gone, and what the Vault refuses on purpose, keep their words, with no errno', () => {
    expect(listProjectPlace(key, ['reports', 'gone'])).toEqual({ code: 'no_folder', error: `${key}/reports/gone is no longer there.` });
    expect(readProjectFile(key, ['reports'], 'gone.md')).toEqual({ code: 'not_found', error: 'This file is no longer there.' });
    expect(listProjectPlace(key, ['node_modules'])).toEqual({ code: 'heavy', error: 'node_modules is not opened: it holds what tools rebuild, not what agents write.' });
    fs.symlinkSync(os.homedir(), path.join(real, 'reports', 'home'), 'junction');
    expect(listProjectPlace(key, ['reports', 'home'])).toEqual({ code: 'link', error: 'home is a link: the Vault does not follow it.' });
  });
});
