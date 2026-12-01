import { createHash } from 'crypto';
import { DEFAULT_WINDOW, type LoadWindowParams } from './load-pool';
import type { StandingApproval } from './load-standing';

/**
 * A window proposed through the back office (trace feature C3, part 4; the owner's decision of 01/12; the back
 * office's proposal resource, backoffice API.md § 9), checked here, every field, against the owner's standing approval
 * and the machine: never trusted. A proposal says when (notBefore to notAfter), how hard (its rate, its sessions at
 * once, its length) and on which endpoint and model; what runs (the tasks, their commands, the projects) is the
 * approval's and the pool's, never the proposal's: its endpoint and model choose, among the approved projects, those
 * whose grant runs them ("endpoint agents only"). A refusal carries a code from a closed list, posted back to the back
 * office, and a line saying why.
 */

/**
 * The back office's closed list of refusals (backoffice API.md § 9.5, its REFUSE_REASONS): a code outside it is
 * answered 422 and the answer is lost. `withdrawn` and `stopped` are the owner's withdrawal and Stop, given to the
 * proposals held then (load-proposal-feed.ts refuseHeld).
 */
export const LOAD_REFUSAL_CODES = [
  'invalid', 'no_approval', 'withdrawn', 'stopped', 'pool_changed', 'project_not_allowed', 'project_not_ready',
  'model_not_allowed', 'endpoint_not_allowed', 'rate_over', 'concurrent_over', 'window_too_long', 'windows_per_day',
  'window_running', 'disk_floor', 'too_late',
] as const;
export type LoadRefusalCode = typeof LOAD_REFUSAL_CODES[number];

/** What a proposal is checked against, as it stands now. */
export interface ProposalContext {
  /** This Tars's install at the back office, or none when it has registered nowhere. */
  installId: string | undefined;
  now: number;
  standing?: StandingApproval;
  /** The sha256 of the approved pool's tasks.jsonl now, or none when it is gone. */
  poolSha256Now?: string;
  /** Tars's projects now: whether each is still allowed, or why not, and the endpoint and model its grant runs. */
  projects: Array<{ path: string; allowed: boolean; reason?: string; endpointId: string | null; model: string | null }>;
  windowRunning: boolean;
  /** Windows started in the last 24 hours. */
  windowsInLastDay: number;
  freeDiskGb: number | null;
  diskFloorGb: number;
}

export type ProposalCheck =
  | { ok: true; id: string; window: LoadWindowParams; projects: string[] }
  /** Nothing refuses it, and it may not start before `at`: held, and checked again then. */
  | { ok: 'later'; id: string; at: number }
  | { ok: false; code: LoadRefusalCode; detail: string; id?: string };

/**
 * A proposal taken (its window started, `startedAt` by Tars's clock: the taken answer says it, API.md § 9.5), held until
 * it may start, or refused with its code (load-window.ts accept).
 */
export type AcceptAnswer =
  | { ok: true; runId: string; id: string; startedAt: number }
  | { ok: 'later'; id: string; at: number }
  | { ok: false; code: LoadRefusalCode; detail: string; id?: string };

/** A proposal's id as the back office holds it (its migration checks the same): what the feed answers, and nothing else. */
export const PROPOSAL_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ID = PROPOSAL_ID;
/** A field's name the window may show: anything else is counted, never shown (the Audit's #700 I-1: no raw text). */
const SHOWN_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DAY_MS = 86_400_000;
/**
 * C0 and DEL, C1, and the bidi controls, as the back office refuses them in a model (its proposals.ts CONTROLS, #700's
 * Audit I-1): Tars shows the model to its owner, so it holds no line break, no terminal escape and nothing that
 * reorders the text around it. As code points, so the source holds none of them (source-invisible-characters.test.ts).
 * And the line and paragraph separators (U+2028, U+2029), which both sides let through and which break a line in the
 * notification and the banner (the orchestrator's note of 01/12, from the Audit's #700 read).
 */
