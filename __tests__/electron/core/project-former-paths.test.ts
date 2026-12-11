import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { formerPathsOf } from '../../../electron/core/project-former-paths';

/**
 * A moved project's former paths (10/12: ~/tars moved to ~/usetars/tars, and its agents lost the kanban tasks Hermes
 * keeps under the old path; JeanBrasse's decision, route B of the project-move notes: Tars reads the former paths, it
 * rewrites nothing in Hermes). They are read from the project's record in the project registry,
 * `~/.tars-private/project-registry.json` (the Audit's M1 on #873: in ~/.tars, which every agent writes without a
 * question, an agent could have named another project's path as its own former one), in the project-move plan's shape:
 * `{ "version": 1, "projects": [{ "path": ..., "formerPaths": [{ "path": ..., "until"?: ..., "moveId"?: ... }] }] }`.
 * `fleet` is the project path of every agent of the fleet, the caller's own included.
 *
 * How this can fail, written before the code:
 * 1. no registry, an unreadable one, or one in another shape throws, or gives a path: a project nobody moved must read
 *    exactly as before, with no former path;
 * 2. another project's record is read as this one's: one whose path only starts the same way (/Users/you/tars-hermes
 *    against /Users/you/tars), or one inside it;
 * 3. the same project spelled with a trailing separator, or in another case on Windows, is not found;
 * 4. the current path, an empty or non-string entry, or a duplicate comes back as a former path; or a former path is
 *    changed (trimmed, normalised) on the way, when Hermes matches a task's tenant as the exact string it was filed with.
 * (11/12, the Audit's M1 and L1 on #873)
 * 5. a former path that is another live project's path, in any spelling, or that holds one or sits inside one, comes
 *    back because it is recorded: the agents of one project would then list, claim, finish and delete another's tasks.
 *    Or the other way, the project's own agents (its worktrees included) make its real former path refused;
 * 6. a former path two projects' records both claim comes back to either: which project it was is then not known;
 * 7. a FIFO at the registry's place blocks the main process (a read waits for a writer for ever), or a folder throws,
 *    or a registry past the cap (1 MiB) is read whole.
 */

const NOW = '/Users/you/usetars/tars';
const BEFORE = '/Users/you/tars';
const DUNE = '/Users/you/dune';
let dir: string;
let file: string;
let feeder: ChildProcess | undefined;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'former-paths-'));
  file = path.join(dir, 'project-registry.json');
});
afterEach(() => {
  feeder?.kill('SIGKILL');
  feeder = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});
const write = (v: unknown) => fs.writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v));
const moved = (...formerPaths: unknown[]) => ({ version: 1, projects: [{ path: NOW, formerPaths: formerPaths.map(p => (typeof p === 'string' ? { path: p } : p)) }] });

