import { checkWindow, type LoadWindowParams } from './load-pool';
import type { StandingApproval } from './load-standing';

/**
 * A window proposed by the back office (trace feature C3, part 4; the owner's decision of 01/12), checked here, every
 * field, against the owner's standing approval and the machine: never trusted. A proposal only says when and how hard
 * (its window) and, if it wants, which of the approved repositories; what runs (the tasks, their commands, the
 * projects' folders, the endpoints and harnesses) is the approval's and the pool's, never the proposal's. A refusal
 * carries a code from a closed list, posted back to the back office, and a line saying why.
 */

export const LOAD_REFUSAL_CODES = [
  'invalid', 'no_approval', 'withdrawn', 'stopped', 'pool_changed', 'project_not_allowed', 'project_not_ready',
  'rate_over', 'concurrent_over', 'window_too_long', 'windows_per_day', 'window_running', 'disk_floor',
] as const;
export type LoadRefusalCode = typeof LOAD_REFUSAL_CODES[number];

/** What a refusal or a take is checked against, as it stands now. */
export interface ProposalContext {
  standing?: StandingApproval;
  /** The sha256 of the approved pool's tasks.jsonl now, or none when it is gone. */
  poolSha256Now?: string;
  /** Each approved project now: its repository (owner/name) and whether it is still allowed, or why not. */
  projects: Array<{ path: string; repo: string | null; allowed: boolean; reason?: string }>;
  windowRunning: boolean;
  /** Windows started in the last 24 hours. */
  windowsInLastDay: number;
  freeDiskGb: number | null;
  diskFloorGb: number;
}

export type ProposalCheck =
  | { ok: true; id: string; window: LoadWindowParams; projects: string[] }
  | { ok: false; code: LoadRefusalCode; detail: string; id?: string };

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const PROPOSAL_KEYS = new Set(['id', 'pool_sha256', 'window', 'repos']);
const WINDOW_KEYS = new Set(['rate_per_hour', 'max_concurrent', 'window_min', 'initial_sessions', 'seed', 'distribution', 'pick']);
const WINDOW_NEEDS = ['rate_per_hour', 'max_concurrent', 'window_min', 'initial_sessions', 'seed'];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Checks a proposal against the approval and the machine: taken, with its window and projects, or refused with why. */
export function checkProposal(raw: unknown, ctx: ProposalContext): ProposalCheck {
  if (!isObject(raw)) return { ok: false, code: 'invalid', detail: 'not a JSON object' };
  const id = typeof raw.id === 'string' && ID.test(raw.id) ? raw.id : undefined;
  const refuse = (code: LoadRefusalCode, detail: string): ProposalCheck => ({ ok: false, code, detail, ...(id ? { id } : {}) });
  const extra = Object.keys(raw).filter(k => !PROPOSAL_KEYS.has(k));
  if (extra.length) return refuse('invalid', `a proposal does not decide ${extra.join(', ')}: only its window and which approved repositories`);
  if (!id) return refuse('invalid', 'id: 1 to 128 letters, digits, dots, colons, dashes or underscores');
  if (typeof raw.pool_sha256 !== 'string' || !SHA256.test(raw.pool_sha256)) return refuse('invalid', 'pool_sha256: 64 lower-case hex digits');
  if (!isObject(raw.window)) return refuse('invalid', 'window: an object');
  const wextra = Object.keys(raw.window).filter(k => !WINDOW_KEYS.has(k));
  if (wextra.length) return refuse('invalid', `window: a proposal does not decide ${wextra.join(', ')}`);
  const missing = WINDOW_NEEDS.filter(k => raw.window && (raw.window as Record<string, unknown>)[k] === undefined);
  if (missing.length) return refuse('invalid', `window: ${missing.join(', ')} missing`);
  const checked = checkWindow(raw.window);
  if (checked.refused.length) return refuse('invalid', `window: ${checked.refused.map(r => r.reason).join('; ')}`);
  let repos: string[] | undefined;
  if (raw.repos !== undefined) {
    if (!Array.isArray(raw.repos) || raw.repos.length === 0 || raw.repos.length > 100 || !raw.repos.every(r => typeof r === 'string' && REPO.test(r))) {
      return refuse('invalid', 'repos: a list of owner/name repositories');
    }
    repos = (raw.repos as string[]).map(r => r.toLowerCase());
  }

  const a = ctx.standing;
  if (!a) return refuse('no_approval', 'the owner has approved no load window');
  if (a.withdrawnAt !== undefined) return refuse('withdrawn', 'the owner withdrew the approval');
  if (raw.pool_sha256 !== a.pool.sha256) return refuse('pool_changed', `the approved pool is ${a.pool.name} at ${a.pool.sha256.slice(0, 12)}, not ${raw.pool_sha256.slice(0, 12)}`);
  if (ctx.poolSha256Now !== a.pool.sha256) return refuse('pool_changed', `the pool ${a.pool.name} ${ctx.poolSha256Now ? 'changed' : 'is gone'} since the owner approved it: a new approval is needed`);

  const approved = ctx.projects.filter(p => a.projects.includes(p.path));
  let chosen = approved;
  if (repos) {
    const unknown = repos.filter(r => !approved.some(p => p.repo?.toLowerCase() === r));
    if (unknown.length) return refuse('project_not_allowed', `not approved: ${unknown.join(', ')}`);
    chosen = approved.filter(p => p.repo && repos!.includes(p.repo.toLowerCase()));
  }
  const notReady = chosen.find(p => !p.allowed);
  if (notReady) return refuse('project_not_ready', `${notReady.repo ?? notReady.path} is no longer allowed: ${notReady.reason ?? 'its check failed'}`);
  if (chosen.length === 0) return refuse('project_not_ready', 'no approved project to run');

  const w = checked.window;
  const l = a.limits;
  if (w.rate_per_hour > l.maxRatePerHour) return refuse('rate_over', `rate_per_hour ${w.rate_per_hour}, the approval allows ${l.maxRatePerHour}`);
  if (w.max_concurrent > l.maxConcurrent) return refuse('concurrent_over', `max_concurrent ${w.max_concurrent}, the approval allows ${l.maxConcurrent}`);
  if (w.window_min > l.maxWindowMin) return refuse('window_too_long', `window_min ${w.window_min}, the approval allows ${l.maxWindowMin}`);
  if (ctx.windowsInLastDay >= l.maxWindowsPerDay) return refuse('windows_per_day', `${ctx.windowsInLastDay} windows in the last 24 hours, the approval allows ${l.maxWindowsPerDay}`);
  if (ctx.windowRunning) return refuse('window_running', 'a window runs: one at a time');
  if (ctx.freeDiskGb === null) return refuse('disk_floor', 'the free disk could not be read');
  if (ctx.freeDiskGb < ctx.diskFloorGb) return refuse('disk_floor', `${ctx.freeDiskGb} GB free, under the ${ctx.diskFloorGb} GB floor`);
  return { ok: true, id, window: w, projects: chosen.map(p => p.path) };
}
