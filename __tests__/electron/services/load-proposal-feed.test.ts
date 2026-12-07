import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createProposalFeed, type ProposalFeedDeps } from '../../../electron/services/load-proposal-feed';
import type { AcceptAnswer } from '../../../electron/services/load-proposals';
import { hasPosixModes } from '../../setup/platform-limits';

/**
 * The load windows' proposal feed (trace feature C3, part 4; the owner's decision of 01/12): Tars reads the proposals
 * addressed to its install at the back office (API.md § 9: GET /v1/installs/me/proposals, its cursor), has each checked
 * against the standing approval (load-window.ts accept), and says what it did (PUT /v1/installs/me/proposals/:id), with
 * its install's token: the Mac opens no port, and nothing reaches Tars but what it reads.
 *
 * How it fails, written before the code:
 *  F1. A request goes with no install (sharing off or not consented, nothing registered).
 *  F2. The install's token goes anywhere but its own address, a redirect is followed, or its secret goes.
 *  F3. A proposal in the feed starts or is answered without being checked; a taken one is not answered `taken`, a
 *      refused one not `refused` with its code.
 *  F4. One not open yet is answered, or forgotten: it is held and checked again once its notBefore has passed.
 *  F5. The back office's withdrawal does not stop the window running the proposal, or Tars answers it.
 *  F6. A window's end (its end, the owner's Stop, the disk floor, an error, the approval withdrawn) is not answered
 *      `stopped` with its reason; its `stopped` goes before its `taken`; the back office's own withdrawal is answered.
 *  F7. The owner's Stop or withdrawal leaves held proposals waiting, instead of refused (`stopped`, `withdrawn`).
 *  F8. An answer that could not go (the back office down, a 5xx) is lost or sent out of order; one the back office
 *      says has moved on (409, 404) is sent again for ever; a 409 saying the proposal was withdrawn leaves its window
 *      running.
 *  F9. A restart reads the feed from its start and answers twice, or forgets the cursor, the held proposals or the
 *      answers owed; a new install starts from another install's cursor.
 *  F10. A malformed feed (not JSON, no proposals list, an item not an object) throws out of the pass or moves the
 *      cursor.
 *  F11. Two passes run at once and answer the same proposal twice.
 *  F12. What it keeps is kept where agents are handed, or readable by others.
 *  F13. (Added for a mutant that lived, 01/12.) A proposal the feed gives again (a back office that replays its
 *      cursor) is checked, or answered, twice.
 * (The contract as the back office implements it, API.md § 9.5, 01/12, written before the code.)
 *  F6b. A window's end is answered with a code outside the back office's stop list (`switch`, `approval_withdrawn`),
 *      which it answers 422, or a window cut by a restart of Tars is answered `error` rather than `restarted`.
 *  F6c. (The owner's decision of 07/12, written before the code.) A window that ended because an agent holding a key
 *      started is not answered, or answered with a code outside the back office's stop list (`key_holder`, which it
 *      answers 422): it is `stopped`, as the owner's Stop, and API.md § 9.6 does not change.
 *  F14. A page that says there is no more (`more: false`) is followed by another request in the same pass.
 * (The Audit's #700 I-1 as the orchestrator passed it on, 01/12: never show raw text. Written before the code.)
 *  F15. An item whose proposalId is not of the contract's shape (a control or bidi character, any length) is
 *      checked, answered, or written raw into the log; or a state the back office answers on a 409 is logged raw.
 * (The Audit's I-1 on #705, written before the code.)
 *  F16. A back office that sends many proposals, or far-future ones, grows what the feed keeps without bound: the
 *      proposals held go past the 20 an install may have open (API.md § 9: the one past them is refused `invalid`,
 *      the contract broken), or the ids it has seen and finished with past their last 1,000.
 * (#715's contract, API.md § 9.5, and the Audit's L1 and I-2 on it, 01/12, written before the code:)
 *  F17. A taken answer goes without `startedAt` (#715 answers 422, which the feed took as final: the window ran while
 *      the back office kept it proposed), or with another moment than the window's start, or a retry sends another
 *      one (a 409).
 *  F18. The back office refuses the taken answer (422: a clock more than 5 minutes off): the window is not told, so it
 *      runs unseen; or the feed posts a stop for it afterwards (a 409 there), or sends the taken again.
 *  F19. With the approval withdrawn, the feed is still read (the contract: an install whose user withdrew it does not
 *      read it), or the answers still owed (the refusals and stops the withdrawal made) never go.
 * (A window's report, #705's item 7; the back office's contract, API.md § 9.6, #724; written before the code:)
 *  F20. A window's stop goes without its report, or with counts that are not final (a session still ending after the
 *      owner's Stop), or the report is counted when the stop is recorded rather than when it goes.
 *  F21. A stop waits for its counts forever: 10 minutes after the stop it goes without them; a window with no counts
 *      at all (no record) has its stop wait at all.
 *  F22. The back office refuses a stop for its report (422), and the stop is never sent again, so the window stays
 *      taken there: the stop goes again at once without it (§ 9.6: "sends the stop again without it").
 *  F23. A window the back office withdrew while it ran gets no report (it has no stop answer): its report goes alone
 *      (PUT …/report) once its counts are final, once; 200 or 409 ends it, a 5xx keeps it for a later pass; counts
 *      never final give none.
 *  F24. A state file kept before this (no list of reports owed) is not read, and the feed starts over: its held
 *      proposals and its answers owed are lost.
 * (Found by #850's own spec, 07/12: its window's wait was gone from the view for one read. Written before the code.)
 *  F25. A proposal held is no longer said held (held()) while it is checked again, so the window that shows why it
 *      waits (load-window.ts waitingNow) drops it for as long as the check takes; or one taken at that check is still
 *      said held once it is, or one held again is said held twice.
 */