describe('1. a project nobody moved has no former path', () => {
  it('reads none, without throwing, from no registry, a broken one, or one in another shape', () => {
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([]);
    for (const bad of ['{not json', '[]', '{}', '{"projects":"x"}', '{"projects":[null,7,{"path":5}]}', '{"projects":[{"path":"/Users/you/usetars/tars","formerPaths":"x"}]}']) {
      write(bad);
      expect(formerPathsOf(NOW, file, [NOW]), bad).toEqual([]);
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
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([BEFORE]);
    expect(formerPathsOf('/Users/you/usetars', file, [NOW])).toEqual([]);
  });
});

describe('3. the same project in another spelling', () => {
  it('is found with a trailing separator', () => {
    write({ version: 1, projects: [{ path: `${NOW}/`, formerPaths: [{ path: BEFORE }] }] });
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([BEFORE]);
  });
  it('is found in another case on Windows', () => {
    write({ version: 1, projects: [{ path: 'C:\\Users\\Demo\\usetars\\Tars', formerPaths: [{ path: 'C:\\Users\\Demo\\Tars' }] }] });
    expect(formerPathsOf('c:\\users\\demo\\usetars\\tars', file, ['C:\\Users\\Demo\\usetars\\Tars'], 'win32')).toEqual(['C:\\Users\\Demo\\Tars']);
  });
});

describe('4. what comes back is each former path once, as recorded', () => {
  it('drops the current path, empty and non-string entries and duplicates, and keeps each one\'s spelling', () => {
    write({ version: 1, projects: [{ path: NOW, formerPaths: [
      { path: BEFORE }, { path: BEFORE }, { path: '' }, { path: 7 }, 'loose', null, { path: NOW }, { path: '/Users/you/Tars Old ' },
    ] }] });
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([BEFORE, '/Users/you/Tars Old ']);
  });
});

describe('5. another live project\'s path is never a former path', () => {
  it('a former path that is another live project\'s path is refused, even when recorded', () => {
    write(moved(BEFORE, DUNE, `${DUNE}/`, '/Users/you', `${DUNE}/src`));
    expect(formerPathsOf(NOW, file, [NOW, DUNE])).toEqual([BEFORE]);
    // The same record, once nobody's project is there any more: each comes back.
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([BEFORE, DUNE, `${DUNE}/`, '/Users/you', `${DUNE}/src`]);
  });

  it('is refused in another spelling on Windows', () => {
    write({ version: 1, projects: [{ path: 'C:\\Users\\Demo\\usetars\\Tars', formerPaths: [
      { path: 'C:\\Users\\Demo\\Tars' }, { path: 'c:\\users\\demo\\dune\\' }, { path: 'C:/Users/Demo' },
    ] }] });
    expect(formerPathsOf('C:\\Users\\Demo\\usetars\\Tars', file, ['C:\\Users\\Demo\\usetars\\Tars', 'C:\\Users\\Demo\\Dune'], 'win32'))
      .toEqual(['C:\\Users\\Demo\\Tars']);
  });

  it('is not refused for the project\'s own agents, a worktree of it, or a move into a folder of the former path', () => {
    write(moved(BEFORE));
    expect(formerPathsOf(NOW, file, [NOW, `${NOW}/`, `${NOW}/.worktrees/a`])).toEqual([BEFORE]);
    const inside = `${BEFORE}/next`;
    write({ version: 1, projects: [{ path: inside, formerPaths: [{ path: BEFORE }] }] });
    expect(formerPathsOf(inside, file, [inside, `${inside}/.worktrees/b`])).toEqual([BEFORE]);
    // ...but another project in that former folder still refuses it.
    expect(formerPathsOf(inside, file, [inside, `${BEFORE}/other`])).toEqual([]);
  });
});

describe('6. a former path two projects claim', () => {
  it('comes back to neither, in any spelling', () => {
    write({ version: 1, projects: [
      { path: NOW, formerPaths: [{ path: BEFORE }, { path: '/Users/you/old-tars' }] },
      { path: '/Users/you/x', formerPaths: [{ path: `${BEFORE}/` }] },
    ] });
    expect(formerPathsOf(NOW, file, [NOW, '/Users/you/x'])).toEqual(['/Users/you/old-tars']);
    expect(formerPathsOf('/Users/you/x', file, [NOW, '/Users/you/x'])).toEqual([]);
  });
});

describe('7. the registry is read only as a regular file, and not past the cap', () => {
  it.skipIf(process.platform === 'win32')('does not wait on a FIFO at its place', () => {
    execFileSync('mkfifo', [file]);
    // A writer that comes late, so a read that waits for one ends instead of hanging the worker: it then reads a
    // registry naming BEFORE, and takes two seconds.
    feeder = spawn('sh', ['-c', 'sleep 2; while :; do printf %s "$0" > "$1"; done', JSON.stringify(moved(BEFORE)), file], { stdio: 'ignore' });
    const started = Date.now();
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('reads nothing from a folder at its place', () => {
    fs.mkdirSync(file);
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([]);
  });

  it('reads nothing from a registry past 1 MiB, and reads one just under it', () => {
    const body = JSON.stringify(moved(BEFORE));
    write(body + ' '.repeat(1024 * 1024 - body.length));
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([BEFORE]);
    write(body + ' '.repeat(1024 * 1024 - body.length + 1));
    expect(formerPathsOf(NOW, file, [NOW])).toEqual([]);
  });
});
