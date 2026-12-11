/**
 * A moved project's former paths, so what was filed under them is still the project's.
 *
 * Hermes keeps a kanban task's tenant (the project's path) exactly as it was filed, and cannot change it. When a
 * project's folder moves, its agents would lose every task filed before the move. Tars reads the former paths
 * instead of rewriting anything in Hermes (JeanBrasse's decision of 10/12, after ~/tars moved to ~/usetars/tars).
 *
 * They live in the project's record of the project registry (PROJECT_REGISTRY_FILE, in ~/.tars-private: the owner or
 * Tars writes it, no agent is handed it), in the project-move plan's shape:
 * `{ "version": 1, "projects": [{ "path", "formerPaths": [{ "path", "until"?, "moveId"? }] }] }`. Other fields of a
 * record are left to the registry. No registry, or no record for the path, is a project nobody moved.
 *
 * A former path steers the kanban tools from one project to another, so what is recorded is not enough (the Audit's
 * M1 on #873): a path where another project of the fleet still lives (that path, a folder in it, or a folder holding
 * it) is nobody's former path, nor is one two records claim. A real former path belongs to no live project.
 */
import * as fs from 'fs';
import { isUnder, samePath } from '../platform/path-compare';

/** The most of the registry Tars reads: a record per project is a few hundred bytes. */
const REGISTRY_READ_CAP = 1024 * 1024;

/**
 * The registry's text; null when it is absent, not a regular file (a FIFO, a folder, a device), unreadable, or past
 * REGISTRY_READ_CAP. Opened without blocking (a FIFO's open waits for a writer, the Audit's L1 on #873) and decided on
 * its descriptor, so a file swapped for a FIFO after a check cannot block the main process, and read no further than
 * the cap and a byte, so a file that grows while it is read is refused too.
 */
function readRegistry(file: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > REGISTRY_READ_CAP) return null;
    const buffer = Buffer.allocUnsafe(REGISTRY_READ_CAP + 1);
    let filled = 0;
    for (let n; filled < buffer.length && (n = fs.readSync(fd, buffer, filled, buffer.length - filled, filled)) > 0;) filled += n;
    return filled > REGISTRY_READ_CAP ? null : buffer.subarray(0, filled).toString('utf8');
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

type FormerRecord = { path: string; formerPaths?: unknown };

/** Each path a record names as former, as recorded: strings only, never empty. */
function recorded(record: FormerRecord): string[] {
  if (!Array.isArray(record.formerPaths)) return [];
  return record.formerPaths
    .map(f => (f && typeof f === 'object' ? (f as { path?: unknown }).path : undefined))
    .filter((p): p is string => typeof p === 'string' && !!p);
}

/**
 * Each former path of the project at `projectPath`, once, as recorded: never the current one, never one where another
 * project of `fleet` lives (the project path of every agent of the fleet, the caller's own included), never one
 * another record claims too.
 */
export function formerPathsOf(projectPath: string, file: string, fleet: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const text = readRegistry(file);
  if (text === null) return [];
  let registry: unknown;
  try {
    registry = JSON.parse(text);
  } catch {
    return [];
  }
  const projects = (registry as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return [];
  const records = projects.filter((p): p is FormerRecord =>
    !!p && typeof p === 'object' && typeof (p as { path?: unknown }).path === 'string');
  const record = records.find(r => samePath(r.path, projectPath, platform));
  if (!record) return [];
  const claimedElsewhere = records.filter(r => !samePath(r.path, projectPath, platform)).flatMap(recorded);
  // Another project: an agent's project that is neither this one nor inside it (a worktree of it).
  const others = fleet.filter(p => typeof p === 'string' && p && !samePath(p, projectPath, platform) && !isUnder(p, projectPath, platform));
  const out: string[] = [];
  for (const p of recorded(record)) {
    // As recorded: Hermes matches a tenant as the exact string it was filed with.
    if (samePath(p, projectPath, platform) || out.includes(p)) continue;
    if (others.some(o => samePath(o, p, platform) || isUnder(o, p, platform) || isUnder(p, o, platform))) continue;
    if (claimedElsewhere.some(c => samePath(c, p, platform))) continue;
    out.push(p);
  }
  return out;
}
