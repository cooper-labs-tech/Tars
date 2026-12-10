import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { formerPathsOf } from '../../../electron/core/project-former-paths';

/**
 * A moved project's former paths (10/12: ~/tars moved to ~/usetars/tars, and its agents lost the kanban tasks Hermes
 * keeps under the old path; JeanBrasse's decision, route B of the project-move notes: Tars reads the former paths, it
 * rewrites nothing in Hermes). They are read from the project's record in the project registry,
 * `~/.tars/project-registry.json`, in the project-move plan's shape:
 * `{ "version": 1, "projects": [{ "path": ..., "formerPaths": [{ "path": ..., "until"?: ..., "moveId"?: ... }] }] }`.
 *
 * How this can fail, written before the code:
 * 1. no registry, an unreadable one, or one in another shape throws, or gives a path: a project nobody moved must read
 *    exactly as before, with no former path;
 * 2. another project's record is read as this one's: one whose path only starts the same way (/Users/you/tars-hermes
 *    against /Users/you/tars), or one inside it;
 * 3. the same project spelled with a trailing separator, or in another case on Windows, is not found;
 * 4. the current path, an empty or non-string entry, or a duplicate comes back as a former path; or a former path is
 *    changed (trimmed, normalised) on the way, when Hermes matches a task's tenant as the exact string it was filed with.
 */

const NOW = '/Users/you/usetars/tars';
const BEFORE = '/Users/you/tars';
let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'former-paths-'));
  file = path.join(dir, 'project-registry.json');
});
const write = (v: unknown) => fs.writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v));

describe('1. a project nobody moved has no former path', () => {
  it('reads none, without throwing, from no registry, a broken one, or one in another shape', () => {
    expect(formerPathsOf(NOW, file)).toEqual([]);
    for (const bad of ['{not json', '[]', '{}', '{"projects":"x"}', '{"projects":[null,7,{"path":5}]}', '{"projects":[{"path":"/Users/you/usetars/tars","formerPaths":"x"}]}']) {
      write(bad);
      expect(formerPathsOf(NOW, file), bad).toEqual([]);
    }
  });
});

describe('2. only this project\'s record is read', () => {
  it('skips a project whose path only starts the same way, and one inside it', () => {
    write({ version: 1, projects: [
      { path: `${NOW}-hermes`, formerPaths: [{ path: '/Users/you/elsewhere' }] },
      { path: `${NOW}/sub`, formerPaths: [{ path: '/Users/you/old-sub' }] },
      { path: NOW, formerPaths: [{ path: BEFORE, until: '2026-12-10T23:00:00.000Z', moveId: 'm-1' }] },
    ] });
    expect(formerPathsOf(NOW, file)).toEqual([BEFORE]);
    expect(formerPathsOf('/Users/you/usetars', file)).toEqual([]);
  });
});

describe('3. the same project in another spelling', () => {
  it('is found with a trailing separator', () => {
    write({ version: 1, projects: [{ path: `${NOW}/`, formerPaths: [{ path: BEFORE }] }] });
    expect(formerPathsOf(NOW, file)).toEqual([BEFORE]);
  });
  it('is found in another case on Windows', () => {
    write({ version: 1, projects: [{ path: 'C:\\Users\\Demo\\usetars\\Tars', formerPaths: [{ path: 'C:\\Users\\Demo\\Tars' }] }] });
    expect(formerPathsOf('c:\\users\\demo\\usetars\\tars', file, 'win32')).toEqual(['C:\\Users\\Demo\\Tars']);
  });
});

describe('4. what comes back is each former path once, as recorded', () => {
  it('drops the current path, empty and non-string entries and duplicates, and keeps each one\'s spelling', () => {
    write({ version: 1, projects: [{ path: NOW, formerPaths: [
      { path: BEFORE }, { path: BEFORE }, { path: '' }, { path: 7 }, 'loose', null, { path: NOW }, { path: '/Users/you/Tars Old ' },
    ] }] });
    expect(formerPathsOf(NOW, file)).toEqual([BEFORE, '/Users/you/Tars Old ']);
  });
});
