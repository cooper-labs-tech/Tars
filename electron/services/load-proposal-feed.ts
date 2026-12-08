import * as fs from 'fs';
import * as path from 'path';
import { writeSecretFileSync } from '../utils/secret-file';
import { PROPOSAL_ID, type AcceptAnswer } from './load-proposals';

/** The states the contract gives a proposal (API.md § 9.3): another answer's state is logged as unknown, never raw. */
const STATES = new Set(['proposed', 'taken', 'refused', 'stopped', 'withdrawn']);
import type { LoadReport, LoadStopReason } from './load-run-record';

/**
 * The load windows' proposal feed (trace feature C3, part 4; the owner's decision of 01/12). Tars reads the proposals
 * addressed to its install at the back office (backoffice API.md § 9: `GET /v1/installs/me/proposals`, from its cursor),
 * has each checked against the owner's standing approval and the machine (load-window.ts accept, load-proposals.ts),
 * and says what it did (`PUT /v1/installs/me/proposals/:id`: taken, refused with its code, stopped with why), with its
 * install's token and nothing else: the Mac opens no port, and nothing reaches Tars but what it reads. A proposal not
 * open yet is held, and checked again once it may start; one the back office withdraws stops the window running it.
 * What it keeps (its cursor, the proposals held, the answers owed) is in the private folder, so a restart goes on where
 * it was and answers nothing twice.
 */

export interface ProposalFeedDeps {
  /** The install registered at the configured address while sharing is consented (trace-upload.ts), or none. */
  install(): { url: string; installId: string; token: string } | null;
  /** `~/.tars-private/load-proposal-feed.json`. */
  stateFile: string;
  now(): number;
  fetch?: typeof fetch;
  /** The check, and the window started when it passes (load-window.ts accept). */
  accept(proposal: unknown): Promise<AcceptAnswer>;
  /** The back office withdrew a proposal: the window running it stops (load-window.ts proposalWithdrawn). */
  withdrawn(proposalId: string): { stopped: boolean };
  /** The back office refused the taken answer (422): the window stops at once (load-window.ts notTaken). */
  notTaken(proposalId: string): { stopped: boolean };
  /**
   * A window's report (API.md § 9.6) and whether its counts are final (load-window.ts reportOf); none when this install
   * has nothing to count from.
   */
  reportOf?(proposalId: string): { final: boolean; report: LoadReport } | undefined;
  log?(line: string): void;
}

/**
 * What Tars answers (API.md § 9.3, § 9.5): taken says when the window started, by Tars's clock; a stop, when it was
 * recorded (`at`: how long it may wait for its report's counts) and whether it goes without its report (`bare`: the
 * back office refused it with one, § 9.6).
 */
type Answer = { proposalId: string; state: 'taken'; startedAt: number }
  | { proposalId: string; state: 'refused'; reason: string }
  | { proposalId: string; state: 'stopped'; reason: string; at?: number; bare?: true };

/** How long a stop waits for its window's counts to be final (a session ending after a Stop): then it goes without. */
const REPORT_WAIT_MS = 10 * 60_000;

/**
 * A window's stop as the back office's closed list says it (API.md § 9.5: ended, stopped, withdrawn, disk_floor,
 * restarted, error): the owner's Stop is `stopped`, the owner's withdrawal of the approval `withdrawn`. The back
 * office's own withdrawal of the proposal is its state, never answered. A window ended because an agent holding a
 * key started is `stopped` too: the list has no code of its own for it.
 */
export const STOP_CODES: Record<LoadStopReason, string | null> = {
  window_end: 'ended', switch: 'stopped', disk_floor: 'disk_floor', error: 'error', approval_withdrawn: 'withdrawn', restarted: 'restarted', withdrawn: null,
  key_holder: 'stopped',
};

interface FeedState {
  version: 1;
  /** The install this state is of: another install starts from its own feed's start. */
  installId: string;
  cursor?: string;
  held: Array<{ proposal: Record<string, unknown>; at: number }>;
  outbox: Answer[];
  /** The proposals decided (taken, refused or held): one read again is not checked again. */
  seen: string[];
  /** The proposals Tars has nothing more to say of (refused, stopped, withdrawn, gone). */
  final: string[];
  /**
   * The reports owed alone (API.md § 9.6): a window the back office withdrew while it ran, which has no stop answer,
   * since when. Absent in a state kept before reports were owed.
   */
  reports?: Array<{ proposalId: string; at: number }>;
}