const INSTALL = { url: 'https://bo.example', installId: '0b6f4c2e-8f3a-4d7b-9c1e-2a5d6e7f8a9b', token: 'tbi_install-token' };
type State = 'proposed' | 'taken' | 'refused' | 'stopped' | 'withdrawn';

/** § 9.6's check: exactly the five keys and the four reasons, each a whole number of 0 or more. */
function validReport(r: unknown): boolean {
  const whole = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const o = r as Record<string, unknown>;
  const b = o.blocked as Record<string, unknown> | undefined;
  return JSON.stringify(Object.keys(o).sort()) === JSON.stringify(['blocked', 'ended', 'killedAtCap', 'offered', 'started'])
    && whole(o.offered) && whole(o.started) && whole(o.ended) && whole(o.killedAtCap)
    && !!b && typeof b === 'object' && JSON.stringify(Object.keys(b).sort()) === JSON.stringify(['busy_cap', 'heavy_slot', 'max_concurrent', 'no_harness'])
    && Object.values(b).every(whole);
}

/** A stand-in back office: the install's feed (a change log, its cursor an index) and its answers. */
class BackOffice {
  changes: Array<Record<string, unknown>> = [];
  states = new Map<string, { state: State; reason: string | null; body: Record<string, unknown> }>();
  answers: Array<{ id: string; state: string; reason?: string }> = [];
  /** The start each taken answer said (#715: required with taken, within 5 minutes of the proposal's span). */
  startedAt = new Map<string, number>();
  requests: Array<{ url: string; method: string; auth: string | null; redirect?: string; body?: string }> = [];
  /** § 9.6: the report each window was stored with, once. */
  reports = new Map<string, unknown>();
  /** A back office that refuses any report (its check stricter than Tars's: 422), to see the stop go again without. */
  refuseReports = false;
  /** A 5xx on the report alone, to see it kept for later. */
  reportDown = false;
  down = false;
  feedBody: string | undefined;
  propose(id: string, over: Record<string, unknown> = {}) {
    const body = { proposalId: id, install: INSTALL.installId, model: 'm', endpointId: 'ep-1', ratePerHour: 4, maxConcurrent: 2, lengthMinutes: 60, poolSha256: 'a'.repeat(64), notBefore: 0, notAfter: 10 ** 13, ...over };
    this.states.set(id, { state: 'proposed', reason: null, body });
    this.changes.push({ ...body, state: 'proposed', reason: null });
  }
  withdraw(id: string) {
    const s = this.states.get(id)!;
    s.state = 'withdrawn';
    s.reason = null;
    this.changes.push({ ...s.body, state: 'withdrawn', reason: null });
  }
  fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const auth = new Headers(init?.headers).get('authorization');
    this.requests.push({ url, method, auth, redirect: init?.redirect, body: typeof init?.body === 'string' ? init.body : undefined });
    if (this.down) throw new TypeError('fetch failed');
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (auth !== `Bearer ${INSTALL.token}`) return json(401, { error: 'unauthorized' });
    const u = new URL(url);
    if (method === 'GET' && u.pathname === '/v1/installs/me/proposals') {
      if (this.feedBody !== undefined) return new Response(this.feedBody, { status: 200 });
      const from = Number(u.searchParams.get('cursor') ?? '0');
      return json(200, { proposals: this.changes.slice(from), nextCursor: String(this.changes.length), more: false });
    }
    // § 9.6: a window's report alone, on a window withdrawn after it was taken; stored once.
    const r = /^\/v1\/installs\/me\/proposals\/([^/]+)\/report$/.exec(u.pathname);
    if (method === 'PUT' && r) {
      const id = decodeURIComponent(r[1]);
      const s = this.states.get(id);
      if (!s) return json(404, { error: 'not_found' });
      if (this.reportDown) return json(503, { error: 'unavailable' });
      if (s.state !== 'withdrawn' || !this.startedAt.has(id)) return json(409, { error: 'proposal_state' });
      const body = JSON.parse(String(init?.body));
      if (!validReport(body) || this.refuseReports) return json(422, { error: 'invalid_answer' });
      if (this.reports.has(id)) return JSON.stringify(this.reports.get(id)) === JSON.stringify(body) ? json(200, {}) : json(409, { error: 'report_exists' });
      this.reports.set(id, body);
      return json(200, {});
    }
    const m = /^\/v1\/installs\/me\/proposals\/([^/]+)$/.exec(u.pathname);
    if (method === 'PUT' && m) {
      const id = decodeURIComponent(m[1]);
      const s = this.states.get(id);
      if (!s) return json(404, { error: 'not_found' });
      const a = JSON.parse(String(init?.body)) as { state: State; reason?: string; startedAt?: unknown; report?: unknown };
      // § 9.6: a report with stopped only, every key and no other, whole counts; stored once.
      if (a.report !== undefined && (a.state !== 'stopped' || !validReport(a.report) || this.refuseReports)) return json(422, { error: 'invalid_answer', details: ['report'] });
      if (a.report !== undefined) {
        if (this.reports.has(id) && JSON.stringify(this.reports.get(id)) !== JSON.stringify(a.report)) return json(409, { error: 'report_exists' });
        this.reports.set(id, a.report);
      }
      // #715: startedAt with taken only, whole ms within 5 minutes of the proposal's span; another one later is a 409.
      if ((a.state === 'taken') !== (a.startedAt !== undefined)) return json(422, { error: 'invalid_answer', details: ['startedAt'] });
      if (a.state === 'taken') {
        const at = a.startedAt;
        if (typeof at !== 'number' || !Number.isInteger(at) || at < Number(s.body.notBefore) - 300_000 || at > Number(s.body.notAfter) + 300_000) {
          return json(422, { error: 'invalid_answer', details: ['startedAt'] });
        }
        if (s.state === 'taken' && this.startedAt.get(id) !== at) return json(409, { error: 'proposal_state', proposal: { ...s.body, state: s.state, reason: s.reason } });
      }
      const allowed = (s.state === 'proposed' && (a.state === 'taken' || a.state === 'refused')) || (s.state === 'taken' && a.state === 'stopped');
      if (s.state === a.state && (s.reason ?? undefined) === a.reason) return json(200, { ...s.body, state: s.state, reason: s.reason });
      if (!allowed) return json(409, { error: 'proposal_state', proposal: { ...s.body, state: s.state, reason: s.reason } });
      s.state = a.state;
      s.reason = a.reason ?? null;
      if (a.state === 'taken') this.startedAt.set(id, a.startedAt as number);
      this.answers.push({ id, state: a.state, ...(a.reason ? { reason: a.reason } : {}) });
      this.changes.push({ ...s.body, state: s.state, reason: s.reason });
      return json(200, { ...s.body, state: s.state, reason: s.reason });
    }
    return json(404, { error: 'not_found' });
  };
}

