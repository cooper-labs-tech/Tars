/**
 * Deleting an agent or a chat keeps a worktree something else still uses (BAC-648, the owner's decision of 10/12,
 * after T3 Code's #52039, #52116 and #49599). Tars kept a worktree only when another agent's worktreePath was exactly
 * the same folder; `git worktree remove --force` then deleted everything under it, whoever worked there.
 *
 * How it fails, written before the code (2026-12-11):
 * 1. Another agent works in a folder inside the worktree (a sub-folder, or a worktree nested in it: New agent on
 *    branch feat/x/y puts it in .worktrees/feat/x/y): its files go with the removal.
 * 2. A chat's runner works in it, or inside it: the chat is left with no folder.
 * 3. A project of the Projects list (~/.tars/projects.json) is the worktree, or a folder inside it (T3 Code's #52039,
 *    case A): its files go, and the project points at nothing.
 * 4. Another agent's project, or its second project (secondaryProjectPath), is the worktree or inside it.
 * 5. A link: a project added through a symbolic link that points into the worktree (#52116) is compared as written,
 *    outside it, and missed. And the reverse: the agent's worktree recorded through a link, the user by its real path.
 * 6. Over-correction: a sibling whose name starts with the worktree's (feat-x and feat-x2) is taken as inside it; the
 *    project the worktree belongs to (its parent) is taken as a user; the agent deleted is taken as its own user.
 * 7. Windows: case and separators differ between two spellings of one folder (C:\Repo\.worktrees\x and
 *    c:/repo/.worktrees/x/sub), and the user is missed.
 * 8. macOS: a volume that ignores case (APFS by default) takes /Users/a/Repo and /users/a/repo for one folder, and the
 *    user is missed.
 * 9. Another agent starts using the worktree while the deletion awaits (its terminal ending, its work being saved):
 *    the check made at the start passed, and the removal goes on (#49599). It must be made again right before git.
 * 10. A user's folder no longer on disk, or a projects.json that cannot be read, throws: the deletion must go on, and
 *    compare what it can.
 * 11. The answer says the worktree was kept, but not who uses it and where.
 *
 * userInside is pure (its realpath and platform are given); the rest drives removeAgent with the real git on a
 * repository in a throwaway folder.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

const { tmpHome } = vi.hoisted(() => ({
  tmpHome: `${process.env.TMPDIR?.replace(/\/$/, '') || '/tmp'}/tars-wt-users-${process.pid}-${Date.now()}`,
}));
const { joinDuringSave } = vi.hoisted(() => ({ joinDuringSave: { run: undefined as undefined | (() => void) } }));

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => tmpHome, default: { ...actual, homedir: () => tmpHome } };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => tmpHome, getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.8', getName: () => 'Tars', on: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
}));
// Case 9: another agent arrives while the work is being saved, after the first check.
vi.mock('../../../electron/services/save-worktree-work', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/services/save-worktree-work')>();
  return {
    ...actual,
    saveUncommittedWork: async (...args: Parameters<typeof actual.saveUncommittedWork>) => {
      joinDuringSave.run?.();
      return actual.saveUncommittedWork(...args);
    },
  };
});
vi.setConfig({ testTimeout: 30_000 });

import { userInside } from '../../../electron/core/worktree-users';
import { removeAgent } from '../../../electron/core/agent-remove';
import { agents } from '../../../electron/core/agent-manager';
import type { AgentStatus } from '../../../electron/types';

const asWritten = (p: string) => p;

describe('userInside', () => {
  const users = (...folders: string[]) => folders.map((folder, i) => ({ who: `user ${i}`, folder }));

  it('1. a folder inside the worktree, or the worktree itself, is a user', () => {
    expect(userInside('/r/.worktrees/x', users('/r/.worktrees/x/sub'), 'linux', asWritten)?.who).toBe('user 0');
    expect(userInside('/r/.worktrees/x', users('/r/.worktrees/x/'), 'linux', asWritten)?.who).toBe('user 0');
    expect(userInside('/r/.worktrees/x', users('/r/.worktrees/x/a/../b'), 'linux', asWritten)?.who).toBe('user 0');
  });

  it('6. a sibling sharing its prefix, and the project it belongs to, are not', () => {
    expect(userInside('/r/.worktrees/x', users('/r/.worktrees/x2', '/r', '/r/.worktrees', '/elsewhere'), 'linux', asWritten)).toBeUndefined();
  });

  it('5. a link that leads into the worktree, and a worktree recorded through a link', () => {
    const links: Record<string, string> = { '/home/a/linked': '/r/.worktrees/x/pkg', '/home/a/wt-link': '/r/.worktrees/x' };
    const real = (p: string) => links[p] ?? p;
    expect(userInside('/r/.worktrees/x', users('/home/a/linked'), 'linux', real)?.folder).toBe('/home/a/linked');
    expect(userInside('/home/a/wt-link', users('/r/.worktrees/x/sub'), 'linux', real)?.who).toBe('user 0');
  });

  it('7. Windows: case, separators and a trailing separator do not count', () => {
    expect(userInside('C:\\Repo\\.worktrees\\X', users('c:/repo/.worktrees/x/sub'), 'win32', asWritten)?.who).toBe('user 0');
    expect(userInside('C:\\Repo\\.worktrees\\X', users('C:\\REPO\\.WORKTREES\\X\\'), 'win32', asWritten)?.who).toBe('user 0');
    expect(userInside('C:\\Repo\\.worktrees\\X', users('C:\\Repo\\.worktrees\\X2', 'D:\\Repo\\.worktrees\\X'), 'win32', asWritten)).toBeUndefined();
  });

  it('8. macOS: case does not count, as on its default volumes', () => {
    expect(userInside('/Users/a/Repo/.worktrees/x', users('/users/a/repo/.worktrees/X/sub'), 'darwin', asWritten)?.who).toBe('user 0');
  });

  it('10. a folder realpath cannot read is compared as written', () => {
    const throws = (p: string) => { throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }); };
    expect(userInside('/r/.worktrees/x', users('/r/.worktrees/x/gone'), 'linux', throws)?.who).toBe('user 0');
    expect(userInside('/r/.worktrees/x', users('/r/other'), 'linux', throws)).toBeUndefined();
  });
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const projectsFile = path.join(tmpHome, '.tars', 'projects.json');
let repo: string;
let wt: string;

function agent(id: string, name: string, fields: Partial<AgentStatus>): void {
  agents.set(id, { id, name, status: 'running', projectPath: repo, skills: [], output: [], lastActivity: '', ...fields } as unknown as AgentStatus);
}

beforeEach(() => {
  fs.mkdirSync(path.dirname(projectsFile), { recursive: true });
  fs.rmSync(projectsFile, { force: true });
  repo = path.join(fs.realpathSync(fs.mkdtempSync(path.join(tmpHome, 'repo-'))), 'project');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t.example');
  git(repo, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
  wt = path.join(repo, '.worktrees', 'feat-x');
  git(repo, 'worktree', 'add', '-q', wt, '-b', 'feat/x');
  fs.mkdirSync(path.join(wt, 'pkg'));
  fs.writeFileSync(path.join(wt, 'pkg', 'work.txt'), 'uncommitted\n');
  agent('w1', 'Backend Engineer', { status: 'idle', worktreePath: wt, branchName: 'feat/x' });
});

afterEach(() => {
  joinDuringSave.run = undefined;
  agents.clear();
});

const keptBecause = async () => {
  const removed = await removeAgent('w1');
  expect(agents.has('w1')).toBe(false);
  expect(fs.readFileSync(path.join(wt, 'pkg', 'work.txt'), 'utf8')).toBe('uncommitted\n');
  expect(removed.savedTo).toBeUndefined();
  return removed.worktreeKept;
};

describe('deleting an agent keeps a worktree something else uses', () => {
  it('1, 11. another agent working in a folder inside it, named with where', async () => {
    agent('w2', 'Frontend Engineer', { worktreePath: path.join(wt, 'pkg') });
    expect(await keptBecause()).toBe(`Frontend Engineer works in ${path.join(wt, 'pkg')}, so its worktree was kept at ${wt}`);
  });

  it('2. a chat\'s runner working in it', async () => {
    agent('c1', 'Chat 1a2b3c4d', { kind: 'chat', chatId: '1a2b3c4d', worktreePath: wt });
    expect(await keptBecause()).toBe(`the chat run by Chat 1a2b3c4d works in ${wt}, so its worktree was kept at ${wt}`);
  });

  it('3. a project of the Projects list rooted in it', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify([repo, path.join(wt, 'pkg')]));
    expect(await keptBecause()).toBe(`the project ${path.join(wt, 'pkg')} works in ${path.join(wt, 'pkg')}, so its worktree was kept at ${wt}`);
  });

  it('4. another agent whose project, or second project, is inside it', async () => {
    agent('w2', 'Other Project', { projectPath: path.join(wt, 'pkg') });
    expect(await keptBecause()).toMatch(/^Other Project works in /);
    agents.clear();
    agent('w1', 'Backend Engineer', { status: 'idle', worktreePath: wt, branchName: 'feat/x' });
    agent('w3', 'Second', { projectPath: '/elsewhere', secondaryProjectPath: wt });
    expect(await keptBecause()).toBe(`Second works in ${wt}, so its worktree was kept at ${wt}`);
  });

  it.skipIf(process.platform === 'win32')('5. a project added through a link that leads into it', async () => {
    const link = path.join(path.dirname(repo), 'linked-pkg');
    fs.symlinkSync(path.join(wt, 'pkg'), link);
    fs.writeFileSync(projectsFile, JSON.stringify([link]));
    expect(await keptBecause()).toBe(`the project ${link} works in ${link}, so its worktree was kept at ${wt}`);
  });

  it('9. another agent arriving while its work is being saved: checked again right before git', async () => {
    joinDuringSave.run = () => agent('late', 'Late Comer', { worktreePath: path.join(wt, 'pkg') });
    const removed = await removeAgent('w1');
    expect(removed.worktreeKept).toBe(`Late Comer works in ${path.join(wt, 'pkg')}, so its worktree was kept at ${wt}`);
    expect(fs.readFileSync(path.join(wt, 'pkg', 'work.txt'), 'utf8')).toBe('uncommitted\n');
  });

  it('6, 10. over-correction: the parent project, a sibling, a folder gone and an unreadable projects.json keep nothing', async () => {
    fs.writeFileSync(projectsFile, '{ not json');
    agent('w2', 'Main', { projectPath: repo });
    agent('w3', 'Sibling', { worktreePath: `${wt}2` });
    agent('w4', 'Gone', { worktreePath: path.join(repo, 'gone') });

    const removed = await removeAgent('w1');

    expect(removed.worktreeKept).toBeUndefined();
    expect(fs.existsSync(wt)).toBe(false);
  });
});