/** The ids seen and finished with, kept: the last 1,000 (save). */
const KEEP = 1000;
/** The proposals held at most: the 20 an install may have open at the back office (API.md § 9, `too_many_open`). */
const HELD_MAX = 20;
const PAGES = 10;
const TIMEOUT_MS = 15_000;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function createProposalFeed(deps: ProposalFeedDeps) {
  const http = deps.fetch ?? fetch;
  const log = deps.log ?? ((line: string) => console.error(`[load] ${line}`));
  const fresh = (installId: string): FeedState => ({ version: 1, installId, held: [], outbox: [], seen: [], final: [] });

  function load(): FeedState {
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(deps.stateFile, 'utf8')); } catch { raw = undefined; }
    const s = raw as Partial<FeedState> | undefined;
    const ok = !!s && s.version === 1 && typeof s.installId === 'string' && Array.isArray(s.held) && Array.isArray(s.outbox) && Array.isArray(s.seen) && Array.isArray(s.final);
    return ok ? s as FeedState : fresh('');
  }
  function save(): void {
    st.seen = st.seen.slice(-KEEP);
    st.final = st.final.slice(-KEEP);
    fs.mkdirSync(path.dirname(deps.stateFile), { recursive: true, mode: 0o700 });
    writeSecretFileSync(deps.stateFile, `${JSON.stringify(st)}\n`);
  }

  // Read as kept; matched to the install when it is asked for (sync), never at creation, which asks nothing.
  let st = load();
  let running = false;
  /** The proposals held taken out of `st.held` to be checked again, until each check answers (due). */
  let checking: FeedState['held'] = [];
  /** Another install than the one this state is of (registered again): its own feed, from its start. */
  const sync = (inst: { installId: string } | null): void => {
    if (inst && st.installId !== inst.installId) st = fresh(inst.installId);
  };

  const request = (inst: { url: string; token: string }, pathAndQuery: string, init: { method: string; body?: string }) =>
    http(`${inst.url.replace(/\/+$/, '')}${pathAndQuery}`, {
      method: init.method,
      headers: { authorization: `Bearer ${inst.token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      ...(init.body ? { body: init.body } : {}),
      // The token goes to this address and no other.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  /** The answers owed, in order; the first that cannot go now stops the rest, so a stop never goes before its take. */
  async function flush(inst: { url: string; token: string }): Promise<number> {
    let posted = 0;
    while (st.outbox.length) {
      const a = st.outbox[0];
      // A stop goes with its window's report once the counts are final, counted now (§ 9.6); while a session still
      // ends after the stop it waits, and the answers after it with it, at most REPORT_WAIT_MS; then it goes without.
      let report: LoadReport | undefined;
      if (a.state === 'stopped' && !a.bare) {
        const counts = deps.reportOf?.(a.proposalId);
        if (counts && !counts.final && deps.now() - (a.at ?? 0) < REPORT_WAIT_MS) return posted;
        if (counts?.final) report = counts.report;
      }
      const body = a.state === 'taken' ? { state: 'taken', startedAt: a.startedAt } : { state: a.state, reason: a.reason, ...(report ? { report } : {}) };
      let res: Response;
      try {
        res = await request(inst, `/v1/installs/me/proposals/${encodeURIComponent(a.proposalId)}`, { method: 'PUT', body: JSON.stringify(body) });
      } catch (err) {
        log(`the back office did not take the answer on ${a.proposalId}: ${(err as Error).message}`);
        return posted;
      }
      if (res.status === 200) {
        posted++;
      } else if (res.status === 409) {
        // It moved on meanwhile: withdrawn, its window stops; anything else, the answer goes no more.
        let moved: unknown;
        try { moved = ((await res.json()) as { proposal?: { state?: unknown } }).proposal?.state; } catch { moved = undefined; }
        if (moved === 'withdrawn') deps.withdrawn(a.proposalId);
        st.final.push(a.proposalId);
        log(`the answer ${a.state} on ${a.proposalId} came after its ${typeof moved === 'string' && STATES.has(moved) ? moved : 'change'}`);
      } else if (res.status === 422 && a.state === 'stopped' && report) {
        // Refused for its report: the stop is what must be recorded, so it goes again at once without it (§ 9.6).
        log(`the back office refused the report with the stop of ${a.proposalId}: the stop goes again without it`);
        st.outbox[0] = { ...a, bare: true };
        save();
        continue;
      } else if (res.status === 404 || res.status === 422) {
        st.final.push(a.proposalId);
        log(`the back office answered ${res.status} to ${a.state} on ${a.proposalId}: not sent again`);
        // A start it refused (its startedAt out of the proposal's span: a clock off): the window must not run unseen
        // there, so it stops now (the Audit's I-2 on #715). Final first, so its stop is posted nowhere.
        if (a.state === 'taken') deps.notTaken(a.proposalId);
      } else {
        // 401 (the install unknown there), a 429 or a 5xx: kept, in order, for a later pass.
        log(`the back office answered ${res.status} to ${a.state} on ${a.proposalId}: kept for later`);
        return posted;
      }
      st.outbox.shift();
      save();
    }
    return posted;
  }

  /**
   * The reports owed alone (§ 9.6: a window the back office withdrew while it ran), each once its counts are final:
   * 200, or a 409 (stored already, or the proposal not in a state that takes one), or a 404 or a 422 ends it; anything
   * else keeps it for a later pass. Counts never final within REPORT_WAIT_MS, or none at all: nothing is sent.
   */
  async function flushReports(inst: { url: string; token: string }): Promise<number> {
    let posted = 0;
    for (const owed of [...(st.reports ?? [])]) {
      const counts = deps.reportOf?.(owed.proposalId);
      const done = () => { st.reports = (st.reports ?? []).filter(r => r.proposalId !== owed.proposalId); save(); };
      if (!counts || (!counts.final && deps.now() - owed.at >= REPORT_WAIT_MS)) { done(); continue; }
      if (!counts.final) continue;
      let res: Response;
      try {
        res = await request(inst, `/v1/installs/me/proposals/${encodeURIComponent(owed.proposalId)}/report`, { method: 'PUT', body: JSON.stringify(counts.report) });
      } catch (err) {
        log(`the back office did not take the report of ${owed.proposalId}: ${(err as Error).message}`);
        continue;
      }
      if (res.status === 200) posted++;
      if ([200, 404, 409, 422].includes(res.status)) done();
      else log(`the back office answered ${res.status} to the report of ${owed.proposalId}: kept for later`);
    }
    return posted;
  }

  /** A proposal refused with its code, its answer owed. */
  function refuse(id: string, code: string): void {
    st.outbox.push({ proposalId: id, state: 'refused', reason: code });
    st.final.push(id);
  }

  /**
   * A proposal held until `at`. Past the 20 an install may have open the back office broke its own limit (the Audit's
   * I-1 on #705): the one more is refused `invalid`, so what is kept stays bounded whatever it sends.
   */
  function hold(p: Record<string, unknown>, id: string, at: number): void {
    if (st.held.length >= HELD_MAX) {
      log(`${id} refused: ${HELD_MAX} proposals are held already, the most an install may have open`);
      refuse(id, 'invalid');
      return;
    }
    st.held.push({ proposal: p, at });
  }

  /** One proposal checked: taken, held until it may start, or refused with its code. */
  async function decide(p: Record<string, unknown>, id: string): Promise<void> {
    let r: AcceptAnswer;
    try {
      r = await deps.accept(p);
    } catch (err) {
      // Tars's own check failed, which is no refusal of the proposal: checked again in a minute.
      log(`${id} could not be checked: ${(err as Error).message}`);
      hold(p, id, deps.now() + 60_000);
      return;
    }
    if (r.ok === true) st.outbox.push({ proposalId: id, state: 'taken', startedAt: r.startedAt });
    else if (r.ok === 'later') hold(p, id, r.at);
    else refuse(id, r.code);
  }

  /** The feed from the cursor, page by page; a malformed page ends the pass and the cursor stays. */
  async function read(inst: { url: string; token: string }): Promise<number> {
    let read = 0;
    for (let page = 0; page < PAGES; page++) {
      let body: unknown;
      try {
        const res = await request(inst, `/v1/installs/me/proposals${st.cursor ? `?cursor=${encodeURIComponent(st.cursor)}` : ''}`, { method: 'GET' });
        if (res.status !== 200) { log(`the proposals' feed answered ${res.status}`); return read; }
        body = JSON.parse(await res.text());
      } catch (err) {
        log(`the proposals' feed could not be read: ${(err as Error).message}`);
        return read;
      }
      const next = isObject(body) ? body.nextCursor : undefined;
      if (!isObject(body) || !Array.isArray(body.proposals) || !body.proposals.every(isObject) || !(typeof next === 'string' || next === null || next === undefined)) {
        log('the proposals\' feed was not one: the cursor stays');
        return read;
      }
      for (const p of body.proposals as Array<Record<string, unknown>>) {
        read++;
        // Only an id of the contract's shape is checked, answered or written in the log: any other is the sender's text.
        const id = typeof p.proposalId === 'string' && PROPOSAL_ID.test(p.proposalId) ? p.proposalId : undefined;
        if (!id) {
          log('a proposal whose id is not of the contract\'s shape was skipped');
          continue;
        }
        if (p.state === 'withdrawn') {
          st.held = st.held.filter(h => h.proposal.proposalId !== id);
          st.outbox = st.outbox.filter(a => a.proposalId !== id);
          if (!st.final.includes(id)) {
            deps.withdrawn(id);
            st.final.push(id);
          }
        } else if (p.state === 'proposed' && !st.seen.includes(id)) {
          st.seen.push(id);
          await decide(p, id);
        }
        // Its own answers come back as taken, refused or stopped: nothing to do.
      }
      const moved = typeof next === 'string' && next !== st.cursor;
      if (typeof next === 'string') st.cursor = next;
      save();
      // The back office says whether another page waits (`more`, § 9.4); a feed that does not say is read until a
      // page brings nothing or the cursor stays.
      if (body.more === false || body.proposals.length === 0 || !moved) return read;
    }
    return read;
  }

  /**
   * The proposals held whose start has come, checked again. Each is still said held (held()) until its check answers,
   * so the window that shows why it waits does not drop it meanwhile; then it is taken, refused or held again.
   */
  async function due(): Promise<void> {
    const now = deps.now();
    const ready = st.held.filter(h => h.at <= now);
    st.held = st.held.filter(h => h.at > now);
    checking = ready;
    for (const h of ready) {
      await decide(h.proposal, String(h.proposal.proposalId));
      checking = checking.filter(x => x !== h);
    }
  }

  return {
    /**
     * One pass: the answers owed, the feed, the proposals due, the answers again. A pass under way: nothing. With the
     * approval withdrawn (`read: false`), the answers owed only: an install whose user withdrew it reads no feed
     * (API.md § 9.5), and the refusals and stops the withdrawal made still go.
     */
    async runOnce(o: { read?: boolean } = {}): Promise<{ read: number; posted: number }> {
      if (running) return { read: 0, posted: 0 };
      running = true;
      try {
        const inst = deps.install();
        if (!inst) return { read: 0, posted: 0 };
        sync(inst);
        let posted = await flush(inst);
        // The reports owed alone go once a pass, at its end.
        if (o.read === false) return { read: 0, posted: posted + await flushReports(inst) };
        const n = await read(inst);
        await due();
        save();
        posted += await flush(inst);
        posted += await flushReports(inst);
        return { read: n, posted };
      } finally {
        running = false;
      }
    },
    /** A proposal's window ended (load-window.ts setStop): `stopped` with why, owed to the back office. */
    ended(proposalId: string, reason: LoadStopReason): void {
      const code = STOP_CODES[reason];
      // The back office's own withdrawal is never answered: the window's report goes alone (§ 9.6), once final.
      if (reason === 'withdrawn') {
        if (!(st.reports ?? []).some(r => r.proposalId === proposalId)) st.reports = [...(st.reports ?? []), { proposalId, at: deps.now() }];
        save();
        return;
      }
      if (!code || st.final.includes(proposalId)) return;
      st.outbox.push({ proposalId, state: 'stopped', reason: code, at: deps.now() });
      st.final.push(proposalId);
      save();
    },
    /** The owner's Stop (`stopped`) or withdrawal (`withdrawn`): every proposal held is refused so. */
    refuseHeld(code: 'stopped' | 'withdrawn'): void {
      for (const h of st.held) {
        const id = String(h.proposal.proposalId);
        st.outbox.push({ proposalId: id, state: 'refused', reason: code });
        st.final.push(id);
      }
      st.held = [];
      save();
    },
    /** The proposals held, those being checked again included (due). */
    held: (): Array<{ proposalId: string; at: number }> => {
      sync(deps.install());
      return [...st.held, ...checking].map(h => ({ proposalId: String(h.proposal.proposalId), at: h.at }));
    },
  };
}

export type ProposalFeed = ReturnType<typeof createProposalFeed>;