let dir: string;
let bo: BackOffice;
let now: number;
let install: typeof INSTALL | null;
let decide: (p: Record<string, unknown>) => AcceptAnswer;
let checked: string[];
let withdrawn: string[];
let notTaken: string[];
const stateFile = () => path.join(dir, 'private', 'load-proposal-feed.json');
const feed = (over: Partial<ProposalFeedDeps> = {}) => createProposalFeed({
  install: () => install, stateFile: stateFile(), now: () => now, fetch: bo.fetch,
  accept: async (p) => { checked.push(String((p as { proposalId?: unknown }).proposalId)); return decide(p as Record<string, unknown>); },
  withdrawn: (id) => { withdrawn.push(id); return { stopped: true }; },
  notTaken: (id) => { notTaken.push(id); return { stopped: true }; },
  ...over,
});
/** A window started now: the start its taken answer says. */
const taken = (p: Record<string, unknown>): AcceptAnswer => ({ ok: true, runId: `run-${String(p.proposalId)}`, id: String(p.proposalId), startedAt: now });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-feed-'));
  bo = new BackOffice();
  now = 1_000_000;
  install = { ...INSTALL };
  decide = taken;
  checked = [];
  withdrawn = [];
  notTaken = [];
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('the proposal feed', () => {
  it('F1. no install, no request', async () => {
    install = null;
    bo.propose('w-1');
    expect(await feed().runOnce()).toMatchObject({ read: 0 });
    expect(bo.requests).toEqual([]);
  });

  it('F2. the token to its own address only, no redirect followed, never the secret', async () => {
    bo.propose('w-1');
    await feed().runOnce();
    expect(bo.requests.length).toBeGreaterThan(1);
    for (const r of bo.requests) {
      expect(r.url.startsWith(`${INSTALL.url}/v1/installs/me/proposals`), r.url).toBe(true);
      expect(r.auth).toBe(`Bearer ${INSTALL.token}`);
      expect(r.redirect).toBe('error');
    }
    expect(JSON.stringify(bo.requests)).not.toContain('secret');
  });

  it('F3. each proposal checked, then answered taken, or refused with its code', async () => {
    bo.propose('w-1');
    bo.propose('w-2');
    decide = (p) => (p.proposalId === 'w-2' ? { ok: false, code: 'rate_over', detail: 'ratePerHour 7', id: 'w-2' } : taken(p));
    expect(await feed().runOnce()).toMatchObject({ read: 2, posted: 2 });
    expect(checked).toEqual(['w-1', 'w-2']);
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'taken' }, { id: 'w-2', state: 'refused', reason: 'rate_over' }]);
    // Its own answers come back in the feed: not checked again.
    await feed().runOnce();
    expect(checked).toEqual(['w-1', 'w-2']);
  });

  it('F4. one not open yet is held, then checked again once it may start', async () => {
    bo.propose('w-1', { notBefore: now + 600_000 });
    decide = (p) => (now < Number(p.notBefore) ? { ok: 'later', id: 'w-1', at: Number(p.notBefore) } : taken(p));
    const f = feed();
    await f.runOnce();
    expect(bo.answers).toEqual([]);
    expect(f.held()).toEqual([{ proposalId: 'w-1', at: now + 600_000 }]);
    await f.runOnce();
    expect(checked).toEqual(['w-1']);
    now += 600_000;
    await f.runOnce();
    expect(checked).toEqual(['w-1', 'w-1']);
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'taken' }]);
    expect(f.held()).toEqual([]);
  });

  it('F25. one checked again is still held while it is checked, no longer once taken, and held again once', async () => {
    bo.propose('w-1', { notBefore: now + 600_000 });
    bo.propose('w-2', { notBefore: now + 600_000 });
    decide = (p) => (now < Number(p.notBefore) ? { ok: 'later', id: String(p.proposalId), at: Number(p.notBefore) }
      : p.proposalId === 'w-1' ? taken(p) : { ok: 'later', id: 'w-2', at: now + 60_000 });
    // Each check again waits until the test lets it go, as accept waits for the pool's plan.
    const gates = new Map<string, () => void>();
    const f = feed({
      accept: async (p) => {
        const id = String((p as { proposalId?: unknown }).proposalId);
        checked.push(id);
        if (now >= Number((p as { notBefore?: unknown }).notBefore)) await new Promise<void>(r => { gates.set(id, r); });
        return decide(p as Record<string, unknown>);
      },
    });
    await f.runOnce();
    expect(f.held().map(h => h.proposalId)).toEqual(['w-1', 'w-2']);
    now += 600_000;
    const pass = f.runOnce();
    await vi.waitFor(() => expect(gates.has('w-1')).toBe(true));
    // w-1 checked again, w-2 next: both still held, so the window still says why they wait.
    expect(f.held().map(h => h.proposalId)).toEqual(['w-1', 'w-2']);
    gates.get('w-1')!();
    await vi.waitFor(() => expect(gates.has('w-2')).toBe(true));
    // w-1 taken: no longer held. w-2 checked again: still held.
    expect(f.held().map(h => h.proposalId)).toEqual(['w-2']);
    gates.get('w-2')!();
    await pass;
    expect(f.held()).toEqual([{ proposalId: 'w-2', at: now + 60_000 }]);
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'taken' }]);
  });

  it('F5. the back office\'s withdrawal stops the window, and is not answered', async () => {
    bo.propose('w-1');
    const f = feed();
    await f.runOnce();
    bo.withdraw('w-1');
    await f.runOnce();
    expect(withdrawn).toEqual(['w-1']);
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'taken' }]);
    // Its end, told afterwards, is not answered either: the proposal is the back office's now.
    f.ended('w-1', 'withdrawn');
    await f.runOnce();
    expect(bo.requests.filter(r => r.method === 'PUT')).toHaveLength(1);
  });

  it('F6. a window\'s end answered stopped with its reason, after its taken', async () => {
    // The run's reason, and the back office's stop code for it (API.md § 9.5: ended, stopped, withdrawn, disk_floor,
    // restarted, error).
    const reasons: Array<[string, string]> = [
      ['window_end', 'ended'], ['switch', 'stopped'], ['disk_floor', 'disk_floor'], ['error', 'error'], ['approval_withdrawn', 'withdrawn'], ['restarted', 'restarted'],
      // F6c: an agent holding a key started while the window ran.
      ['key_holder', 'stopped'],
    ];
    for (const [i] of reasons.entries()) bo.propose(`w-${i}`);
    const f = feed();
    bo.down = true;
    await f.runOnce();
    expect(checked).toEqual([]);
    bo.down = false;
    await f.runOnce();
    // The back office down while the answers are owed: they go later, each stop after its taken.
    bo.down = true;
    for (const [i, [stop]] of reasons.entries()) f.ended(`w-${i}`, stop as never);
    await f.runOnce();
    bo.down = false;
    await f.runOnce();
    expect(bo.answers.filter(a => a.state === 'stopped')).toEqual(reasons.map(([, code], i) => ({ id: `w-${i}`, state: 'stopped', reason: code })));
    for (const [i] of reasons.entries()) {
      const mine = bo.answers.filter(a => a.id === `w-${i}`).map(a => a.state);
      expect(mine).toEqual(['taken', 'stopped']);
    }
  });

  it('F7. the owner\'s Stop or withdrawal refuses what is held', async () => {
    bo.propose('w-1', { notBefore: now + 600_000 });
    bo.propose('w-2', { notBefore: now + 600_000 });
    decide = (p) => ({ ok: 'later', id: String(p.proposalId), at: Number(p.notBefore) });
    const f = feed();
    await f.runOnce();
    f.refuseHeld('stopped');
    expect(f.held()).toEqual([]);
    await f.runOnce();
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'refused', reason: 'stopped' }, { id: 'w-2', state: 'refused', reason: 'stopped' }]);
    bo.propose('w-3', { notBefore: now + 600_000 });
    await f.runOnce();
    f.refuseHeld('withdrawn');
    await f.runOnce();
    expect(bo.answers.at(-1)).toEqual({ id: 'w-3', state: 'refused', reason: 'withdrawn' });
  });

  it('F8. an answer the back office says has moved on is dropped; withdrawn in between: the window stops', async () => {
    bo.propose('w-1');
    bo.propose('w-2');
    const f = feed();
    bo.down = true;
    await f.runOnce();
    bo.down = false;
    // The feed read, the answers owed; the back office withdraws one before they go.
    decide = taken;
    await f.runOnce();
    const before = bo.requests.filter(r => r.method === 'PUT').length;
    expect(before).toBe(2);
    bo.propose('w-3');
    const g = feed({ fetch: async (input, init) => {
      // w-3's taken answered 409: withdrawn in between.
      if (init?.method === 'PUT' && String(input).endsWith('/w-3')) bo.withdraw('w-3');
      return bo.fetch(input, init);
    } });
    await g.runOnce();
    expect(withdrawn).toEqual(['w-3']);
    await g.runOnce();
    await g.runOnce();
    expect(bo.requests.filter(r => r.method === 'PUT' && r.url.endsWith('/w-3'))).toHaveLength(1);
    // A proposal the back office no longer has (404): dropped too.
    g.ended('gone', 'window_end');
    await g.runOnce();
    await g.runOnce();
    expect(bo.requests.filter(r => r.method === 'PUT' && r.url.endsWith('/gone'))).toHaveLength(1);
  });

  it('F9. a restart goes on from its cursor, with what it held and what it owed; a new install starts over', async () => {
    bo.propose('w-1');
    bo.propose('w-2', { notBefore: now + 600_000 });
    decide = (p) => (now < Number(p.notBefore) ? { ok: 'later', id: String(p.proposalId), at: Number(p.notBefore) } : taken(p));
    const f = feed();
    await f.runOnce();
    f.ended('w-1', 'window_end');
    bo.down = true;
    await f.runOnce();
    bo.down = false;
    // A restart: a new feed on the same file.
    const g = feed();
    expect(g.held()).toEqual([{ proposalId: 'w-2', at: now + 600_000 }]);
    await g.runOnce();
    // Nothing read twice; w-2 not due yet.
    expect(checked).toEqual(['w-1', 'w-2']);
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'taken' }, { id: 'w-1', state: 'stopped', reason: 'ended' }]);
    // Another install (registered again): its own feed from its start, nothing of the other's.
    install = { ...INSTALL, installId: '11111111-2222-4333-9555-666666666666', token: 'tbi_other' };
    const h = feed();
    expect(h.held()).toEqual([]);
    await h.runOnce();
    expect(bo.requests.at(-1)?.url).toBe(`${INSTALL.url}/v1/installs/me/proposals`);
  });

  it('F10. a malformed feed: the pass ends quietly, the cursor stays', async () => {
    bo.propose('w-1');
    const f = feed();
    for (const body of ['not json', '[]', '{"proposals": 7}', '{"proposals": [7], "nextCursor": "9"}', '{"proposals": [], "nextCursor": 9}']) {
      bo.feedBody = body;
      expect(await f.runOnce(), body).toMatchObject({ read: 0 });
    }
    expect(checked).toEqual([]);
    bo.feedBody = undefined;
    await f.runOnce();
    expect(checked).toEqual(['w-1']);
  });

  it('F11. two passes at once: the second waits for nothing and answers nothing', async () => {
    bo.propose('w-1');
    const f = feed();
    const [a, b] = await Promise.all([f.runOnce(), f.runOnce()]);
    expect([a.read, b.read].sort()).toEqual([0, 1]);
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'taken' }]);
  });

  it('F16. at most 20 held, the one past them refused invalid; the ids seen and finished kept to the last 1,000', async () => {
    // A back office past its own limit of 20 open proposals, all far in the future.
    for (let i = 1; i <= 25; i++) bo.propose(`far-${i}`, { notBefore: now + 20 * 3_600_000 });
    decide = (p) => ({ ok: 'later', id: String(p.proposalId), at: Number(p.notBefore) });
    const f = feed();
    await f.runOnce();
    expect(f.held().map(h => h.proposalId)).toEqual(Array.from({ length: 20 }, (_, i) => `far-${i + 1}`));
    expect(bo.answers).toEqual(Array.from({ length: 5 }, (_, i) => ({ id: `far-${i + 21}`, state: 'refused', reason: 'invalid' })));
    // Many, each refused: what the feed keeps of them stays bounded.
    decide = (p) => ({ ok: false, code: 'rate_over', detail: 'over', id: String(p.proposalId) });
    for (let i = 1; i <= 1_100; i++) bo.propose(`many-${i}`);
    await f.runOnce();
    await f.runOnce();
    const kept = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as { seen: string[]; final: string[]; held: unknown[] };
    expect(kept.seen.length).toBeLessThanOrEqual(1_000);
    expect(kept.final.length).toBeLessThanOrEqual(1_000);
    expect(kept.held.length).toBe(20);
    expect(kept.seen.at(-1)).toBe('many-1100');
    // 1,125 proposals, each answered and saved in turn: more than the default 5 s on a busy machine.
  }, 30_000);

  it('F17. taken says when the window started, as accept said; a retry says the same', async () => {
    bo.propose('w-1', { notBefore: now - 60_000, notAfter: now + 3_600_000 });
    const startedAt = now + 2_000;
    decide = (p) => ({ ok: true, runId: 'run-1', id: String(p.proposalId), startedAt });
    // The answer cannot go at first: it waits in order, then goes with the same start.
    let fails = 1;
    const sent: unknown[] = [];
    const flaky: typeof fetch = async (input, init) => {
      if (init?.method === 'PUT') sent.push(JSON.parse(String(init.body)));
      return init?.method === 'PUT' && fails-- > 0 ? new Response('{}', { status: 503 }) : bo.fetch(input, init);
    };
    const g = feed({ fetch: flaky });
    await g.runOnce();
    expect(bo.answers).toEqual([]);
    now += 60_000;
    await g.runOnce();
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'taken' }]);
    expect(bo.startedAt.get('w-1')).toBe(startedAt);
    expect(sent).toEqual([{ state: 'taken', startedAt }, { state: 'taken', startedAt }]);
  });

  it('F18. the back office refuses taken (422): the window is told at once, and nothing more is posted of it', async () => {
    bo.propose('w-1', { notBefore: now - 60_000, notAfter: now + 3_600_000 });
    // A clock 20 minutes behind: before notBefore by more than the back office's 5 minutes.
    decide = (p) => ({ ok: true, runId: 'run-1', id: String(p.proposalId), startedAt: now - 20 * 60_000 });
    const f = feed();
    await f.runOnce();
    expect(notTaken).toEqual(['w-1']);
    // The window's stop that follows is posted nowhere (a 409 there), nor is taken sent again.
    f.ended('w-1', 'error');
    await f.runOnce();
    await f.runOnce();
    expect(bo.requests.filter(r => r.method === 'PUT')).toHaveLength(1);
    expect(notTaken).toEqual(['w-1']);
  });

  it('F19. the approval withdrawn: the answers owed go, the feed is not read', async () => {
    bo.propose('w-1', { notBefore: now + 600_000 });
    decide = (p) => ({ ok: 'later', id: String(p.proposalId), at: Number(p.notBefore) });
    const f = feed();
    await f.runOnce();
    f.refuseHeld('withdrawn');
    bo.propose('w-2');
    const gets = () => bo.requests.filter(r => r.method === 'GET').length;
    const before = gets();
    await f.runOnce({ read: false });
    expect(gets()).toBe(before);
    expect(bo.answers).toEqual([{ id: 'w-1', state: 'refused', reason: 'withdrawn' }]);
    expect(checked).toEqual(['w-1']);
  });

  const REPORT = { offered: 3, started: 2, blocked: { max_concurrent: 1, busy_cap: 0, heavy_slot: 0, no_harness: 0 }, ended: 2, killedAtCap: 0 };
  const stopBodies = () => bo.requests.filter(r => r.method === 'PUT' && !r.url.endsWith('/report') && r.body?.includes('"stopped"')).map(r => JSON.parse(r.body!));
  /** A window taken by the feed, then stopped by the owner: its stop owed. */
  const takenThenStopped = async (f: ReturnType<typeof feed>) => {
    bo.propose('w-1');
    await f.runOnce();
    f.ended('w-1', 'switch');
  };

  it('F20. the stop goes with the window\'s report once its counts are final, counted when it goes', async () => {
    let counts: { final: boolean; report: typeof REPORT } = { final: false, report: { ...REPORT, ended: 1 } };
    const f = feed({ reportOf: () => counts });
    await takenThenStopped(f);
    await f.runOnce();
    // A session still ending: the stop waits, in order.
    expect(stopBodies()).toEqual([]);
    expect(bo.states.get('w-1')?.state).toBe('taken');
    counts = { final: true, report: REPORT };
    await f.runOnce();
    expect(stopBodies()).toEqual([{ state: 'stopped', reason: 'stopped', report: REPORT }]);
    expect(bo.reports.get('w-1')).toEqual(REPORT);
    await f.runOnce();
    expect(stopBodies()).toHaveLength(1);
  });

  it('F21. counts not final 10 minutes after the stop: it goes without them; no counts at all: at once, without', async () => {
    const f = feed({ reportOf: () => ({ final: false, report: REPORT }) });
    await takenThenStopped(f);
    await f.runOnce();
    now += 9 * 60_000;
    await f.runOnce();
    expect(stopBodies()).toEqual([]);
    now += 61_000;
    await f.runOnce();
    expect(stopBodies()).toEqual([{ state: 'stopped', reason: 'stopped' }]);
    expect(bo.states.get('w-1')?.state).toBe('stopped');
    // A window with no record to count from.
    bo = new BackOffice();
    fs.rmSync(stateFile(), { force: true });
    const g = feed({ reportOf: () => undefined });
    await takenThenStopped(g);
    await g.runOnce();
    expect(stopBodies()).toEqual([{ state: 'stopped', reason: 'stopped' }]);
  });

  it('F22. a stop refused for its report (422) goes again at once without it', async () => {
    bo.refuseReports = true;
    const f = feed({ reportOf: () => ({ final: true, report: REPORT }) });
    await takenThenStopped(f);
    await f.runOnce();
    expect(stopBodies()).toEqual([{ state: 'stopped', reason: 'stopped', report: REPORT }, { state: 'stopped', reason: 'stopped' }]);
    expect(bo.states.get('w-1')?.state).toBe('stopped');
    await f.runOnce();
    expect(stopBodies()).toHaveLength(2);
  });

  it('F23. withdrawn while it ran: no stop, its report alone once its counts are final, once; a 5xx keeps it', async () => {
    let counts: { final: boolean; report: typeof REPORT } | undefined = { final: false, report: REPORT };
    const f = feed({ reportOf: () => counts });
    bo.propose('w-1');
    await f.runOnce();
    bo.withdraw('w-1');
    await f.runOnce();
    expect(withdrawn).toEqual(['w-1']);
    // The window's own stop, as load-window.ts records it: the back office's withdrawal, never answered.
    f.ended('w-1', 'withdrawn');
    const alone = () => bo.requests.filter(r => r.method === 'PUT' && r.url.endsWith('/w-1/report'));
    await f.runOnce();
    expect(alone()).toEqual([]);
    bo.reportDown = true;
    counts = { final: true, report: REPORT };
    await f.runOnce();
    expect(alone()).toHaveLength(1);
    expect(bo.reports.has('w-1')).toBe(false);
    bo.reportDown = false;
    await f.runOnce();
    expect(alone().map(r => JSON.parse(r.body!))).toEqual([REPORT, REPORT]);
    expect(bo.reports.get('w-1')).toEqual(REPORT);
    await f.runOnce();
    expect(alone()).toHaveLength(2);
    expect(stopBodies()).toEqual([]);
    // Counts never final, past the wait: none goes.
    bo.propose('w-2');
    counts = { final: false, report: REPORT };
    await f.runOnce();
    bo.withdraw('w-2');
    await f.runOnce();
    f.ended('w-2', 'withdrawn');
    now += 11 * 60_000;
    await f.runOnce();
    await f.runOnce();
    expect(bo.requests.filter(r => r.url.endsWith('/w-2/report'))).toEqual([]);
  });

  // QA at #728's gate: a report alone kept after a 409 (its mutant N9) stayed green, F23 answering it 200 and 5xx only.
  // The header's "200 or 409 ends it": here the back office holds another report of the window already.
  it('F23, its 409: a report alone the back office answers 409 is not sent again', async () => {
    const f = feed({ reportOf: () => ({ final: true, report: REPORT }) });
    bo.propose('w-1');
    await f.runOnce();
    bo.withdraw('w-1');
    await f.runOnce();
    bo.reports.set('w-1', { ...REPORT, ended: 0 });
    f.ended('w-1', 'withdrawn');
    const alone = () => bo.requests.filter(r => r.method === 'PUT' && r.url.endsWith('/w-1/report'));
    await f.runOnce();
    expect(alone()).toHaveLength(1);
    await f.runOnce();
    await f.runOnce();
    expect(alone()).toHaveLength(1);
  });

  it('F24. a state kept before reports were owed is read as it is: held proposals and answers owed kept', async () => {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    bo.propose('w-1');
    bo.states.get('w-1')!.state = 'taken';
    bo.startedAt.set('w-1', now);
    fs.writeFileSync(stateFile(), `${JSON.stringify({ version: 1, installId: INSTALL.installId, held: [], outbox: [{ proposalId: 'w-1', state: 'stopped', reason: 'stopped' }], seen: ['w-1'], final: ['w-1'] })}\n`);
    const f = feed({ reportOf: () => ({ final: true, report: REPORT }) });
    await f.runOnce({ read: false });
    expect(stopBodies()).toEqual([{ state: 'stopped', reason: 'stopped', report: REPORT }]);
  });

  it('F13. a proposal the feed gives again is neither checked nor answered twice', async () => {
    bo.propose('w-1');
    // A back office that replays its feed from the start, whatever the cursor.
    const replaying: typeof fetch = async (input, init) => {
      const u = new URL(String(input));
      u.searchParams.delete('cursor');
      return bo.fetch(u.toString(), init);
    };
    const f = feed({ fetch: replaying });
    await f.runOnce();
    await f.runOnce();
    expect(checked).toEqual(['w-1']);
    expect(bo.requests.filter(r => r.method === 'PUT')).toHaveLength(1);
  });

  it('F15. an id not of the contract\'s shape is neither checked, answered nor logged raw; nor is a 409\'s state', async () => {
    const raw = (s: string) => [...s].some((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x61c || (c >= 0x200e && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
    });
    const hostile = `w-1${String.fromCodePoint(0x1b)}[2J${String.fromCodePoint(0x202e)}`;
    bo.propose(hostile);
    bo.propose('x'.repeat(300));
    bo.propose('w-ok');
    const logged: string[] = [];
    const f = feed({ log: (line) => { logged.push(line); } });
    await f.runOnce();
    expect(checked).toEqual(['w-ok']);
    expect(bo.requests.filter(r => r.method === 'PUT').map(r => decodeURIComponent(r.url.split('/').at(-1)!))).toEqual(['w-ok']);
    // A 409 whose proposal state is not one of the contract's: logged without it.
    f.ended('w-ok', 'window_end');
    const odd = `taken${String.fromCodePoint(0x202e)}`;
    const g = feed({ log: (line) => { logged.push(line); }, fetch: async (input, init) => (init?.method === 'PUT'
      ? new Response(JSON.stringify({ error: 'proposal_state', proposal: { state: odd } }), { status: 409 })
      : bo.fetch(input, init)) });
    await g.runOnce();
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.filter(raw)).toEqual([]);
    expect(logged.join('\n')).not.toContain('x'.repeat(300));
  });

  it('F14. a page that says there is no more ends the read', async () => {
    bo.propose('w-1');
    bo.propose('w-2');
    await feed().runOnce();
    expect(bo.requests.filter(r => r.method === 'GET')).toHaveLength(1);
  });

  it('F12. kept in the private folder given, 0600', async () => {
    bo.propose('w-1');
    await feed().runOnce();
    expect(fs.existsSync(stateFile())).toBe(true);
    if (hasPosixModes()) expect(fs.statSync(stateFile()).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(stateFile(), 'utf8')).not.toContain(INSTALL.token);
  });
});
