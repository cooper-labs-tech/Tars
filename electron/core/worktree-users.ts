import * as fs from 'fs';
import * as path from 'path';
import { DATA_DIR } from '../constants';
import { isUnder, samePath } from '../platform/path-compare';
import type { AgentStatus } from '../types';

/**
 * Who still uses a worktree an agent's deletion would remove (BAC-648, after T3 Code's #52039, #52116 and #49599):
 * `git worktree remove --force` deletes everything under the folder, so anything that works in it, or in a folder
 * inside it, loses its files. Tars kept a worktree only when another agent's worktreePath was the very same folder.
 */

/** Something that works in a folder, and how a sentence names it. */
export interface FolderUser {
  who: string;
  folder: string;
}

const realOf = (p: string): string => fs.realpathSync.native(p);

/** A folder's spellings: as written (resolved, `..` folded) and after its links, when it can be read. */
function spellings(p: string, platform: NodeJS.Platform, realpath: (p: string) => string): string[] {
  const written = platform === 'win32' ? path.win32.resolve(p) : path.posix.resolve(p);
  const out = [written];
  try { out.push(realpath(p)); } catch { /* gone or unreadable: as written only */ }
  // macOS volumes ignore case by default: one folder may be written two ways. Keeping a worktree on a volume that
  // does not is the safe side.
  return platform === 'darwin' ? out.map(s => s.toLowerCase()) : out;
}

/**
 * The first user whose folder is the worktree or inside it, compared as written and after links on both sides (a
 * project added through a link that leads into the worktree), case and separators folded where the system folds them
 * (path-compare.ts). Its parent and its siblings are not inside it.
 */
export function userInside(
  worktree: string,
  users: FolderUser[],
  platform: NodeJS.Platform = process.platform,
  realpath: (p: string) => string = realOf,
): FolderUser | undefined {
  const cmp: NodeJS.Platform = platform === 'win32' ? 'win32' : 'linux';
  const roots = spellings(worktree, platform, realpath);
  return users.find(u => spellings(u.folder, platform, realpath)
    .some(s => roots.some(r => samePath(s, r, cmp) || isUnder(s, r, cmp))));
}

/** The projects of the Projects list (projects.json), or none when it cannot be read. */
function listedProjects(): string[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'projects.json'), 'utf-8'));
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string' && p.length > 0) : [];
  } catch {
    return [];
  }
}

/**
 * Everything that works somewhere, besides the agent deleted (already out of the fleet): every agent's worktree,
 * project and second project, a chat's runner named as its chat, and every project of the Projects list.
 */
export function folderUsers(fleet: Iterable<AgentStatus>): FolderUser[] {
  const out: FolderUser[] = [];
  for (const a of fleet) {
    const who = a.kind === 'chat' ? `the chat run by ${a.name || a.id}` : (a.name || a.id);
    for (const folder of [a.worktreePath, a.projectPath, a.secondaryProjectPath]) if (folder) out.push({ who, folder });
  }
  for (const folder of listedProjects()) out.push({ who: `the project ${folder}`, folder });
  return out;
}
