import * as fs from 'fs';
import type { AppSettings, InferenceEndpoint } from '../types';
import { privatePath } from '../constants';
import { describeSecretFileError, writeSecretFileSync } from '../utils/secret-file';

/**
 * Each endpoint's approval, the owner's, kept where agents are not handed it (the Audit's I-2 on #711, 01/12).
 *
 * The endpoints live in ~/.tars/app-settings.json, which every agent can edit, and a restart reads that file back.
 * Since the owner's approval alone turns an endpoint's traces on (the owner's ruling of 01/12), and has always opened
 * the proxy and the endpoint's key, an agent that edited that file and waited for a restart would approve its own
 * endpoint. So the approval is mirrored here, in ~/.tars-private (0600), as the consent to upload already is: written
 * only by the owner's approval in the window (endpoints:approve) and by his own save of what he typed, and read each
 * time the settings are read from the file. An approval the record does not hold, for that endpoint at that address
 * with those extra headers, is none. Nothing is carried over from the file: an approval found there alone, at the
 * first start with this record included, waits for the owner again.
 *
 * Not a boundary against an agent that writes into ~/.tars-private itself: the same account runs both (SECURITY.md).
 */
export const ENDPOINT_APPROVALS_FILE = privatePath('endpoint-approvals.json');

export interface HeldApproval { baseUrl: string; extraHeaders: Record<string, string>; at: string }
export type HeldApprovals = Record<string, HeldApproval>;

const isHeadersMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(x => typeof x === 'string');
const isHeld = (v: unknown): v is HeldApproval => {
  const h = v as Partial<HeldApproval> | null;
  return !!h && typeof h === 'object' && typeof h.baseUrl === 'string' && isHeadersMap(h.extraHeaders);
};
/** The rule of inference-endpoints.ts sameExtraHeaders (names without case, order aside), kept here so this module
 *  imports nothing of that one, which imports the settings reader that reads through this one. */
const sameHeaders = (a: Record<string, string> | undefined, b: Record<string, string> | undefined) => {
  const norm = (m: Record<string, string> | undefined) => JSON.stringify(Object.entries(m ?? {}).map(([k, v]) => [k.toLowerCase(), v]).sort());
  return norm(a) === norm(b);
};

/** The record as it is on disk. One that is missing, or cannot be read, holds nothing: it fails closed. */
export function readApprovals(): HeldApprovals {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(ENDPOINT_APPROVALS_FILE, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') console.error(`[endpoints] the record of the owner's approvals could not be read (${describeSecretFileError(err)}): no endpoint is approved until he approves it again`);
    return {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => isHeld(v))) as HeldApprovals;
}

const own = (record: HeldApprovals, id: string): HeldApproval | undefined =>
  Object.prototype.hasOwnProperty.call(record, id) ? record[id] : undefined;
const holds = (rec: HeldApproval | undefined, e: Pick<InferenceEndpoint, 'baseUrl' | 'extraHeaders'>): boolean =>
  !!rec && e.baseUrl === rec.baseUrl && sameHeaders(e.extraHeaders, rec.extraHeaders);

/** Whether the record holds this endpoint's approval as it is now: its address and its extra headers. */
export function approvalHeld(e: Pick<InferenceEndpoint, 'id' | 'baseUrl' | 'extraHeaders'>): boolean {
  return holds(own(readApprovals(), e.id), e);
}

/**
 * The settings with each endpoint's approval as the record holds it. Never granted here, only taken away: an endpoint
 * is approved when the settings say so and the record holds it at its address with its headers; its approved address
 * and headers are the record's, or none. `notHeld`: the endpoints the settings said approved, at their approved
 * address, and the record did not hold.
 */
export function heldApprovals<S extends Partial<AppSettings>>(settings: S, record: HeldApprovals): { settings: S; notHeld: string[] } {
  const list = settings.inferenceEndpoints;
  if (!Array.isArray(list)) return { settings, notHeld: [] };
  const notHeld: string[] = [];
  const endpoints = list.map((e) => {
    if (!e || typeof e !== 'object' || typeof e.id !== 'string') return e;
    const rec = own(record, e.id);
    const claimed = e.approved === true && !!e.approvedBaseUrl && e.approvedBaseUrl === e.baseUrl;
    const approved = e.approved === true && holds(rec, e);
    if (claimed && !approved) notHeld.push(e.id);
    const next = { ...e, approved } as InferenceEndpoint;
    delete next.approvedBaseUrl;
    delete next.approvedExtraHeaders;
    if (rec) Object.assign(next, { approvedBaseUrl: rec.baseUrl, approvedExtraHeaders: { ...rec.extraHeaders } });
    return next;
  });
  return { settings: { ...settings, inferenceEndpoints: endpoints }, notHeld };
}

let notHeldAtBoot: ReadonlySet<string> = new Set();

/**
 * The settings read from the file, held to the record (heldApprovals): every reader of app-settings.json goes through
 * this, main's at boot and the disk reader of the launches (providers/cli-provider.ts readAppSettingsFromDisk). At
 * boot, the endpoints the file said approved and the record did not hold are kept for the one-time ask of an earlier
 * "no" (traces-runtime.ts askEndpointNoAgain), and said in the log.
 */
export function approvalsAsHeld<S extends Partial<AppSettings>>(settings: S, opts: { atBoot?: boolean } = {}): S {
  const r = heldApprovals(settings, readApprovals());
  if (opts.atBoot) {
    notHeldAtBoot = new Set(r.notHeld);
    if (r.notHeld.length) console.error(`[endpoints] approved in the settings file, held by no approval of the owner's: ${r.notHeld.join(', ')}. Each waits for his approval again.`);
  }
  return r.settings;
}

/** The endpoints the settings file said approved at boot, and the record did not hold. */
export function approvalsNotHeldAtBoot(): ReadonlySet<string> {
  return notHeldAtBoot;
}

function writeApprovals(all: HeldApprovals): void {
  writeSecretFileSync(ENDPOINT_APPROVALS_FILE, `${JSON.stringify(all, null, 2)}\n`);
}

/**
 * The owner's approval of this endpoint as it is now (its approved address and headers), recorded before it is
 * applied: one that cannot be recorded is refused, in words the window shows, rather than held for this run only.
 */
export function recordApproval(e: InferenceEndpoint): { ok: true } | { ok: false; error: string } {
  const all = readApprovals();
  all[e.id] = { baseUrl: e.approvedBaseUrl ?? e.baseUrl, extraHeaders: { ...(e.approvedExtraHeaders ?? e.extraHeaders ?? {}) }, at: new Date().toISOString() };
  try {
    writeApprovals(all);
    return { ok: true };
  } catch (err) {
    console.error('[endpoints] an approval could not be recorded:', err);
    return { ok: false, error: `Your approval of "${e.name}" could not be saved where Tars keeps it (${describeSecretFileError(err)}), so nothing was approved. Free some space or fix ~/.tars-private, then approve it again.` };
  }
}

/** A removed endpoint's approval, forgotten: its id and address written back by hand are approved by no one. */
export function forgetApproval(id: string): void {
  const all = readApprovals();
  if (!own(all, id)) return;
  delete all[id];
  try {
    writeApprovals(all);
  } catch (err) {
    console.error(`[endpoints] the approval of a removed endpoint (${id}) could not be forgotten (${describeSecretFileError(err)}): written back by hand at the same address, it would hold`);
  }
}
