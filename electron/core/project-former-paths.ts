/**
 * A moved project's former paths, so what was filed under them is still the project's.
 *
 * Hermes keeps a kanban task's tenant (the project's path) exactly as it was filed, and cannot change it. When a
 * project's folder moves, its agents would lose every task filed before the move. Tars reads the former paths
 * instead of rewriting anything in Hermes (JeanBrasse's decision of 10/12, after ~/tars moved to ~/usetars/tars).
 *
 * They live in the project's record of the project registry (PROJECT_REGISTRY_FILE), in the project-move plan's
 * shape: `{ "version": 1, "projects": [{ "path", "formerPaths": [{ "path", "until"?, "moveId"? }] }] }`. Other
 * fields of a record are left to the registry. No registry, or no record for the path, is a project nobody moved.
 */
import * as fs from 'fs';
import { samePath } from '../platform/path-compare';

/** Each former path of the project at `projectPath`, once, as recorded: never the current one. */
export function formerPathsOf(projectPath: string, file: string, platform: NodeJS.Platform = process.platform): string[] {
  let registry: unknown;
  try {
    registry = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  const projects = (registry as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return [];
  const record = projects.find((p): p is { path: string; formerPaths?: unknown } =>
    !!p && typeof p === 'object' && typeof (p as { path?: unknown }).path === 'string'
    && samePath((p as { path: string }).path, projectPath, platform));
  if (!record || !Array.isArray(record.formerPaths)) return [];
  const out: string[] = [];
  for (const f of record.formerPaths) {
    const p = f && typeof f === 'object' ? (f as { path?: unknown }).path : undefined;
    // As recorded: Hermes matches a tenant as the exact string it was filed with.
    if (typeof p !== 'string' || !p || samePath(p, projectPath, platform) || out.includes(p)) continue;
    out.push(p);
  }
  return out;
}
