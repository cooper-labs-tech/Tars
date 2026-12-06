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

describe('what the Vault says when the system refuses', () => {
  it.todo('1, 2, 4, 6, 7. a folder of a place, a list, a file opened: the sentence, the clause in words, no errno, the log');
  it.todo('3, 6, 7. a folder counted in a list: why in words, still said, the log');
  it.todo('5, 6, 7. a save: the file named, the clause in words, the log');
  it.todo('1, 8. what is gone, and what the Vault refuses on purpose, keep their words, with no errno');
});
