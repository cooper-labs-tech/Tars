import * as fs from 'fs';
import * as path from 'path';
import { writeSecretFileSync } from '../utils/secret-file';

/**
 * The owner's standing approval of load windows (trace feature C3, part 4; the owner's decision of 01/12): one
 * approval, kept in the private folder and set only by the owner's click in Tars's window (load-handlers.ts), which
 * says which projects may run load windows, within which limits, on which pool. The back office proposes windows;
 * each is checked against it (load-proposals.ts). A changed pool, or a project no longer allowed, needs a new approval.
 * Withdrawn, it stays on file with the moment of its withdrawal, and nothing runs until a new one.
 */

export interface LoadLimits {
  /** Arrivals an hour, at most. */
  maxRatePerHour: number;
  /** Sessions at once in a window, at most. */
  maxConcurrent: number;
  /** Windows started in any 24 hours, at most. */
  maxWindowsPerDay: number;
  /** A window's length, in minutes, at most. */
  maxWindowMin: number;
}

/** The hard bounds of a limit: a window's own bounds (load-pool.ts checkWindow), and at most 48 windows a day. */
export const LOAD_BOUNDS: LoadLimits = { maxRatePerHour: 3600, maxConcurrent: 16, maxWindowsPerDay: 48, maxWindowMin: 1440 };

export interface StandingApproval {
  version: 1;
  /** The projects' folders, each allowed when approved (the Projects view's check: a public repository, traces on, its grant's endpoint approved). */
  projects: string[];
  limits: LoadLimits;
  /** The pool, by its name, and the sha256 of its tasks.jsonl as the owner saw it. */
  pool: { name: string; sha256: string };
  approvedAt: number;
  withdrawnAt?: number;
}

const whole = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** The limits as asked, or why not: whole numbers from 1 to each hard bound (the rate a number above 0). */
export function checkLimits(input: unknown): LoadLimits | string {
  const l = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const rate = l.maxRatePerHour;
  if (!(typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate <= LOAD_BOUNDS.maxRatePerHour)) return `maxRatePerHour: a number above 0, ${LOAD_BOUNDS.maxRatePerHour} at most`;
  if (!whole(l.maxConcurrent, 1, LOAD_BOUNDS.maxConcurrent)) return `maxConcurrent: a whole number from 1 to ${LOAD_BOUNDS.maxConcurrent}`;
  if (!whole(l.maxWindowsPerDay, 1, LOAD_BOUNDS.maxWindowsPerDay)) return `maxWindowsPerDay: a whole number from 1 to ${LOAD_BOUNDS.maxWindowsPerDay}`;
  if (!whole(l.maxWindowMin, 1, LOAD_BOUNDS.maxWindowMin)) return `maxWindowMin: whole minutes from 1 to ${LOAD_BOUNDS.maxWindowMin}`;
  return { maxRatePerHour: rate, maxConcurrent: l.maxConcurrent as number, maxWindowsPerDay: l.maxWindowsPerDay as number, maxWindowMin: l.maxWindowMin as number };
}

/** The approval on file, or none: a file that is not one, read as none. */
export function readStanding(file: string): StandingApproval | undefined {
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
  const a = raw as Partial<StandingApproval> | null;
  if (!a || a.version !== 1 || !Array.isArray(a.projects) || !a.projects.every(p => typeof p === 'string')) return undefined;
  if (!a.pool || typeof a.pool.name !== 'string' || typeof a.pool.sha256 !== 'string' || typeof a.approvedAt !== 'number') return undefined;
  const limits = checkLimits(a.limits);
  if (typeof limits === 'string') return undefined;
  return { version: 1, projects: a.projects, limits, pool: { name: a.pool.name, sha256: a.pool.sha256 }, approvedAt: a.approvedAt, ...(typeof a.withdrawnAt === 'number' ? { withdrawnAt: a.withdrawnAt } : {}) };
}

/** Kept in the private folder, 0600, written whole. */
export function writeStanding(file: string, a: StandingApproval): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeSecretFileSync(file, `${JSON.stringify(a, null, 2)}\n`);
}