const CONTROL_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200e, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069],
];
const hasControl = (s: string): boolean => [...s].some((ch) => {
  const c = ch.codePointAt(0) ?? 0;
  return CONTROL_RANGES.some(([from, to]) => c >= from && c <= to);
});
/** What a proposal decides. */
const DECIDES = ['proposalId', 'install', 'model', 'endpointId', 'ratePerHour', 'maxConcurrent', 'lengthMinutes', 'poolSha256', 'notBefore', 'notAfter'];
/**
 * What the back office's feed adds to it, which decides nothing (`startedAt` since #715: null until it is taken;
 * `report` since #724, API.md § 9.6: null until the install sends one).
 */
const FEED = new Set(['state', 'reason', 'proposedAt', 'decidedAt', 'startedAt', 'endedAt', 'report']);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** A window's seed from its proposal's id: the same proposal plans the same arrivals, so a window can be run again. */
export function seedOf(proposalId: string): number {
  return createHash('sha256').update(proposalId).digest().readUInt32BE(0);
}

/** Checks a proposal against the approval and the machine: taken, held until it may start, or refused with why. */
export function checkProposal(raw: unknown, ctx: ProposalContext): ProposalCheck {
  if (!isObject(raw)) return { ok: false, code: 'invalid', detail: 'not a JSON object' };
  const id = typeof raw.proposalId === 'string' && ID.test(raw.proposalId) ? raw.proposalId : undefined;
  const refuse = (code: LoadRefusalCode, detail: string): ProposalCheck => ({ ok: false, code, detail, ...(id ? { id } : {}) });

  // Its shape: what the back office checks too (API.md § 9.2), checked again here.
  const extra = Object.keys(raw).filter(k => !DECIDES.includes(k) && !FEED.has(k));
  if (extra.length) {
    // Named when the name is plain; else counted: a field's name is the sender's text, and the window shows this line.
    const shown = extra.filter(k => SHOWN_KEY.test(k)).slice(0, 5);
    const hidden = extra.length - shown.length;
    const named = [...shown, ...(hidden ? [`${hidden} other field${hidden === 1 ? '' : 's'}`] : [])].join(', ');
    return refuse('invalid', `a proposal does not decide ${named}: only when, how hard, and on which endpoint and model`);
  }
  const missing = DECIDES.filter(k => raw[k] === undefined);
  if (missing.length) return refuse('invalid', `${missing.join(', ')} missing`);
  if (!id) return refuse('invalid', 'proposalId: 1 to 128 letters, digits, dots, colons, dashes or underscores');
  if (typeof raw.install !== 'string' || !UUID.test(raw.install)) return refuse('invalid', 'install: a lower-case uuid');
  if (typeof raw.model !== 'string' || raw.model.length < 1 || raw.model.length > 200 || hasControl(raw.model)) return refuse('invalid', 'model: 1 to 200 characters, no control or bidi character');
  if (typeof raw.endpointId !== 'string' || !ID.test(raw.endpointId)) return refuse('invalid', 'endpointId: 1 to 128 letters, digits, dots, colons, dashes or underscores');
  if (typeof raw.poolSha256 !== 'string' || !SHA256.test(raw.poolSha256)) return refuse('invalid', 'poolSha256: 64 lower-case hex digits');
  if (!whole(raw.ratePerHour, 1, 3600)) return refuse('invalid', 'ratePerHour: a whole number from 1 to 3600');
  if (!whole(raw.maxConcurrent, 1, 16)) return refuse('invalid', 'maxConcurrent: a whole number from 1 to 16');
  if (!whole(raw.lengthMinutes, 1, 1440)) return refuse('invalid', 'lengthMinutes: whole minutes from 1 to 1440');
  if (!whole(raw.notBefore, 0, Number.MAX_SAFE_INTEGER) || !whole(raw.notAfter, 0, Number.MAX_SAFE_INTEGER)) return refuse('invalid', 'notBefore, notAfter: whole milliseconds since 1970');
  if (raw.notAfter <= raw.notBefore || raw.notAfter - raw.notBefore > DAY_MS) return refuse('invalid', 'notAfter: after notBefore, by 24 hours at most');

  // No proposal this install can read as its own: the back office's list has no code of its own for it.
  if (!ctx.installId || raw.install !== ctx.installId) return refuse('invalid', ctx.installId ? 'it is addressed to another install' : 'this Tars has no install at the back office');
  if (ctx.now >= raw.notAfter) return refuse('too_late', `it could start until ${new Date(raw.notAfter).toISOString()}`);

  const a = ctx.standing;
  if (!a) return refuse('no_approval', 'the owner has approved no load window');
  if (a.withdrawnAt !== undefined) return refuse('withdrawn', 'the owner withdrew the approval');
  if (raw.poolSha256 !== a.pool.sha256) return refuse('pool_changed', `the approved pool is ${a.pool.name} at ${a.pool.sha256.slice(0, 12)}, not ${raw.poolSha256.slice(0, 12)}`);
  if (ctx.poolSha256Now !== a.pool.sha256) return refuse('pool_changed', `the pool ${a.pool.name} ${ctx.poolSha256Now ? 'changed' : 'is gone'} since the owner approved it: a new approval is needed`);

  // The approved projects whose grant runs the proposal's endpoint, then its model.
  const approved = ctx.projects.filter(p => a.projects.includes(p.path));
  const onEndpoint = approved.filter(p => p.endpointId === raw.endpointId);
  if (onEndpoint.length === 0) return refuse('endpoint_not_allowed', `no approved project runs on the endpoint ${raw.endpointId}`);
  const chosen = onEndpoint.filter(p => p.model === raw.model);
  if (chosen.length === 0) return refuse('model_not_allowed', `no approved project runs ${raw.model} on ${raw.endpointId}`);
  const notReady = chosen.find(p => !p.allowed);
  if (notReady) return refuse('project_not_ready', `${notReady.path.split(/[\\/]/).pop()} is no longer allowed: ${notReady.reason ?? 'its check failed'}`);

  const l = a.limits;
  if (raw.ratePerHour > l.maxRatePerHour) return refuse('rate_over', `ratePerHour ${raw.ratePerHour}, the approval allows ${l.maxRatePerHour}`);
  if (raw.maxConcurrent > l.maxConcurrent) return refuse('concurrent_over', `maxConcurrent ${raw.maxConcurrent}, the approval allows ${l.maxConcurrent}`);
  if (raw.lengthMinutes > l.maxWindowMin) return refuse('window_too_long', `lengthMinutes ${raw.lengthMinutes}, the approval allows ${l.maxWindowMin}`);

  // Nothing above changes by its start: what follows is the machine's now, read again when it may start.
  if (ctx.now < raw.notBefore) return { ok: 'later', id, at: raw.notBefore };
  if (ctx.windowsInLastDay >= l.maxWindowsPerDay) return refuse('windows_per_day', `${ctx.windowsInLastDay} windows in the last 24 hours, the approval allows ${l.maxWindowsPerDay}`);
  if (ctx.windowRunning) return refuse('window_running', 'a window runs: one at a time');
  if (ctx.freeDiskGb === null) return refuse('disk_floor', 'the free disk could not be read');
  if (ctx.freeDiskGb < ctx.diskFloorGb) return refuse('disk_floor', `${ctx.freeDiskGb} GB free, under the ${ctx.diskFloorGb} GB floor`);

  const window: LoadWindowParams = {
    ...DEFAULT_WINDOW, rate_per_hour: raw.ratePerHour, max_concurrent: raw.maxConcurrent, window_min: raw.lengthMinutes, seed: seedOf(id),
    initial_sessions: Math.min(DEFAULT_WINDOW.initial_sessions, raw.maxConcurrent),
  };
  return { ok: true, id, window, projects: chosen.map(p => p.path) };
}
