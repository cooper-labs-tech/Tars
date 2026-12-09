// E2E: the real server against a real Postgres, in a throwaway setup, driven over HTTP only
// (and the CLI an operator runs). Each step names what a user of the back-office relies on.
//
// Run: npm run test:e2e   (PG_BIN=<folder of initdb> when initdb is not found by itself)
// Artefact: .runs/<time>/ holds asserted.json (every value checked), server.log and reproduce.txt.
//
// A request's side mark (the owner's decision of 26/11): the ways it can fail, written before the code.
// S1. A request sent with `side` is refused as an unknown field, so a Tars that marks its side
//     requests cannot upload at all.
// S2. `side: true` or `false` is not stored, or not returned by a read route that returns requests
//     (the session detail, the join by upstream request id).
// S3. A request sent without `side` (a Tars before the mark) reads back as `false`. A side request
//     would then pass as a main one, unseen. It must read back as `null`: unknown, which readers
//     treat as side (fail closed).
// S4. `side` is left out of a read instead of `null`, so a reader cannot tell unknown from a
//     server before the field.
// S5. A request sent again without `side` erases the mark it had.
//
// Migration 002 over a database that already holds requests (QA, written before the step): the
// suite's own migrations above run on an empty database, where neither of these can show.
// M1. Its up gives the requests from before it a mark: `false` would pass a side request off as a
//     main one. They must read back `null`, every other value as it was.
// M2. Its down loses a request, or a value of one, along with the marks it is meant to drop.
// M3. (QA, 01/12) A down drops more than its own up added: 008's down also dropping 006's requests.upstream_ms.
//     A comparison that leaves out every migration's columns at every step cannot see it, so each step leaves
//     out only the columns of the migrations already gone down, and the schema after it must be the schema
//     before the downs less exactly what those migrations' up files add.
//
// Load window proposals (the owner's decision of 01/12, API.md § 9): the ways they can fail, written before the code.
// P1. A reader or install token proposes, or a proposer token reads traces, uploads, or reads an install's proposals.
// P2. The proposer token is not issued on the owner's own page, shown once and kept as a hash, or it still opens
//     anything once revoked.
// P3. A malformed proposal (a fraction, an unknown field, a notAfter more than 24 hours after notBefore) is stored,
//     or one addressed to an install that does not exist, or (I-1) one whose model holds a control or bidi character.
// P4. The same proposal sent again is not 200 and unchanged, or another body under the same id is not 409.
// P5. An install sees, or answers, a proposal addressed to another; or its feed misses one addressed to it, or gives
//     one change twice.
// P6. A move the states do not allow (stopped from proposed, refused after taken, stopped after withdrawn) is
//     applied instead of 409 with the proposal as it stands; a malformed answer is not 422; a repeat is not 200.
// P7. The proposer's feed does not show each answer with its reason and times, or a withdrawal of a running
//     window does not reach the install's feed.
// P8. A 21st open proposal on one install is taken, or a final one still counts as open, or a taken (running) one
//     no longer counts.
// P9. An install's proposals outlive its deletion.
// P10. (#700's Audit, M1) Proposers are not kept apart: a second proposer token reads another's proposal, finds it in
//      its feed, withdraws it, or learns from a PUT under its id that the id is taken (409 where an unknown is 404).
// P11. (01/12, load windows) A session a load window ran is refused, or its `trigger: "load"`, `loadProposalId` and
//      `loadTaskId` do not read back on the reader's routes; or a load session without its ids is stored.
// P13. (01/12, the outside project's ask) A load session's `firstInstructionSha256` does not read back, or is taken
//      with another trigger.
// P12. The window's start: a taken answer without `startedAt`, or one outside the window's range by more than 5
//      minutes, is applied; the proposer does not read it back; or the same taken with another start is a repeat;
//      or a window taken, then withdrawn, no longer says when it started (API.md § 9: `null` only for one never taken).
//
// The request feed (01/12, API.md § 6.7, GET /v1/read/requests without upstreamRequestId): the ways it can fail,
// written before the code.
// R1. A request is missing from the feed, or comes twice with nothing new; a request sent again does not come back
//     once after the reader's cursor.
// R2. It hands out content: the messages, or any message hash.
// R3. A filter (from, to, model, harness, install) lets through a request it should not, or holds back one it should;
//     at a request's own start, `from` holds it back or `to` lets it through (§ 6.7: from included, to excluded).
// R4. A limit of 0 or over 1,000, or a malformed cursor, is not a 400; a page of `limit` does not say there is more.
// R5. An install's token, or no token, reads it.
// R6. With `upstreamRequestId` it is no longer § 6.5's join.
//
// A reader's own record and the health route (01/12, API.md § 2, § 6.8 and § 1): the ways they can fail, written
// before the code.
// H1. `GET /v1/health` asks for a token, or answers more than `{ok: true}` (a version tells a scanner which flaws
//     apply; a count or a host tells more).
// H2. It is not limited per address, though it reaches the database without a token.
// H5. (#721's Audit, M1) Another route answers health without a token and without the limit (`/healthz`, public
//     through the proxy's catch-all), so H1 and H2 hold for one path only.
// H3. `GET /v1/read/me` opens to an install's token or to none, or does not give the reader its name, its dates, the
//     back-office's version and schema, and the limits that hold for it. (QA's gate at 193ce8295, a case added after the
//     code, which already met it:) or it gives another reader's record, or answers a revoked token.
// H4. The limits it states are not the ones the routes hold: its page bounds refused, or one past them taken.
//
// The endpoint class (01/12, API.md § 5, the Audit's C2): the ways it can fail, written before the code.
// N1. A session's `endpointProvider` and `endpointHost` are not stored, or not read back on § 6.1 and § 6.2 (`null`
//     when never sent).
// N2. A provider off the list, or a host off it (a private one), refuses the batch, or is stored as sent.
// N3. Sent again without them, a session loses them.
// N4. (#722's Audit, I-2, 02/12) A session's `endpointName`, a free label no Tars sends, is taken, stored or read back
//     on § 6.1 or § 6.2; or the sessions table keeps a column for it after the migrations, or 014's down loses a row.
//
// The outcome documented (01/12, API.md § 5, the Audit's C1): the ways it can fail, written before the code.
// O1. An outcome as the trace stack writes it today (task, tasks, #689's gates, #705's load) is refused, or does not
//     read back exactly as sent, every key the contract does not name included.
// O2. A named key of the wrong type is stored instead of refusing the batch with `invalid_batch`.
// O3. An absolute path in `outcome.load.startContext.files` is stored as sent, or refuses the batch, instead of
//     being stored as `<path>/<its file name>`.
// O4. (#723's Audit) A gate's report that is an absolute path is stored as sent, or a startContext path that climbs
//     with ".." is kept.
//
// A load window's report (01/12, API.md § 9.6): the ways it can fail, written before the code.
// Q1. A stop with a report does not store it, or the proposer does not read it (`null` before any).
// Q2. The same stop and report again is not a 200 that changes nothing; another report on the same window is not 409.
// Q3. A window the proposer withdrew while it ran cannot get its report, or gets two; a window never taken gets one.
//     (QA's gate at 7abba1ab6, a case added after the code, which already met it:) or the report alone is no change
//     the proposer's feed shows after its cursor.
// Q5. (#724's Audit, M1) A window still running takes a report alone: a stop with other, final counts is then refused,
//     and the window stays taken, holding an open place.
// Q4. A malformed report, or one on an answer other than a stop, is stored.
//
// The stats (01/12, API.md § 6.9): the ways they can fail, written before the code.
// S1. A group of fewer than 5 distinct installs is shown, or is not counted in `suppressed`; a total row is given.
//     (QA's gate at 97be91168, a case added after the code, which already met it:) a group of exactly 4 is shown.
// S2. An install whose share switch is off is counted.
// S3. `groupBy` takes install, project or agent; or a key, a value or anything in the answer names an install, a
//     session, a project or an agent.
// S4. A metric is not what its rows make it, for a known set: the counts, the token sums, the percentiles (nearest
//     rank), the errors by status, the cancels by cause, the tool calls, the outcomes, the interventions, liveSessions,
//     and the concurrency (its max from a sweep, above what its minute samples see).
// S5. Rows outside [from, to) are counted.
// S6. An install's token reads them.
// S7. (The Audit's read, 01/12) An hour's concurrency leaves out the requests carried into it, open across its start,
//     or counts what they did before it.
// S8. (#725's Audit, I-2) A range's first minutes undercount: the requests started before `from` and still in flight
//     at it are left out of the concurrency.
//
// One session deleted on its install's word (DELETE /v1/sessions/{sessionId}, 27/11: a session Tars sent and then
// deleted, by its user or by its own retention, is deleted here too). The ways it can fail, written before the code:
// D1. The session stays readable, or its turns, its requests, or a blob only it used stay.
// D2. A blob another session still uses goes with it: one of the same install, or one another install sent too.
// D3. Readers are not told: no tombstone, one without the session's id, or one under a reason they do not know.
// D4. Asked again (a retry after a lost answer), it fails, or tells readers twice.
// D5. An install deletes a session of another install that has the same id, or an id it never sent answers anything
//     but 200 with nothing deleted, which would tell it what others hold.
// D6. Without the install's token (none, a reader's) something is deleted.
// D7. The operator's deletion log has no receipt for it, or the install's stored bytes still count what went.
//
// A session's environment and power events, a request's live count (27/11, the first trace wave): the ways it
// can fail, written before the code.
// E1. A session sent with `environment` or `events`, or a request with `liveSessions`, is refused as an unknown field,
//     so every upload of a Tars that sends them fails.
// E2. They are not stored, or not read back: the session on the list (§ 6.1) and in the detail (§ 6.2), the request
//     in the detail and on the join (§ 6.5), each with the shape it was sent in.
// E3. A session or request sent without them (an older Tars) reads back other than `null`, or without the key.
// E4. Sent again without them, a session or request loses the ones it had.
// E5. A malformed one is taken: an environment key it does not know (a serial number), a wrong type, a kind of
//     event it does not know, a negative count. The batch must be refused whole (422), and nothing of it stored.
// E6. A deleted session leaves its environment, its events or its requests' counts in any table.
// E7. The environment reaches the operator's deletion log, or the server's own log.
// E8. Migration 003 over a database that holds them: its down loses a row or a value other than the three new
//     ones, or its up gives the rows from before it a value other than `null`.
//
// What started a session, the demand it never served, and a request's cancel (27/11, the second trace wave): the
// ways it can fail, written before the code.
// L1. A session sent with `start` or `lostDemand`, a turn with `taskRef`, or a request with `cancel`, is refused as an unknown field.
// L2. They are not stored, or not read back with the shape they were sent in: the session on the list and in the
//     detail, the request in the detail and on the join.
// L3. Sent without them (an older Tars), they read back other than `null`, or without the key.
// L4. Sent again without them, a session or request loses them.
// L5. A malformed one is taken (a key not in the shape, a name where a word belongs, a negative time); the batch
//     must be refused whole.
// L6. A deleted session leaves them in any table; migration 004's down loses anything else, its up reads them null.
// L8. A `start.branch` over 255 bytes refuses the whole batch instead of being cut.
// L7. A session uploaded again after its end with a changed outcome (its pull request merged) is not updated, or a
//     reader holding its cursor does not get it again. And `lostDemandOmitted` is refused or not read back.
//
// How a session was masked, and what was done to each turn (27/11, the third trace wave): the ways it can fail,
// written before the code.
// K1. A session sent with `maskingVersion` or `maskCounts`, or a turn with `interventions`, is refused as unknown.
// K2. They are not stored, or not read back with their shape: the session on the list and in the detail, the turn
//     in the detail.
// K3. Sent without them (an older Tars), they read back other than `null`, or without the key.
// K4. Sent again without them, a session or turn loses them.
// K5. A malformed one is taken (a seventh count, a missing one, a name where a kind belongs, `during` outside its
//     two); the batch must be refused whole.
// K6. A deleted session leaves them in any table; migration 005's down loses anything else, its up reads them null.
//
// The timings and a turn's workspace (27/11, the fourth trace wave): the ways it can fail, written before the code.
// T1. A session sent with `rttMedianMs` or `clockOffsetMs`, a request with `rttMs`, `clockOffsetMs`, `queueMs` or
//     `upstreamMs`, or a turn with its workspace (heads, trees, counts, `reverted`, `survivalBasis`), is refused.
// T2. They are not stored exactly (a fraction rounded, a negative offset lost), or not read back: the session on
//     the list and in the detail, the request in the detail and on the join, the turn in the detail.
// T3. Sent without them (an older Tars, or an endpoint without Server-Timing), they read back other than `null`.
// T4. A session uploaded again after its end (a merge, a deleted branch) does not update a turn's survival; or one
//     sent again without a value loses the one it had.
// T5. A malformed one is taken (a negative queue time, a head not 40 or 64 hex, a basis outside its three).
// T6. Migration 006's down loses anything else, its up reads them null.
//
// The training consent (27/11, A5): the ways it can fail, written before the code.
// C1. A session sent with `consent {training}` is refused, or not read back; one sent without it reads other than null.
// C2. An install cannot set its current value (PUT /v1/installs/me/consent), or sets it without its token, or with a
//     reader's, or with a value that is not a boolean.
// C3. The current value is not on every read of the install's sessions (`installConsent`), or another install's
//     shows on them.
// C4. An install that turns training off and then uploads nothing is never seen: the consent feed
//     (GET /v1/read/install-consent) must show the change. Two changes show both, in order; a cursor gives only
//     what came after it.
// C5. An install's token reads the feed, or a reader's token is refused it.
// C6. The value set at registration is not in the feed.
// C7. A deleted install's changes stay in the feed (its tombstone is in the deletions feed already).
// C8. Migration 007's down loses anything else, its up reads them null.
//
// What the harness was given, its compactions, and each request's reset, gap and tool calls (28/11, C1 and C2):
// the ways it can fail, written before the code.
// X1. A session sent with `contextWindowGiven`, `outputCapGiven`, `autoCompaction`, `compactions` (sent `[]` on every
//     session) or `compactionsOmitted` (#687's Audit), or a request with `contextReset`, `gap`, `toolCalls` or
//     `toolCallsOmitted`, is refused.
// X2. They are not stored, or not read back as sent: the session on the list and in the detail, the request in the
//     detail and on the join; a gap's nulls and a tool call's null exit kept as null.
// X3. Sent without them (an older Tars), they read back other than `null`, or without the key.
// X4. Sent again without them, a session or request loses them.
// X5. A malformed one is taken (a window under 1,024, a compaction kind outside its three, a gap's author outside
//     #680's list, a 65th tool call); the batch must be refused whole.
// X6. Migration 008's down loses anything else, its up reads them null.
//
// A session's attribution marks (10/12, an outside team's import of API v1, which read them as optional): the ways it
// can fail, written before the code.
// A1. A session sent without `mixed` or `unknownTurns`, or with either null, reaches the database, which refuses it
//     (NOT NULL): the client gets a 500 and retries the batch for ever, and is never told which field is missing.
// A2. The server fills a missing mark in (`mixed: false`, `unknownTurns: 0`), so a session the client could not vouch
//     for reads back as clean: the server never turns a missing mark into a value (§ 6.2, as for `side`).
// A3. The batch is not refused whole: one of its rows is stored.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { startPostgres, startServer, runCli, filesUnder, ROOT, type Pg, type Server } from './harness.ts';
import { connect, migrateUp, migrateDown, migrations, type Db } from '../src/db.ts';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const asserted: Record<string, unknown> = {};
const note = (k: string, v: unknown) => { asserted[k] = v; return v; };

let db: Pg;
let srv: Server;
let env: Record<string, string>;
let blobDir: string;
const OWNER_PASSWORD = 'correct horse battery staple';

async function call(method: string, path: string, opts: { token?: string; body?: unknown; raw?: Buffer; encoding?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: Buffer | undefined;
  if (opts.raw) { body = opts.raw; headers['content-type'] ??= 'application/octet-stream'; }
  else if (opts.body !== undefined) {
    body = Buffer.from(JSON.stringify(opts.body));
    headers['content-type'] = 'application/json';
    if (opts.encoding === 'gzip') body = gzipSync(body);
    if (opts.encoding === 'zstd') body = zstdCompressSync(body);
  }
  if (opts.encoding) headers['content-encoding'] = opts.encoding;
  const res = await fetch(srv.base + path, { method, headers, body, redirect: 'manual' });
  const buf = Buffer.from(await res.arrayBuffer());
  let json: any;
  try { json = JSON.parse(buf.toString()); } catch { json = undefined; }
  return { status: res.status, json, buf, headers: res.headers };
}

// The messages of one small session: a system prompt, a task, a tool call, its result, an answer.
const msgs = {
  system: Buffer.from(JSON.stringify({ role: 'system', content: 'You are a coding agent.' })),
  user: Buffer.from(JSON.stringify({ role: 'user', content: 'List the files.' })),
  call: Buffer.from(JSON.stringify({ role: 'assistant', tool_calls: [{ id: 'c1', function: { name: 'shell', arguments: '{"command":"ls"}' } }] })),
  result: Buffer.from(JSON.stringify({ role: 'tool', tool_call_id: 'c1', content: 'a.txt\nb.txt' })),
  answer: Buffer.from(JSON.stringify({ role: 'assistant', content: 'Two files: a.txt and b.txt.' })),
};
const tools = Buffer.from(JSON.stringify([{ type: 'function', function: { name: 'shell', parameters: { type: 'object' } } }]));
const h = Object.fromEntries(Object.entries(msgs).map(([k, v]) => [k, sha(v)])) as Record<keyof typeof msgs, string>;
const toolsHash = sha(tools);
const T0 = Math.floor(Date.now() / 1000) * 1000 - 3_600_000;
const PROJECT = 'a'.repeat(64);
// A session's environment as Tars reads it (exact values), and its power events.
const ENV = {
  osName: 'macOS', osVersion: '15.6.1', kernel: '24.6.0', arch: 'arm64', machineModel: 'Mac15,3', chip: 'Chip-E2E-7731', cpuCores: 8,
  ramBytes: 17179869184, tarsVersion: '2.0.7', tarsArch: 'arm64', locale: 'de-DE', timeZone: 'Europe/Berlin', utcOffsetMinutes: 60, onBattery: false,
};
const EVENTS = [{ at: T0 + 1000, kind: 'sleep' }, { at: T0 + 2000, kind: 'wake' }];
// What started a session, the tasks it lost, and a request cut while held.
const START = {
  trigger: 'task', via: 'api', taskRef: 't-0e2e0001', taskId: 'task-e2e-1', requesterAgentId: 'agent-0', queuedAt: T0 - 5000, handedAt: T0 - 4000,
  firstRequestAt: T0, commit: '0123456789abcdef0123456789abcdef01234567', branch: 'feat/e2e', redelegatedFrom: 'tr_before',
};
const LOST = [{ kind: 'queue_drop', ref: 't-0e2e0002', queuedAt: T0 - 3000, at: T0 + 500, reason: 'cancelled' }];
const CANCEL = { by: 'harness', cause: 'abandoned_while_held', at: T0 + 3000, deliveredBytes: 0 };
// The timings, from the endpoint's Server-Timing, and what a turn changed in the repository.
const TIMING_SESSION = { rttMedianMs: 41.5, clockOffsetMs: -12.25 };
const TIMING_REQUEST = { rttMs: 40.75, clockOffsetMs: -3.5, queueMs: 0, upstreamMs: 812.3 };
const WORKSPACE = {
  startHead: 'a'.repeat(40), endHead: 'b'.repeat(40), startTree: 'c'.repeat(64), endTree: 'd'.repeat(64), filesChanged: 3, linesAdded: 120,
  linesRemoved: 7, changedLines: 127, survivedLines: 127, reverted: false, survivalBasis: 'session_end',
};
// The columns migration 006 adds, left out where a migration step compares every other value.
// What the harness was given and its compactions (C2), a request's context reset, its gap and its tool calls (C1).
const CONTEXT = {
  contextWindowGiven: 200000, outputCapGiven: 32000, autoCompaction: 'on', compactionsOmitted: 7,
  compactions: [{ at: T0 + 1500, kind: 'compact', before: 180000, after: 40000, requestId: 'req-2', source: 'harness' }, { at: T0 + 2200, kind: 'truncate', source: 'wire' }],
};
const CONTEXT_RESET = { kind: 'compact', droppedTokens: 140000 };
const GAP = { ms: 5000, toolMs: 3000, inputWaitMs: 1500, inputBy: 'user', heldMs: 0, harnessMs: 500 };
const TOOL_CALLS = [
  { toolCallId: 'call_3f9a8b7c6d5e4f3a2b1c0d9e', exit: 0, ms: 1200, denied: false, timedOut: false, failed: false, truncated: true, truncatedBytes: 4096 },
  { toolCallId: 'call_0a1b2c3d4e5f6a7b8c9d0e1f', exit: null, ms: null, denied: true, timedOut: false, failed: false, truncated: false },
];
// What each migration after 001 adds, read from its own up file: the tables it creates and, per table, the columns.
// The migration step leaves out of its comparison only what the migrations already gone down added (M3).
const MIGRATION_ADDS = readdirSync(join(ROOT, 'migrations')).filter((f) => /^\d{3}_.+\.up\.sql$/.test(f) && f >= '002').sort().map((f) => {
  const sql = readFileSync(join(ROOT, 'migrations', f), 'utf8');
  return {
    version: f.slice(0, 3),
    tables: [...sql.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]),
    columns: [...sql.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/g)].map((m) => `${m[1]}.${m[2]}`),
    // What an up drops (014: a column no Tars sends): its down gives the column back, empty.
    drops: [...sql.matchAll(/ALTER TABLE (\w+) DROP COLUMN (?:IF EXISTS )?(\w+)/g)].map((m) => `${m[1]}.${m[2]}`),
  };
});
// How a session was masked, and what was done to a turn.
const MASK = { maskingVersion: 'tars-scrub-2', maskCounts: { SECRET: 2, EMAIL: 1, IP: 0, PERSON: 3, HOME: 4, PHONE: 0 } };
const INTERVENTIONS = {
  interrupted: { at: T0 + 2500, by: 'esc', during: 'answer' }, restarted: { at: T0 + 2600, by: 'restart' }, next: { by: 'user', delaySec: 12.5 },
  corrected: true, redelegated: { to: 'tr_later', at: T0 + 9000 },
};

function session(over: Record<string, unknown> = {}) {
  return {
    sessionId: 'sess-1', agentId: 'agent-1', projectKey: PROJECT, harness: 'codex', harnessVersion: '0.163.0',
    endpointKey: 'e'.repeat(16), model: 'open-model-a', startedAt: T0, finalStatus: 'open',
    turnCount: 1, requestCount: 2, tokensIn: 300, tokensCached: 100, tokensOut: 40, mixed: false, unknownTurns: 0, ...over,
  };
}
const turn = { turnId: 'turn-1', sessionId: 'sess-1', index: 0, startedAt: T0, endedAt: T0 + 5000, requestCount: 2, toolCallCount: 1, toolErrorCount: 0,
  toolMs: 900, modelMs: 3100, tokensIn: 300, tokensCached: 100, tokensOut: 40, finalStatus: 'done', finalFinishReason: 'stop', author: 'orchestrator', authorDetail: 'agent-0' };
const requests = [
  { requestId: 'req-1', sessionId: 'sess-1', turnId: 'turn-1', seq: 0, upstreamRequestId: 'up-111', surface: 'openai_chat', modelRequested: 'open-model-a',
    modelServed: 'open-model-a', params: { temperature: 0.2 }, toolsHash, startedAt: T0, ttftMs: 200, totalMs: 1500, tokensIn: 120, tokensCached: 0,
    tokensOut: 20, status: 200, finishReason: 'tool_calls', streamed: true, side: false, reqBytes: 900, respBytes: 300,
    messages: [{ position: 0, hash: h.system, direction: 'input' }, { position: 1, hash: h.user, direction: 'input' }, { position: 2, hash: h.call, direction: 'output' }] },
  { requestId: 'req-2', sessionId: 'sess-1', turnId: 'turn-1', seq: 1, upstreamRequestId: 'up-222', surface: 'openai_chat', startedAt: T0 + 2400,
    totalMs: 1600, tokensIn: 180, tokensCached: 100, tokensOut: 20, status: 200, finishReason: 'stop', streamed: true,
    messages: [{ position: 0, hash: h.system, direction: 'input' }, { position: 1, hash: h.user, direction: 'input' }, { position: 2, hash: h.call, direction: 'input' },
      { position: 3, hash: h.result, direction: 'input' }, { position: 4, hash: h.answer, direction: 'output' }] },
];
const messages = [
  { hash: h.system, role: 'system', createdAt: T0, size: msgs.system.length },
  { hash: h.user, role: 'user', createdAt: T0, size: msgs.user.length },
  { hash: h.call, role: 'assistant', createdAt: T0, size: msgs.call.length, toolCallCount: 1 },
  { hash: h.result, role: 'tool', createdAt: T0, size: msgs.result.length },
  { hash: h.answer, role: 'assistant', createdAt: T0, size: msgs.answer.length },
];

// The owner's browser: a cookie jar of one, and the CSRF token read from each page.
let cookie = '';
async function page(path: string) {
  const res = await fetch(srv.base + path, { headers: { cookie }, redirect: 'manual' });
  return { status: res.status, html: await res.text(), location: res.headers.get('location') };
}
async function form(path: string, fields: Record<string, string>) {
  const res = await fetch(srv.base + path, {
    method: 'POST', redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', origin: srv.base },
    body: new URLSearchParams(fields).toString(),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: res.status, html: await res.text(), location: res.headers.get('location') };
}
const csrfOf = (html: string) => /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';

describe('trace back-office, end to end', () => {
  let installA = { id: '', token: '' };
  let installB = { id: '', token: '' };
  const reader = { id: '', token: '' };
  const proposer = { id: '', token: '' };
  let cursor = '';

  before(async () => {
    db = await startPostgres();
    blobDir = mkdtempSync(join(tmpdir(), 'tbo-blobs-'));
    const hash = runCli(['hash-password'], {}, OWNER_PASSWORD).trim();
    env = { ...db.env, BACKOFFICE_DATA_DIR: blobDir, BACKOFFICE_OWNER_PASSWORD_HASH: hash, BACKOFFICE_RETENTION_SWEEP_MS: '0' };
    // A server whose schema is behind refuses to start.
    await assert.rejects(startServer(env), /schema/);
    note('start.schemaBehind', 'refused');
    // Migrations are reversible: up, down to nothing, up again.
    runCli(['migrate', 'up'], env);
    runCli(['migrate', 'down', '--all'], env);
    note('migrate.status.afterDown', runCli(['migrate', 'status'], env).trim());
    runCli(['migrate', 'up'], env);
    srv = await startServer(env);
  });

  after(async () => {
    const run = process.env.BACKOFFICE_E2E_RUN_DIR ?? join(ROOT, '.runs', new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, 'asserted.json'), JSON.stringify(asserted, null, 2));
    writeFileSync(join(run, 'server.log'), srv?.log.join('') ?? '');
    writeFileSync(join(run, 'reproduce.txt'), `cd backoffice && BACKOFFICE_E2E_RUN_DIR=${run} npm run test:e2e\n`);
    await srv?.stop();
    db?.stop();
    // The blob store goes with the run, as the Postgres folder does: it held a folder per run in the temporary
    // directory until 01/12 (15 of them that day), each with the hostile strings the steps send.
    if (blobDir) rmSync(blobDir, { recursive: true, force: true });
  });

  it('answers health once its schema is current, on its one route', async () => {
    const r = await call('GET', '/v1/health');
    assert.deepEqual(note('health.status', [r.status, r.json]), [200, { ok: true }]);
    // H5. No second way in: the old /healthz answers nothing.
    assert.equal(note('health.oldRoute', (await call('GET', '/healthz')).status), 404);
  });

  it('keeps registration closed until the owner, signed in, opens it', async () => {
    // A fresh deploy takes no anonymous install (the Audit's M1 on #597).
    const closed = await call('POST', '/v1/installs', { body: { client: { name: 'tars' } } });
    assert.deepEqual(note('register.byDefault', [closed.status, closed.json.error]), [403, 'registration_closed']);
    const outside = await page('/admin');
    assert.equal(note('admin.withoutLogin', outside.status), 303);
    const login = await page('/admin/login');
    const bad = await form('/admin/login', { password: 'wrong', csrf: csrfOf(login.html) });
    assert.equal(note('admin.badPassword', bad.status), 401);
    const ok = await form('/admin/login', { password: OWNER_PASSWORD, csrf: csrfOf(login.html) });
    assert.equal(ok.status, 303);
    const s = await page('/admin/settings');
    assert.equal(s.status, 200);
    assert.match(s.html, /<option value="closed" selected>/);
    const noCsrf = await form('/admin/settings', { registration: 'open' });
    assert.equal(note('admin.postWithoutCsrf', noCsrf.status), 403);
    // The suite's own pace: dozens of calls from one install, more than the default burst; the rate step sets its own.
    const open = await form('/admin/settings', { csrf: csrfOf(s.html), registration: 'open', ratePerMinute: '600', burst: '600' });
    assert.equal(open.status, 303);
  });

  it('registers two installs, each with a token shown once and kept only as a hash', async () => {
    const a = await call('POST', '/v1/installs', { body: { client: { name: 'tars', version: '2.0.7', platform: 'darwin' } } });
    assert.equal(a.status, 201);
    assert.match(a.json.token, /^tbi_[A-Za-z0-9_-]{43}$/);
    installA = { id: a.json.installId, token: a.json.token };
    const b = await call('POST', '/v1/installs', { body: { client: { name: 'tars', version: '2.0.7', platform: 'linux' } } });
    installB = { id: b.json.installId, token: b.json.token };
    const client = new pg.Client({ host: db.env.PGHOST, port: Number(db.env.PGPORT), user: db.env.PGUSER, database: db.env.PGDATABASE });
    await client.connect();
    const dump = JSON.stringify((await client.query('SELECT * FROM installs')).rows);
    await client.end();
    assert.ok(!dump.includes(installA.token.slice(4)) && !dump.includes(installB.token.slice(4)), 'a plain token is stored');
    note('register.tokenPlainInDb', false);
  });

  it('refuses every write without the right token', async () => {
    assert.equal((await call('PUT', '/v1/batches/b1', { body: { schema: 1 } })).status, 401);
    assert.equal((await call('PUT', '/v1/batches/b1', { token: 'tbi_' + 'x'.repeat(43), body: { schema: 1 } })).status, 401);
    assert.equal((await call('PUT', `/v1/blobs/${h.user}`, { raw: msgs.user })).status, 401);
    assert.equal((await call('DELETE', '/v1/installs/me')).status, 401);
    note('auth.writesWithoutToken', 401);
  });

  it('stores blobs once, checks each against its hash, and answers per install', async () => {
    const all = [...Object.values(h), toolsHash];
    const miss = await call('POST', '/v1/blobs/missing', { token: installA.token, body: { hashes: all } });
    assert.deepEqual(new Set(miss.json.missing), new Set(all));
    // zstd, gzip and plain bodies are all accepted
    for (const [k, v] of Object.entries(msgs)) {
      const enc = k === 'user' ? 'gzip' : k === 'call' ? undefined : 'zstd';
      const raw = enc === 'gzip' ? gzipSync(v) : enc === 'zstd' ? zstdCompressSync(v) : v;
      const r = await call('PUT', `/v1/blobs/${sha(v)}`, { token: installA.token, raw, encoding: enc });
      assert.equal(r.status, 201, `${k}: ${r.buf}`);
    }
    // The answer blob is held back: the batch will report it.
    const wrong = await call('PUT', `/v1/blobs/${toolsHash}`, { token: installA.token, raw: msgs.user });
    assert.equal(note('blob.hashMismatch', wrong.status), 422);
    assert.equal(wrong.json.error, 'hash_mismatch');
    const again = await call('PUT', `/v1/blobs/${h.user}`, { token: installA.token, raw: msgs.user });
    assert.deepEqual([again.status, again.json.stored], [200, false]);
    // B asks about content A sent: the answer says nothing about A.
    const missB = await call('POST', '/v1/blobs/missing', { token: installB.token, body: { hashes: [h.user] } });
    assert.deepEqual(note('blob.otherInstallSeesMissing', missB.json.missing), [h.user]);
  });

  it('applies a batch once, replays it, refuses a different body under the same id, and reports missing blobs', async () => {
    const body = { schema: 1, sessions: [session()], turns: [turn], requests, messages };
    const r = await call('PUT', '/v1/batches/batch-1', { token: installA.token, body, encoding: 'gzip' });
    assert.equal(r.status, 200, String(r.buf));
    assert.deepEqual(r.json.applied, { sessions: 1, turns: 1, requests: 2, messages: 5 });
    assert.deepEqual(note('batch.missingBlobs', r.json.missingBlobs), [toolsHash]);
    const replay = await call('PUT', '/v1/batches/batch-1', { token: installA.token, body, encoding: 'zstd' });
    assert.deepEqual([replay.status, replay.json.replayed], [200, true]);
    const conflict = await call('PUT', '/v1/batches/batch-1', { token: installA.token, body: { ...body, turns: [] } });
    assert.equal(note('batch.conflict', conflict.status), 409);
    const orphan = await call('PUT', '/v1/batches/batch-x', { token: installA.token, body: { schema: 1, turns: [{ ...turn, sessionId: 'nope' }] } });
    assert.deepEqual([orphan.status, orphan.json.error], [422, 'unknown_session']);
    const unknownField = await call('PUT', '/v1/batches/batch-y', { token: installA.token, body: { schema: 1, sessions: [{ ...session(), projectPath: '/Users/someone/secret' }] } });
    assert.deepEqual(note('batch.unknownField', [unknownField.status, unknownField.json.error]), [422, 'invalid_batch']);
    // An agent's name is free text a person typed: not taken (the Audit's I1 on #597).
    const named = await call('PUT', '/v1/batches/batch-z', { token: installA.token, body: { schema: 1, sessions: [{ ...session(), agentName: 'Someone' }] } });
    assert.deepEqual(note('batch.agentNameRefused', [named.status, named.json.error]), [422, 'invalid_batch']);
    const t = await call('PUT', `/v1/blobs/${toolsHash}`, { token: installA.token, raw: zstdCompressSync(tools), encoding: 'zstd' });
    assert.equal(t.status, 201);
    const me = await call('GET', '/v1/installs/me', { token: installA.token });
    assert.deepEqual([me.json.usage.sessions, me.json.usage.requests, me.json.usage.blobs], [1, 2, 6]);
    note('install.me.usage', me.json.usage);
  });

  it('refuses a session without its attribution marks, naming the field, and stores nothing of the batch', async () => {
    // A1, A2, A3. Each mark absent, then null, on a session of its own with a turn: 422 invalid_batch, never a 500.
    const cases: Array<[string, Record<string, unknown>]> = [
      ['noMixed', { mixed: undefined }], ['noUnknownTurns', { unknownTurns: undefined }],
      ['nullMixed', { mixed: null }], ['nullUnknownTurns', { unknownTurns: null }],
    ];
    const answers: Array<[string, number, string, unknown]> = [];
    for (const [name, over] of cases) {
      const id = `sess-marks-${name}`;
      const put = await call('PUT', `/v1/batches/batch-marks-${name}`, { token: installA.token, body: {
        schema: 1, sessions: [session({ sessionId: id, ...over })], turns: [{ ...turn, turnId: `turn-marks-${name}`, sessionId: id }],
      } });
      answers.push([name, put.status, put.json?.error, put.json?.details]);
    }
    assert.deepEqual(note('marks.refused', answers), [
      ['noMixed', 422, 'invalid_batch', ['sessions[0].mixed: required']],
      ['noUnknownTurns', 422, 'invalid_batch', ['sessions[0].unknownTurns: required']],
      ['nullMixed', 422, 'invalid_batch', ['sessions[0].mixed: required']],
      ['nullUnknownTurns', 422, 'invalid_batch', ['sessions[0].unknownTurns: required']],
    ]);
    const me = await call('GET', '/v1/installs/me', { token: installA.token });
    assert.deepEqual(note('marks.usageAfter', [me.json.usage.sessions, me.json.usage.requests]), [1, 2]);
  });

  it('issues a reader token, shown once, to the signed-in owner', async () => {
    const readers = await page('/admin/readers');
    assert.equal(readers.status, 200);
    const noCsrf = await form('/admin/readers', { name: 'lab reader' });
    assert.equal(note('admin.readerPostWithoutCsrf', noCsrf.status), 403);
    const made = await form('/admin/readers', { name: 'lab reader', csrf: csrfOf(readers.html) });
    assert.equal(made.status, 200);
    const token = /<code id="new-token">(tbr_[A-Za-z0-9_-]{43})<\/code>/.exec(made.html)?.[1];
    assert.ok(token, 'the new token is shown');
    reader.token = token;
    reader.id = /data-reader="([0-9a-f-]{36})"/.exec(made.html)?.[1] ?? '';
    const list = await page('/admin/readers');
    assert.ok(list.html.includes('lab reader') && !list.html.includes(token), 'the token is shown once only');
  });

  it('serves readers by cursor, with filters, and keeps every token to its own prefix', async () => {
    assert.equal((await call('GET', '/v1/read/sessions', { token: installA.token })).status, 401);
    assert.equal((await call('PUT', '/v1/batches/z', { token: reader.token, body: { schema: 1 } })).status, 401);
    const first = await call('GET', '/v1/read/sessions', { token: reader.token });
    assert.equal(first.status, 200);
    assert.equal(first.json.sessions.length, 1);
    const s = first.json.sessions[0];
    assert.deepEqual([s.install, s.sessionId, s.agentId, s.harness, s.model, s.projectKey], [installA.id, 'sess-1', 'agent-1', 'codex', 'open-model-a', PROJECT]);
    cursor = first.json.nextCursor;
    const empty = await call('GET', `/v1/read/sessions?cursor=${cursor}`, { token: reader.token });
    assert.deepEqual(empty.json.sessions, []);
    assert.equal(empty.json.nextCursor, cursor);
    // The session grows: it comes back once.
    const grow = await call('PUT', '/v1/batches/batch-2', { token: installA.token, body: { schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000 })] } });
    assert.equal(grow.status, 200);
    const again = await call('GET', `/v1/read/sessions?cursor=${cursor}`, { token: reader.token });
    assert.deepEqual(again.json.sessions.map((x: any) => [x.sessionId, x.finalStatus]), [['sess-1', 'done']]);
    cursor = again.json.nextCursor;
    // Filters: each one that should miss, misses.
    for (const q of ['harness=pi', 'model=other', `install=${installB.id}`, `project=${'b'.repeat(64)}`, `from=${T0 + 1}`, `to=${T0}`, 'agent=agent-9']) {
      const r = await call('GET', `/v1/read/sessions?${q}`, { token: reader.token });
      assert.equal(r.json.sessions.length, 0, q);
    }
    for (const q of ['harness=codex', 'model=open-model-a', `install=${installA.id}`, `project=${PROJECT}`, `from=${T0}`, `to=${T0 + 1}`, 'agent=agent-1']) {
      const r = await call('GET', `/v1/read/sessions?${q}`, { token: reader.token });
      assert.equal(r.json.sessions.length, 1, q);
    }
    assert.equal((await call('GET', '/v1/read/sessions?cursor=%%%', { token: reader.token })).status, 400);
    note('read.filters', 'each filter misses and hits');
  });

  it('gives a reader the whole session and joins on an upstream request id', async () => {
    const d = await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token });
    assert.equal(d.status, 200);
    assert.deepEqual(d.json.requests.map((r: any) => [r.requestId, r.seq, r.upstreamRequestId, r.messages.length]), [['req-1', 0, 'up-111', 3], ['req-2', 1, 'up-222', 5]]);
    assert.equal(d.json.turns[0].author, 'orchestrator');
    assert.equal(d.json.messages.length, 5);
    const j = await call('GET', '/v1/read/requests?upstreamRequestId=up-222', { token: reader.token });
    assert.deepEqual(note('read.join', j.json.requests.map((r: any) => [r.install, r.sessionId, r.turnId, r.requestId])), [[installA.id, 'sess-1', 'turn-1', 'req-2']]);
    // S2, S3, S4: req-1 was sent with side: false, req-2 without it.
    assert.deepEqual(note('side.asSent', d.json.requests.map((r: any) => [r.requestId, 'side' in r, r.side])), [['req-1', true, false], ['req-2', true, null]]);
    assert.deepEqual(j.json.requests.map((r: any) => ['side' in r, r.side]), [[true, null]]);
    // S1, S2: a side request (a title request with no tools) is taken and read back as one.
    const title = { requestId: 'req-t', sessionId: 'sess-1', turnId: 'turn-1', seq: 2, upstreamRequestId: 'up-333', surface: 'openai_chat', startedAt: T0 + 4100,
      side: true, messages: [{ position: 0, hash: h.user, direction: 'input' }] };
    const marked = await call('PUT', '/v1/batches/batch-side', { token: installA.token, body: { schema: 1, requests: [title, { ...requests[1], side: true }] } });
    assert.equal(marked.status, 200, String(marked.buf));
    // S5: req-2 sent again without the mark keeps it.
    const resent = await call('PUT', '/v1/batches/batch-side-2', { token: installA.token, body: { schema: 1, requests: [requests[1]] } });
    assert.equal(resent.status, 200, String(resent.buf));
    const d2 = await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token });
    assert.deepEqual(note('side.afterMarks', d2.json.requests.map((r: any) => [r.requestId, r.side])), [['req-1', false], ['req-2', true], ['req-t', true]]);
    const jt = await call('GET', '/v1/read/requests?upstreamRequestId=up-333', { token: reader.token });
    assert.deepEqual(jt.json.requests.map((r: any) => [r.requestId, r.side]), [['req-t', true]]);
    const blob = await call('GET', `/v1/read/blobs/${h.answer}`, { token: reader.token });
    assert.equal(blob.status, 200);
    assert.ok(blob.buf.equals(msgs.answer), 'the blob comes back byte for byte');
    const res = await fetch(`${srv.base}/v1/read/blobs/${h.result}`, { headers: { authorization: `Bearer ${reader.token}`, 'accept-encoding': 'zstd' } });
    assert.equal(note('read.blob.zstd', res.headers.get('content-encoding')), 'zstd');
  });

  it('feeds a reader every request across sessions by cursor, without content, and filters it', async () => {
    const feed = (q = '') => call('GET', `/v1/read/requests${q}`, { token: reader.token });
    // R5. Only a reader's token.
    assert.deepEqual(note('requestFeed.wrongTokens', [(await call('GET', '/v1/read/requests', { token: installA.token })).status,
      (await call('GET', '/v1/read/requests')).status]), [401, 401]);
    // R1. Every request once, in the order of its last change: req-1 (batch-1), then req-t and req-2 (batch-side), then req-2 (batch-side-2).
    const all = await feed();
    assert.equal(all.status, 200, String(all.buf));
    assert.deepEqual(note('requestFeed.all', all.json.requests.map((r: any) => [r.install === installA.id, r.sessionId, r.turnId, r.requestId])),
      [[true, 'sess-1', 'turn-1', 'req-1'], [true, 'sess-1', 'turn-1', 'req-t'], [true, 'sess-1', 'turn-1', 'req-2']]);
    const first = all.json.requests[0];
    assert.deepEqual([first.seq, first.upstreamRequestId, first.modelServed, first.side, first.startedAt, first.tokensIn], [0, 'up-111', 'open-model-a', false, T0, 120]);
    // R2. No content: no messages, and no message hash anywhere in the answer.
    assert.ok(all.json.requests.every((r: any) => !('messages' in r)), 'no messages');
    assert.deepEqual(note('requestFeed.hashesInAnswer', Object.values(h).filter((x) => all.buf.toString().includes(x))), []);
    // R1. Nothing new: an empty page, the same cursor. req-1 sent again: it comes back once.
    const cursor = all.json.nextCursor;
    const none = await feed(`?cursor=${cursor}`);
    assert.deepEqual([none.json.requests, none.json.nextCursor, none.json.more], [[], cursor, false]);
    assert.equal((await call('PUT', '/v1/batches/batch-feed-1', { token: installA.token, body: { schema: 1, requests: [requests[0]] } })).status, 200);
    const again = await feed(`?cursor=${cursor}`);
    assert.deepEqual(note('requestFeed.afterResend', again.json.requests.map((r: any) => r.requestId)), ['req-1']);
    assert.deepEqual((await feed(`?cursor=${again.json.nextCursor}`)).json.requests, []);
    // R3. The filters, each one that should hold back holding back, each one that should let through letting through.
    const ids = async (q: string) => (await feed(q)).json.requests.map((r: any) => r.requestId).sort();
    assert.deepEqual(note('requestFeed.filters', {
      model: await ids('?model=open-model-a'), otherModel: await ids('?model=other'),
      harness: await ids('?harness=codex'), otherHarness: await ids('?harness=pi'),
      install: await ids(`?install=${installA.id}`), otherInstall: await ids(`?install=${installB.id}`),
      from: await ids(`?from=${T0 + 1}`), to: await ids(`?to=${T0 + 1}`),
      fromAtItsStart: await ids(`?from=${T0}`), toAtItsStart: await ids(`?to=${T0}`),
    }), {
      model: ['req-1'], otherModel: [], harness: ['req-1', 'req-2', 'req-t'], otherHarness: [],
      install: ['req-1', 'req-2', 'req-t'], otherInstall: [], from: ['req-2', 'req-t'], to: ['req-1'],
      fromAtItsStart: ['req-1', 'req-2', 'req-t'], toAtItsStart: [],
    });
    // R4. The page's bounds.
    const bad = [];
    for (const q of ['?limit=0', '?limit=1001', '?limit=x', '?cursor=***', `?install=not-a-uuid`]) bad.push((await feed(q)).status);
    assert.deepEqual(note('requestFeed.badQueries', bad), [400, 400, 400, 400, 400]);
    assert.equal((await feed('?limit=1000')).status, 200);
    const one = await feed('?limit=1');
    assert.deepEqual([one.json.requests.length, one.json.more], [1, true]);
    const rest = await feed(`?limit=1000&cursor=${one.json.nextCursor}`);
    assert.deepEqual(rest.json.requests.map((r: any) => r.requestId), ['req-t', 'req-2', 'req-1'].filter((x) => x !== one.json.requests[0].requestId));
    // R6. With upstreamRequestId: still the join.
    const j = await feed('?upstreamRequestId=up-111');
    assert.deepEqual(j.json.requests.map((r: any) => r.requestId), ['req-1']);
    assert.ok(!('nextCursor' in j.json), 'the join has no cursor');
  });

  it('tells a reader its own record and limits, and anyone that the server is up, nothing more', async () => {
    // H1. No token, and only {ok: true}.
    const health = await call('GET', '/v1/health');
    assert.deepEqual(note('health.answer', [health.status, health.json]), [200, { ok: true }]);
    // H3. A reader's own record; nothing for an install's token or for none.
    assert.deepEqual(note('readMe.wrongTokens', [(await call('GET', '/v1/read/me', { token: installA.token })).status,
      (await call('GET', '/v1/read/me')).status]), [401, 401]);
    const me = await call('GET', '/v1/read/me', { token: reader.token });
    assert.equal(me.status, 200, String(me.buf));
    const { createdAt, lastUsedAt, version, ...rest } = me.json;
    assert.deepEqual(note('readMe.answer', rest), { name: 'lab reader', schema: 1,
      limits: { ratePerMinute: 600, burst: 200, maxPage: 500, maxRequestsPage: 1000 } });
    assert.ok(typeof createdAt === 'number' && typeof lastUsedAt === 'number', 'its dates, in ms');
    assert.match(version, /^\d+\.\d+\.\d+$/);
    // H3. Its own record, not another reader's: a second reader is told its own name; revoked, nothing.
    const second = await form('/admin/readers', { name: 'second reader', csrf: csrfOf((await page('/admin/readers')).html) });
    const secondToken = /<code id="new-token">(tbr_[A-Za-z0-9_-]{43})<\/code>/.exec(second.html)?.[1] ?? '';
    const secondId = /data-reader="([0-9a-f-]{36})"/.exec(second.html)?.[1] ?? '';
    assert.equal(note('readMe.secondReader', (await call('GET', '/v1/read/me', { token: secondToken })).json.name), 'second reader');
    assert.equal((await form(`/admin/readers/${secondId}/revoke`, { csrf: csrfOf((await page('/admin/readers')).html) })).status, 303);
    assert.equal(note('readMe.revoked', (await call('GET', '/v1/read/me', { token: secondToken })).status), 401);
    // H4. The page bounds it states are the ones the routes hold.
    const at = async (path: string) => (await call('GET', path, { token: reader.token })).status;
    assert.deepEqual(note('readMe.boundsHeld', [
      await at(`/v1/read/sessions?limit=${me.json.limits.maxPage}`), await at(`/v1/read/sessions?limit=${me.json.limits.maxPage + 1}`),
      await at(`/v1/read/requests?limit=${me.json.limits.maxRequestsPage}`), await at(`/v1/read/requests?limit=${me.json.limits.maxRequestsPage + 1}`),
    ]), [200, 400, 200, 400]);
    // H2. Per address: a burst of 20, then 429 with Retry-After.
    const codes: number[] = [];
    let retryAfter: string | null = null;
    for (let i = 0; i < 25; i++) {
      const r = await call('GET', '/v1/health');
      codes.push(r.status);
      if (r.status === 429) retryAfter ??= r.headers.get('retry-after');
    }
    note('health.burst', codes);
    assert.ok(codes.slice(0, 19).every((c) => c === 200), 'the burst, the first call above included');
    assert.ok(codes.includes(429) && Number(retryAfter) > 0, 'then refused, with when to come back');
  });

  it('takes a session\'s environment and power events and a request\'s live count, reads them back, and refuses them malformed', async () => {
    const detail = async () => (await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token })).json;
    // E3. Sent without them: null, never absent.
    const before = await detail();
    assert.deepEqual(note('env.before', [before.session.environment, before.session.events, before.requests.map((r: any) => ['liveSessions' in r, r.liveSessions])]),
      [null, null, [[true, null], [true, null], [true, null]]]);
    assert.ok('environment' in before.session && 'events' in before.session);
    // E1, E2. Sent with them.
    const sent = await call('PUT', '/v1/batches/batch-env', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, environment: ENV, events: EVENTS, nativeSessionId: 'native-1' })],
      requests: [{ ...requests[0], liveSessions: 3 }],
    } });
    assert.equal(sent.status, 200, String(sent.buf));
    const after = await detail();
    assert.deepEqual(after.session.environment, ENV);
    assert.deepEqual(after.session.events, EVENTS);
    assert.equal(after.session.nativeSessionId, 'native-1');
    assert.deepEqual(note('env.liveSessions', after.requests.map((r: any) => [r.requestId, r.liveSessions])), [['req-1', 3], ['req-2', null], ['req-t', null]]);
    const listed = (await call('GET', '/v1/read/sessions?agent=agent-1', { token: reader.token })).json.sessions;
    assert.deepEqual(note('env.list', listed.map((s: any) => [s.sessionId, s.environment?.chip, s.events?.length])), [['sess-1', ENV.chip, EVENTS.length]]);
    assert.deepEqual(listed[0].environment, ENV);
    const joined = (await call('GET', '/v1/read/requests?upstreamRequestId=up-111', { token: reader.token })).json.requests;
    assert.deepEqual(joined.map((r: any) => r.liveSessions), [3]);
    // E4. Sent again without them: kept.
    const older = await call('PUT', '/v1/batches/batch-env-older', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000 })], requests: [requests[0]],
    } });
    assert.equal(older.status, 200, String(older.buf));
    const kept = await detail();
    assert.deepEqual(note('env.keptAfterOlder', [kept.session.environment?.chip, kept.session.events?.length, kept.requests[0].liveSessions]), [ENV.chip, EVENTS.length, 3]);
    // E5. Malformed: refused whole, nothing of it stored.
    const bad: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['serial', { environment: { ...ENV, serialNumber: 'C02-NOT-SENT' } }, {}],
      ['coresAsText', { environment: { ...ENV, cpuCores: '8' } }, {}],
      ['eventKind', { events: [{ at: T0, kind: 'reboot' }] }, {}],
      ['negativeLive', {}, { liveSessions: -1 }],
    ];
    const codes: Array<[string, number, string]> = [];
    for (const [name, s, r] of bad) {
      const put = await call('PUT', `/v1/batches/batch-bad-${name}`, { token: installA.token, body: {
        schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, environment: { ...ENV, chip: 'Never stored' }, ...s })],
        requests: [{ ...requests[0], liveSessions: 99, ...r }],
      } });
      codes.push([name, put.status, put.json.error]);
    }
    assert.deepEqual(note('env.malformed', codes), bad.map(([n]) => [n, 422, 'invalid_batch']));
    const still = await detail();
    assert.deepEqual([still.session.environment?.chip, still.requests[0].liveSessions], [ENV.chip, 3]);
  });

  it('takes what started a session, the demand it lost and a request\'s cancel, reads them back, and refuses them malformed', async () => {
    const detail = async () => (await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token })).json;
    // L3. Sent without them: null, never absent.
    const before = await detail();
    assert.deepEqual(note('start.before', [('start' in before.session), before.session.start, ('lostDemand' in before.session), before.session.lostDemand,
      before.requests.map((r: any) => ['cancel' in r, r.cancel]), before.turns.map((t: any) => ['taskRef' in t, t.taskRef])]),
      [true, null, true, null, [[true, null], [true, null], [true, null]], [[true, null]]]);
    // L1, L2. Sent with them, and the turn's task.
    const sent = await call('PUT', '/v1/batches/batch-start', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, start: START, lostDemand: LOST, lostDemandOmitted: 4 })],
      turns: [{ ...turn, taskRef: START.taskRef }], requests: [{ ...requests[1], cancel: CANCEL }],
    } });
    assert.equal(sent.status, 200, String(sent.buf));
    const after = await detail();
    assert.deepEqual(after.session.start, START);
    assert.deepEqual(after.session.lostDemand, LOST);
    assert.deepEqual(note('start.turnTaskRef', after.turns.map((t: any) => t.taskRef)), [START.taskRef]);
    assert.equal(note('start.lostDemandOmitted', after.session.lostDemandOmitted), 4);
    // L8. A branch over 255 bytes, which Tars does not bound, is cut, not refused with the whole batch.
    const longBranch = await call('PUT', '/v1/batches/batch-start-long-branch', { token: installA.token, body: {
      schema: 1, sessions: [session({ sessionId: 'sess-branch', agentId: 'agent-branch', finalStatus: 'done', endedAt: T0 + 6000, start: { trigger: 'owner', branch: 'x'.repeat(300) } })],
    } });
    assert.equal(longBranch.status, 200, String(longBranch.buf));
    const branch = (await call('GET', `/v1/read/sessions/${installA.id}/sess-branch`, { token: reader.token })).json.session.start.branch;
    assert.equal(note('start.longBranchLength', branch.length), 255);
    assert.equal((await call('DELETE', '/v1/sessions/sess-branch', { token: installA.token })).status, 200, 'gone again, so the steps after count as before');
    // L7. The session's pull request is merged after it ended: the client uploads it again, and a reader that kept its
    // cursor gets the session once more, with the outcome as it is now.
    const cursorNow = (await call('GET', '/v1/read/sessions?limit=500', { token: reader.token })).json.nextCursor;
    const prMerged = { pr: { number: 12, state: 'merged', at: T0 + 20_000 }, tasks: [{ id: 'task-e2e-1', status: 'done', alsoIn: ['tr_before'] }] };
    const late = await call('PUT', '/v1/batches/batch-start-merged', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, outcome: prMerged })],
    } });
    assert.equal(late.status, 200, String(late.buf));
    const since = (await call('GET', `/v1/read/sessions?cursor=${cursorNow}`, { token: reader.token })).json.sessions;
    assert.deepEqual(note('start.outcomeAfterMerge', since.map((s: any) => [s.sessionId, s.outcome?.pr?.state, s.outcome?.tasks?.[0]?.alsoIn])), [['sess-1', 'merged', ['tr_before']]]);
    assert.deepEqual(note('start.cancels', after.requests.map((r: any) => [r.requestId, r.cancel])), [['req-1', null], ['req-2', CANCEL], ['req-t', null]]);
    const listed = (await call('GET', '/v1/read/sessions?agent=agent-1', { token: reader.token })).json.sessions;
    assert.deepEqual(note('start.list', listed.map((s: any) => [s.sessionId, s.start?.trigger, s.lostDemand?.length])), [['sess-1', 'task', 1]]);
    const joined = (await call('GET', '/v1/read/requests?upstreamRequestId=up-222', { token: reader.token })).json.requests;
    assert.deepEqual(joined.map((r: any) => r.cancel), [CANCEL]);
    // L4. Sent again without them: kept.
    const older = await call('PUT', '/v1/batches/batch-start-older', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000 })], turns: [turn], requests: [requests[1]],
    } });
    assert.equal(older.status, 200, String(older.buf));
    const kept = await detail();
    assert.deepEqual(note('start.keptAfterOlder', [kept.session.start?.taskRef, kept.session.lostDemand?.length, kept.requests[1].cancel?.cause, kept.turns[0].taskRef]),
      [START.taskRef, 1, CANCEL.cause, START.taskRef]);
    // L5. Malformed: refused whole.
    const bad: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['startKey', { start: { ...START, requester: 'Someone' } }, {}],
      ['triggerName', { start: { ...START, trigger: 'Some Person' } }, {}],
      ['triggerOutsideList', { start: { ...START, trigger: 'reboot' } }, {}],
      ['causeOfAnother', {}, { cancel: { ...CANCEL, by: 'tars', cause: 'esc' } }],
      ['lostKind', { lostDemand: [{ ...LOST[0], kind: 'crash' }] }, {}],
      ['cancelTime', {}, { cancel: { ...CANCEL, at: -1 } }],
    ];
    const codes: Array<[string, number, string]> = [];
    for (const [name, s, r] of bad) {
      const put = await call('PUT', `/v1/batches/batch-bad-start-${name}`, { token: installA.token, body: {
        schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, start: { trigger: 'owner' }, ...s })], requests: [{ ...requests[1], ...r }],
      } });
      codes.push([name, put.status, put.json.error]);
    }
    assert.deepEqual(note('start.malformed', codes), bad.map(([n]) => [n, 422, 'invalid_batch']));
    const still = await detail();
    assert.deepEqual([still.session.start?.trigger, still.requests[1].cancel?.at], [START.trigger, CANCEL.at]);
  });

  it('takes how a session was masked and what was done to each turn, reads them back, and refuses them malformed', async () => {
    const detail = async () => (await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token })).json;
    // K3. Sent without them: null, never absent.
    const before = await detail();
    assert.deepEqual(note('mask.before', [('maskingVersion' in before.session), before.session.maskingVersion, ('maskCounts' in before.session),
      before.session.maskCounts, before.turns.map((t: any) => ['interventions' in t, t.interventions])]), [true, null, true, null, [[true, null]]]);
    // K1, K2. Sent with them.
    const sent = await call('PUT', '/v1/batches/batch-mask', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, ...MASK })], turns: [{ ...turn, interventions: INTERVENTIONS }],
    } });
    assert.equal(sent.status, 200, String(sent.buf));
    const after = await detail();
    assert.deepEqual([after.session.maskingVersion, after.session.maskCounts], [MASK.maskingVersion, MASK.maskCounts]);
    assert.deepEqual(note('mask.interventions', after.turns[0].interventions), INTERVENTIONS);
    const listed = (await call('GET', '/v1/read/sessions?agent=agent-1', { token: reader.token })).json.sessions;
    assert.deepEqual(note('mask.list', listed.map((s: any) => [s.sessionId, s.maskingVersion, s.maskCounts?.PERSON])), [['sess-1', MASK.maskingVersion, 3]]);
    // K4. Sent again without them: kept.
    const older = await call('PUT', '/v1/batches/batch-mask-older', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000 })], turns: [turn],
    } });
    assert.equal(older.status, 200, String(older.buf));
    const kept = await detail();
    assert.deepEqual(note('mask.keptAfterOlder', [kept.session.maskingVersion, kept.session.maskCounts?.HOME, kept.turns[0].interventions?.next?.delaySec]),
      [MASK.maskingVersion, 4, 12.5]);
    // K5. Malformed: refused whole.
    const five: Record<string, number> = { ...MASK.maskCounts };
    delete five.PHONE;
    const bad: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['seventhCount', { maskCounts: { ...MASK.maskCounts, NAME: 1 } }, {}],
      ['missingCount', { maskCounts: five }, {}],
      ['duringOutside', {}, { interventions: { interrupted: { ...INTERVENTIONS.interrupted, during: 'thinking' } } }],
      ['nameAsKind', {}, { interventions: { next: { by: 'Some Person', delaySec: 1 } } }],
    ];
    const codes: Array<[string, number, string]> = [];
    for (const [name, s, t] of bad) {
      const put = await call('PUT', `/v1/batches/batch-bad-mask-${name}`, { token: installA.token, body: {
        schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, maskingVersion: 'never-stored', ...s })], turns: [{ ...turn, ...t }],
      } });
      codes.push([name, put.status, put.json.error]);
    }
    assert.deepEqual(note('mask.malformed', codes), bad.map(([n]) => [n, 422, 'invalid_batch']));
    const still = await detail();
    assert.deepEqual([still.session.maskingVersion, still.turns[0].interventions?.interrupted?.by], [MASK.maskingVersion, 'esc']);
  });

  it('takes the timings and a turn\'s workspace, reads them back exactly, updates survival on a later upload, and refuses them malformed', async () => {
    const detail = async () => (await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token })).json;
    const wsOf = (t: any) => Object.fromEntries(Object.keys(WORKSPACE).map((k) => [k, t[k]]));
    // T3. Sent without them: null, never absent.
    const before = await detail();
    assert.deepEqual(note('timing.before', [before.session.rttMedianMs, before.session.clockOffsetMs, before.requests.map((r: any) => Object.keys(TIMING_REQUEST).map((k) => [k in r, r[k]])),
      Object.values(wsOf(before.turns[0]))]), [null, null, before.requests.map(() => Object.keys(TIMING_REQUEST).map(() => [true, null])), Object.keys(WORKSPACE).map(() => null)]);
    // T1, T2. Sent with them.
    const sent = await call('PUT', '/v1/batches/batch-timing', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, ...TIMING_SESSION })], turns: [{ ...turn, ...WORKSPACE }],
      requests: [{ ...requests[0], ...TIMING_REQUEST }],
    } });
    assert.equal(sent.status, 200, String(sent.buf));
    const after = await detail();
    assert.deepEqual(note('timing.session', [after.session.rttMedianMs, after.session.clockOffsetMs]), [41.5, -12.25]);
    assert.deepEqual(note('timing.request', Object.keys(TIMING_REQUEST).map((k) => after.requests[0][k])), Object.values(TIMING_REQUEST));
    assert.deepEqual(note('workspace.turn', wsOf(after.turns[0])), WORKSPACE);
    const listed = (await call('GET', '/v1/read/sessions?agent=agent-1', { token: reader.token })).json.sessions;
    assert.deepEqual(listed.map((s: any) => [s.rttMedianMs, s.clockOffsetMs]), [[41.5, -12.25]]);
    const joined = (await call('GET', '/v1/read/requests?upstreamRequestId=up-111', { token: reader.token })).json.requests;
    assert.deepEqual(joined.map((r: any) => [r.rttMs, r.upstreamMs]), [[40.75, 812.3]]);
    // A round trip measured negative (the endpoint's span read longer than ours) is kept as measured.
    const negative = await call('PUT', '/v1/batches/batch-timing-negative', { token: installA.token, body: { schema: 1, requests: [{ ...requests[1], rttMs: -2.5 }] } });
    assert.equal(negative.status, 200, String(negative.buf));
    assert.equal(note('timing.negativeRtt', (await detail()).requests[1].rttMs), -2.5);
    // T4. After the branch is merged, the session goes up again: survival updated. Then one without them keeps them.
    const merged = { survivedLines: 100, survivalBasis: 'merged' };
    const again = await call('PUT', '/v1/batches/batch-timing-merged', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, ...TIMING_SESSION })], turns: [{ ...turn, ...WORKSPACE, ...merged }],
    } });
    assert.equal(again.status, 200, String(again.buf));
    const older = await call('PUT', '/v1/batches/batch-timing-older', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000 })], turns: [turn], requests: [requests[0]],
    } });
    assert.equal(older.status, 200, String(older.buf));
    const kept = await detail();
    assert.deepEqual(note('workspace.afterMergeThenOlder', [wsOf(kept.turns[0]), kept.session.rttMedianMs, kept.requests[0].queueMs]),
      [{ ...WORKSPACE, ...merged }, 41.5, 0]);
    // T5. Malformed: refused whole.
    const bad: Array<[string, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>]> = [
      ['negativeQueue', {}, {}, { queueMs: -1 }],
      ['offsetAsText', { clockOffsetMs: '-12' }, {}, {}],
      ['shortHead', {}, { startHead: 'abc123' }, {}],
      ['basisOutside', {}, { survivalBasis: 'rebased' }, {}],
    ];
    const codes: Array<[string, number, string]> = [];
    for (const [name, s, t, q] of bad) {
      const put = await call('PUT', `/v1/batches/batch-bad-timing-${name}`, { token: installA.token, body: {
        schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, rttMedianMs: 999, ...s })], turns: [{ ...turn, filesChanged: 999, ...t }],
        requests: [{ ...requests[0], ...q }],
      } });
      codes.push([name, put.status, put.json.error]);
    }
    assert.deepEqual(note('timing.malformed', codes), bad.map(([n]) => [n, 422, 'invalid_batch']));
    const still = await detail();
    assert.deepEqual([still.session.rttMedianMs, still.turns[0].filesChanged], [41.5, 3]);
  });

  it('keeps each install\'s training consent, on its sessions and in a feed readers follow, and drops it with the install', async () => {
    const detail = async () => (await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token })).json;
    const feed = async (cursor = '') => (await call('GET', `/v1/read/install-consent${cursor ? `?cursor=${cursor}` : ''}`, { token: reader.token })).json;
    // C1, C3. Nothing sent yet: null, never absent.
    const before = await detail();
    assert.deepEqual(note('consent.before', [('consent' in before.session), before.session.consent, ('installConsent' in before.session), before.session.installConsent]),
      [true, null, true, null]);
    const start = await feed();
    assert.deepEqual(start.changes, []);
    // C2. Only the install's own token, only a boolean.
    const refused = [
      (await call('PUT', '/v1/installs/me/consent', { body: { training: true } })).status,
      (await call('PUT', '/v1/installs/me/consent', { token: reader.token, body: { training: true } })).status,
      (await call('PUT', '/v1/installs/me/consent', { token: installA.token, body: { training: 'yes' } })).status,
      (await call('PUT', '/v1/installs/me/consent', { token: installA.token, body: { training: true, resale: true } })).status,
    ];
    assert.deepEqual(note('consent.refused', refused), [401, 401, 400, 400]);
    const on = await call('PUT', '/v1/installs/me/consent', { token: installA.token, body: { training: true } });
    assert.equal(on.status, 200, String(on.buf));
    assert.equal(on.json.training, true);
    // C1. A session recorded under consent; C3: the install's current value on its reads.
    const sent = await call('PUT', '/v1/batches/batch-consent', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, consent: { training: true } })],
    } });
    assert.equal(sent.status, 200, String(sent.buf));
    const after = await detail();
    assert.deepEqual(note('consent.session', [after.session.consent, after.session.installConsent?.training]), [{ training: true }, true]);
    const listed = (await call('GET', '/v1/read/sessions?agent=agent-1', { token: reader.token })).json.sessions;
    assert.deepEqual(listed.map((s: any) => [s.consent?.training, s.installConsent?.training]), [[true, true]]);
    // C4. Turned off, then nothing uploaded: the feed shows it, both changes in order, and a cursor only what follows.
    const off = await call('PUT', '/v1/installs/me/consent', { token: installA.token, body: { training: false } });
    assert.equal(off.status, 200);
    const changes = await feed();
    assert.deepEqual(note('consent.feed', changes.changes.map((c: any) => [c.install, c.training, typeof c.at])),
      [[installA.id, true, 'number'], [installA.id, false, 'number']]);
    const firstOnly = await call('GET', '/v1/read/install-consent?limit=1', { token: reader.token });
    const rest = await feed(firstOnly.json.nextCursor);
    assert.deepEqual(rest.changes.map((c: any) => c.training), [false]);
    assert.deepEqual((await feed(changes.nextCursor)).changes, []);
    assert.equal((await detail()).session.installConsent.training, false, 'the session read shows the current value');
    // A re-send without consent keeps the session's own.
    await call('PUT', '/v1/batches/batch-consent-older', { token: installA.token, body: { schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000 })] } });
    assert.deepEqual((await detail()).session.consent, { training: true });
    // C5. An install's token does not read the feed.
    assert.equal(note('consent.feedWithInstallToken', (await call('GET', '/v1/read/install-consent', { token: installA.token })).status), 401);
    // C6, C7. Set at registration, then the install deleted: its changes leave the feed.
    const c = await call('POST', '/v1/installs', { body: { client: { name: 'tars', version: '2.0.7', platform: 'linux' }, consent: { training: false } } });
    assert.equal(c.status, 201, String(c.buf));
    const withC = await feed(changes.nextCursor);
    assert.deepEqual(note('consent.atRegistration', withC.changes.map((x: any) => [x.install === c.json.installId, x.training])), [[true, false]]);
    assert.equal((await call('DELETE', '/v1/installs/me', { token: c.json.token })).status, 200);
    const afterDelete = await feed();
    assert.ok(!afterDelete.changes.some((x: any) => x.install === c.json.installId), 'a deleted install\'s changes are gone');
    note('consent.afterDelete', afterDelete.changes.length);
  });

  it('takes what the harness was given, its compactions, and each request\'s reset, gap and tool calls, and refuses them malformed', async () => {
    const detail = async () => (await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token })).json;
    const sessionKeys = Object.keys(CONTEXT);
    const requestKeys = ['contextReset', 'gap', 'toolCalls', 'toolCallsOmitted'];
    // X3. Sent without them: null, never absent.
    const before = await detail();
    assert.deepEqual(note('context.before', [sessionKeys.map((k) => [k in before.session, before.session[k]]), before.requests.map((r: any) => requestKeys.map((k) => [k in r, r[k]]))]),
      [sessionKeys.map(() => [true, null]), before.requests.map(() => requestKeys.map(() => [true, null]))]);
    // X1, X2. Sent with them.
    const sent = await call('PUT', '/v1/batches/batch-context', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, ...CONTEXT })],
      requests: [{ ...requests[1], contextReset: CONTEXT_RESET, gap: GAP, toolCalls: TOOL_CALLS, toolCallsOmitted: 3 }],
    } });
    assert.equal(sent.status, 200, String(sent.buf));
    const after = await detail();
    assert.deepEqual(note('context.session', Object.fromEntries(sessionKeys.map((k) => [k, after.session[k]]))), CONTEXT);
    const req2 = after.requests[1];
    assert.deepEqual(note('context.request', [req2.contextReset, req2.gap, req2.toolCalls, req2.toolCallsOmitted]), [CONTEXT_RESET, GAP, TOOL_CALLS, 3]);
    assert.deepEqual(after.requests[0].gap, null);
    const listed = (await call('GET', '/v1/read/sessions?agent=agent-1', { token: reader.token })).json.sessions;
    assert.deepEqual(listed.map((s: any) => [s.contextWindowGiven, s.autoCompaction, s.compactions?.length]), [[200000, 'on', 2]]);
    const joined = (await call('GET', '/v1/read/requests?upstreamRequestId=up-222', { token: reader.token })).json.requests;
    assert.deepEqual(joined.map((r: any) => [r.gap?.ms, r.toolCalls?.length, r.contextReset?.kind]), [[5000, 2, 'compact']]);
    // X4. Sent again without them: kept.
    const older = await call('PUT', '/v1/batches/batch-context-older', { token: installA.token, body: {
      schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000 })], requests: [requests[1]],
    } });
    assert.equal(older.status, 200, String(older.buf));
    const kept = await detail();
    assert.deepEqual(note('context.keptAfterOlder', [kept.session.contextWindowGiven, kept.session.compactions?.length, kept.requests[1].gap?.ms, kept.requests[1].toolCallsOmitted]),
      [200000, 2, 5000, 3]);
    // X5. Malformed: refused whole.
    const bad: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['smallWindow', { contextWindowGiven: 512 }, {}],
      ['compactionKind', { compactions: [{ at: T0, kind: 'squash', source: 'wire' }] }, {}],
      ['gapAuthor', {}, { gap: { ...GAP, inputBy: 'Some Person' } }],
      ['sixtyFifthCall', {}, { toolCalls: Array.from({ length: 65 }, () => TOOL_CALLS[0]) }],
    ];
    const codes: Array<[string, number, string]> = [];
    for (const [name, s, q] of bad) {
      const put = await call('PUT', `/v1/batches/batch-bad-context-${name}`, { token: installA.token, body: {
        schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, outputCapGiven: 999, ...s })], requests: [{ ...requests[1], toolCallsOmitted: 99, ...q }],
      } });
      codes.push([name, put.status, put.json.error]);
    }
    assert.deepEqual(note('context.malformed', codes), bad.map(([n]) => [n, 422, 'invalid_batch']));
    const still = await detail();
    assert.deepEqual([still.session.outputCapGiven, still.requests[1].toolCallsOmitted], [32000, 3]);
  });

  it('classes a session\'s endpoint across installs, by a closed list, and never stores a private host', async () => {
    const detail = async () => (await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token })).json.session;
    // N1. Never sent: null, never absent.
    const before = await detail();
    assert.deepEqual(note('endpointClass.before', [['endpointProvider' in before, before.endpointProvider], ['endpointHost' in before, before.endpointHost]]),
      [[true, null], [true, null]]);
    const put = (id: string, s: Record<string, unknown>) => call('PUT', `/v1/batches/${id}`, { token: installA.token, body: { schema: 1, sessions: [session({ finalStatus: 'done', endedAt: T0 + 6000, ...s })] } });
    assert.equal((await put('batch-class-1', { endpointProvider: 'openai', endpointHost: 'API.OpenAI.com' })).status, 200);
    const a = await detail();
    assert.deepEqual(note('endpointClass.sent', [a.endpointProvider, a.endpointHost]), ['openai', 'api.openai.com']);
    const listed = (await call('GET', '/v1/read/sessions?agent=agent-1', { token: reader.token })).json.sessions;
    assert.deepEqual(listed.map((s: any) => [s.endpointProvider, s.endpointHost]), [['openai', 'api.openai.com']]);
    // N3. Sent again without them: kept.
    assert.equal((await put('batch-class-2', {})).status, 200);
    assert.deepEqual([(await detail()).endpointProvider, (await detail()).endpointHost], ['openai', 'api.openai.com']);
    // N2. Off the lists: taken, stored as other and as nothing; a wrong type refuses the batch.
    const off = await call('PUT', '/v1/batches/batch-class-3', { token: installB.token, body: { schema: 1,
      sessions: [session({ sessionId: 'b-class', endpointProvider: 'acme-cloud', endpointHost: 'gpu-box.lan' })] } });
    assert.equal(off.status, 200, String(off.buf));
    const b = (await call('GET', `/v1/read/sessions/${installB.id}/b-class`, { token: reader.token })).json.session;
    assert.deepEqual(note('endpointClass.offTheLists', [b.endpointProvider, b.endpointHost]), ['other', null]);
    const wrong = await call('PUT', '/v1/batches/batch-class-4', { token: installB.token, body: { schema: 1, sessions: [session({ sessionId: 'b-class', endpointHost: 443 })] } });
    assert.deepEqual(note('endpointClass.wrongType', [wrong.status, wrong.json?.error]), [422, 'invalid_batch']);
    // N4. A free label beside the class: refused like any unknown key, and named on neither read.
    const named = await call('PUT', '/v1/batches/batch-class-5', { token: installB.token, body: { schema: 1, sessions: [session({ sessionId: 'b-class', endpointName: 'Lab' })] } });
    const bRead = (await call('GET', `/v1/read/sessions/${installB.id}/b-class`, { token: reader.token })).json.session;
    const bListed = (await call('GET', `/v1/read/sessions?install=${installB.id}`, { token: reader.token })).json.sessions;
    assert.deepEqual(note('endpointClass.nameRefused', [named.status, named.json?.error, 'endpointName' in bRead, bListed.some((s: any) => 'endpointName' in s)]),
      [422, 'invalid_batch', false, false]);
    // B's session goes again, so the later steps count B's sessions as they did.
    assert.equal((await call('DELETE', '/v1/sessions/b-class', { token: installB.token })).status, 200);
  });

  it('takes a session\'s outcome as the stack writes it, keeps what it does not name, and holds what it names to its type', async () => {
    const H = 'd'.repeat(64);
    const outcome = {
      task: { id: 'task-9', status: 'done', ref: 't-0e2e0009' },
      tests: { status: 'failed', passed: 40, failed: 2, cmdHash: H, ms: 61000 },
      gates: [{ kind: 'audit', verdict: 'no_merge', pr: 715, head: '848509b29d', turns: [[0, 1]], by: 'agent-a', testCommand: 'npm test' }],
      load: { proposalId: 'w-9', taskId: 'task.e2e', n: 1, trainOk: false, startContext: { sha256: H, files: [{ path: '~/CLAUDE.md', sha256: null }] },
        test: { result: 'not_run', reason: 'heavy_slot', slotWaitMs: 1200 } },
      somethingNew: { at: [1, 2] },
    };
    // O1. Taken, and read back exactly.
    const put = await call('PUT', '/v1/batches/batch-outcome-1', { token: installB.token, body: { schema: 1, sessions: [session({ sessionId: 'b-outcome', outcome })] } });
    assert.equal(put.status, 200, String(put.buf));
    const back = (await call('GET', `/v1/read/sessions/${installB.id}/b-outcome`, { token: reader.token })).json.session.outcome;
    assert.deepEqual(note('outcome.readBack', back), outcome);
    // O3. An absolute path, an account's folders in it: taken, stored as <path>/<its file name>.
    const abs = { ...outcome, load: { ...outcome.load, startContext: { sha256: H, files: [{ path: '/Users/someone/.claude/CLAUDE.md', sha256: null }, { path: '~/CLAUDE.md', sha256: null }] } } };
    assert.equal((await call('PUT', '/v1/batches/batch-outcome-abs', { token: installB.token, body: { schema: 1, sessions: [session({ sessionId: 'b-outcome', outcome: abs })] } })).status, 200);
    const masked = (await call('GET', `/v1/read/sessions/${installB.id}/b-outcome`, { token: reader.token })).json.session.outcome.load.startContext.files;
    assert.deepEqual(note('outcome.pathsMasked', masked.map((f: any) => f.path)), ['<path>/CLAUDE.md', '~/CLAUDE.md']);
    // O4. A gate's report as an absolute path, and a startContext path climbing out of its home: both masked.
    const climb = { ...outcome, gates: [{ ...outcome.gates[0], report: '/Users/someone/Documents/reports/audit-723.md' }],
      load: { ...outcome.load, startContext: { sha256: H, files: [{ path: '~/../someone/CLAUDE.md', sha256: null }] } } };
    assert.equal((await call('PUT', '/v1/batches/batch-outcome-climb', { token: installB.token, body: { schema: 1, sessions: [session({ sessionId: 'b-outcome', outcome: climb })] } })).status, 200);
    const climbed = (await call('GET', `/v1/read/sessions/${installB.id}/b-outcome`, { token: reader.token })).json.session.outcome;
    assert.deepEqual(note('outcome.reportAndClimbMasked', [climbed.gates[0].report, climbed.load.startContext.files[0].path]), ['<path>/audit-723.md', '<path>/CLAUDE.md']);
    // O2. A named key of the wrong type refuses the batch.
    const wrong = [];
    for (const o of [{ tests: { passed: 1 } }, { gates: [{ turns: [[0, 'x']] }] }, { load: { n: 'one' } }]) {
      const r = await call('PUT', '/v1/batches/batch-outcome-2', { token: installB.token, body: { schema: 1, sessions: [session({ sessionId: 'b-outcome', outcome: o })] } });
      wrong.push([r.status, r.json?.error]);
    }
    assert.deepEqual(note('outcome.wrongTypes', wrong), Array(3).fill([422, 'invalid_batch']));
    assert.equal((await call('DELETE', '/v1/sessions/b-outcome', { token: installB.token })).status, 200);
  });

  it('aggregates for readers, groups of at least 5 installs, sharing installs only, and never by install', async () => {
    const MIN = 60_000;
    const TS = Math.floor((T0 - 20 * 86_400_000) / MIN) * MIN;
    // Room for seven more installs from this address.
    const s = await page('/admin/settings');
    assert.equal((await form('/admin/settings', { csrf: csrfOf(s.html), registrationsPerHourPerAddress: '100' })).status, 303);
    const reg = async (consent?: boolean) => (await call('POST', '/v1/installs', { body: { client: { name: 'tars', version: '2.0.7', platform: 'linux' },
      ...(consent === undefined ? {} : { consent: { training: consent } }) } })).json as { installId: string; token: string };
    // Five sharing installs on codex, each one session at TS + i minutes: a 2-minute request and a 5-second one.
    const shared = [];
    for (let i = 0; i < 5; i++) shared.push(await reg());
    for (const [i, inst] of shared.entries()) {
      const id = `st-${i}`;
      const start = TS + i * MIN;
      const body = { schema: 1,
        sessions: [session({ sessionId: id, harness: 'codex', model: 'm-stats', startedAt: start, finalStatus: 'done', endpointProvider: 'openai',
          start: { trigger: 'owner' }, outcome: { tests: { status: i < 3 ? 'passed' : 'failed' } } })],
        turns: [{ ...turn, turnId: `${id}-t`, sessionId: id, startedAt: start, endedAt: start + 2 * MIN, toolCallCount: 2, toolErrorCount: i === 0 ? 1 : 0,
          ...(i === 0 ? { interventions: { corrected: true } } : {}) }],
        requests: [
          { requestId: `${id}-r1`, sessionId: id, turnId: `${id}-t`, seq: 0, surface: 'openai_chat', modelServed: 'm-stats', startedAt: start,
            ttftMs: 500, totalMs: 2 * MIN, tokensIn: 1000 * (i + 1), tokensCached: 100, tokensOut: 50, status: 200, liveSessions: i + 1, messages: [] },
          { requestId: `${id}-r2`, sessionId: id, turnId: `${id}-t`, seq: 1, surface: 'openai_chat', modelServed: 'm-stats', startedAt: start + 10_000,
            ttftMs: 200, totalMs: 5_000, tokensIn: 100, tokensCached: 0, tokensOut: 20, status: i === 0 ? 500 : 200, messages: [],
            ...(i === 1 ? { cancel: { by: 'harness', cause: 'esc', at: start + 15_000, deliveredBytes: 0 } } : {}) },
        ] };
      const r = await call('PUT', `/v1/batches/stats-${i}`, { token: inst.token, body });
      assert.equal(r.status, 200, String(r.buf));
    }
    // One install alone on its harness (a group of one), and one whose share switch is off (counted nowhere).
    const lone = await reg();
    const off = await reg(false);
    for (const [inst, harness, tokensIn] of [[lone, 'pi', 7], [off, 'codex', 999_999]] as const) {
      const r = await call('PUT', '/v1/batches/stats-x', { token: inst.token, body: { schema: 1,
        sessions: [session({ sessionId: 'st-x', harness, model: 'm-stats', startedAt: TS, finalStatus: 'done' })],
        requests: [{ requestId: 'st-x-r', sessionId: 'st-x', turnId: 'st-x-t', seq: 0, surface: 'openai_chat', startedAt: TS, totalMs: 1000, tokensIn, status: 200, messages: [] }] } });
      assert.equal(r.status, 200, String(r.buf));
    }
    const stats = (qs: string, token = reader.token) => call('GET', `/v1/read/stats?from=${TS - 3_600_000}&to=${TS + 3_600_000}${qs}`, { token });
    // S6. A reader's token only.
    assert.equal((await stats('', installA.token)).status, 401);
    // S1, S2, S4. By harness: codex shown, exactly; pi suppressed; the install that stopped sharing nowhere.
    const by = await stats('&groupBy=harness');
    assert.equal(by.status, 200, String(by.buf));
    assert.deepEqual([by.json.suppressed, by.json.minInstalls, typeof by.json.generatedAt], [1, 5, 'number']);
    assert.equal(by.json.groups.length, 1, 'no total row, no small group');
    // S1, S5. Exactly 4: the first four sharing installs alone, the fifth starting at `to`, which is left out.
    const four = await call('GET', `/v1/read/stats?from=${TS}&to=${TS + 4 * MIN}&groupBy=harness`, { token: reader.token });
    assert.deepEqual(note('stats.fourInstalls', [four.status, four.json.groups, four.json.suppressed]), [200, [], 2]);
    const { decode, ...g } = by.json.groups[0];
    assert.deepEqual(note('stats.codex', g), {
      key: { harness: 'codex' }, installs: 5, sessions: 5, requests: 10,
      tokens: { in: 15500, cached: 500, out: 350 },
      context: { p50: 100, p90: 4000, p99: 5000 },
      ttft: { p50: 200, p95: 500 },
      errors: { 500: 1 },
      cancels: { harness: { esc: 1 } },
      toolCalls: { calls: 10, errors: 1 },
      outcomes: { finalStatus: { done: 5 }, tests: { passed: 3, failed: 2 } },
      interventions: { corrected: 1 },
      liveSessions: { p95: 5, max: 5 },
      concurrency: { p50: 2, p95: 2, max: 3 },
    });
    assert.ok(Math.abs(decode.p50 - 50 / 119.5) < 1e-9, `decode p50 ${decode.p50}`);
    // One group of all: six installs, the lone one included; still not the one that stopped sharing.
    const all = (await stats('&metrics=requests,tokens')).json;
    assert.deepEqual(note('stats.all', [all.groups.length, all.groups[0].key, all.groups[0].installs, all.groups[0].requests, all.groups[0].tokens.in]),
      [1, {}, 6, 11, 15507]);
    // S5. A range that holds none of them: nothing.
    assert.deepEqual((await call('GET', `/v1/read/stats?from=${TS + 3_600_000}&to=${TS + 7_200_000}`, { token: reader.token })).json.groups, []);
    // Two dimensions at once.
    const two = (await stats('&groupBy=day,model&metrics=requests')).json.groups;
    assert.deepEqual(two.map((x: any) => x.key), [{ day: new Date(TS).toISOString().slice(0, 10), model: 'm-stats' }]);
    // S3. Never by install, project or agent; nothing in an answer names one.
    const refused = [];
    for (const gb of ['install', 'project', 'agent']) refused.push((await stats(`&groupBy=${gb}`)).status);
    assert.deepEqual(note('stats.refusedGroups', refused), [400, 400, 400]);
    const ids = [...shared, lone, off].map((x) => x.installId);
    assert.deepEqual([by.buf.toString(), all && JSON.stringify(all)].flatMap((t) => [...ids, 'st-0', 'agent-1', PROJECT].filter((x) => t.includes(x))), []);
    // S7. Carried across an hour: each of the five opens a 2-minute request 30 s before the hour HB, and a 1 s one 10 s
    // after it. Hour HB holds 10 at once (the 5 carried and the 5 short), its samples 5 and 5; the hour before holds
    // the 5 carried, from their start to its end, and no minute sample. Away from the queries above (HB >= TS + 2 h).
    const HOUR = 3_600_000;
    const HB = Math.ceil((TS + 2 * HOUR) / HOUR) * HOUR;
    for (const [i, inst] of shared.entries()) {
      const r = await call('PUT', `/v1/batches/stats-carry-${i}`, { token: inst.token, body: { schema: 1,
        sessions: [session({ sessionId: `sc-${i}`, harness: 'codex', model: 'm-stats', startedAt: HB - 30_000, finalStatus: 'done' })],
        requests: [
          { requestId: `sc-${i}-r1`, sessionId: `sc-${i}`, turnId: `sc-${i}-t`, seq: 0, surface: 'openai_chat', startedAt: HB - 30_000, totalMs: 2 * MIN, status: 200, messages: [] },
          { requestId: `sc-${i}-r2`, sessionId: `sc-${i}`, turnId: `sc-${i}-t`, seq: 1, surface: 'openai_chat', startedAt: HB + 10_000, totalMs: 1_000, status: 200, messages: [] },
        ] } });
      assert.equal(r.status, 200, String(r.buf));
    }
    const hours = (await call('GET', `/v1/read/stats?from=${HB - HOUR}&to=${HB + HOUR}&groupBy=hour&metrics=concurrency`, { token: reader.token })).json.groups;
    const hourKey = (t: number) => new Date(t).toISOString().slice(0, 13);
    assert.deepEqual(note('stats.carriedIntoHour', hours.map((x: any) => [x.key.hour, x.installs, x.concurrency])), [
      [hourKey(HB - HOUR), 5, { p50: null, p95: null, max: 5 }],
      [hourKey(HB), 5, { p50: 5, p95: 5, max: 10 }],
    ]);
    // S8. The range starting at HB itself: the 5 requests started before it, open across it, still count from it.
    const fromHB = (await call('GET', `/v1/read/stats?from=${HB}&to=${HB + HOUR}&groupBy=hour&metrics=concurrency`, { token: reader.token })).json.groups;
    assert.deepEqual(note('stats.openAtRangeStart', fromHB.map((x: any) => [x.key.hour, x.installs, x.concurrency])), [[hourKey(HB), 5, { p50: 5, p95: 5, max: 10 }]]);
    // These installs go, so the later steps count as they did.
    for (const inst of [...shared, lone, off]) assert.equal((await call('DELETE', '/v1/installs/me', { token: inst.token })).status, 200);
  });

  it('migrates a database that holds requests: down keeps every row but the marks, up reads them back unknown', async () => {
    // M1, M2. The server stopped, as an operator migrates; what it logged so far is kept for the artefact.
    const earlier = srv.log.slice();
    await srv.stop();
    const client = new pg.Client({ host: db.env.PGHOST, port: Number(db.env.PGPORT), user: db.env.PGUSER, database: db.env.PGDATABASE });
    await client.connect();
    try {
      // M3. Every table's rows, a count and a digest per table, compared without only what the migrations
      // in `gone` added: their tables, and their columns on the table they were added to.
      type Adds = typeof MIGRATION_ADDS;
      const rows = async (gone: Adds) => {
        const skip = new Set(['schema_migrations', ...gone.flatMap((m) => m.tables)]);
        const tables = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.tablename as string).filter((t) => !skip.has(t));
        const out: Record<string, string> = {};
        for (const t of tables) {
          const left = gone.flatMap((m) => [...m.columns, ...m.drops]).filter((c) => c.startsWith(`${t}.`)).map((c) => ` - '${c.slice(t.length + 1)}'`).join('');
          const r = (await client.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x, '|' ORDER BY x), '')) AS d FROM (SELECT (to_jsonb(t)${left})::text AS x FROM "${t}" t) s`)).rows[0];
          out[t] = `${r.n}:${r.d}`;
        }
        return out;
      };
      // The schema, every public table.column, and what it must be once the migrations in `gone` are down.
      const schema = async () => (await client.query("SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1")).rows.map((r) => r.c as string);
      const fullSchema = await schema();
      const schemaWithout = (gone: Adds) => {
        const tables = gone.flatMap((m) => m.tables);
        const columns = new Set(gone.flatMap((m) => m.columns));
        return [...fullSchema.filter((c) => !columns.has(c) && !tables.includes(c.split('.')[0])), ...gone.flatMap((m) => m.drops)].sort();
      };
      // N4. No column is left for the free label a session no longer carries.
      assert.equal(note('migrate.withData.endpointNameColumn', fullSchema.includes('sessions.endpoint_name')), false);
      // Down from the newest migration to 002, one at a time; `steps[i]` is every migration gone down after the i-th.
      const downs = [...MIGRATION_ADDS].reverse();
      const steps = downs.map((_, i) => downs.slice(0, i + 1));
      assert.deepEqual(note('migrate.withData.downs', downs.map((m) => m.version)), ['014', '013', '012', '011', '010', '009', '008', '007', '006', '005', '004', '003', '002']);
      const marks = async () => (await client.query('SELECT request_id, side FROM requests ORDER BY request_id')).rows.map((r) => [r.request_id, r.side]);
      const waveOne = async () => [
        (await client.query("SELECT session_id, environment->>'chip' AS chip, jsonb_array_length(events) AS n FROM sessions WHERE environment IS NOT NULL OR events IS NOT NULL ORDER BY 1")).rows.map((r) => [r.session_id, r.chip, r.n]),
        (await client.query('SELECT request_id, live_sessions FROM requests WHERE live_sessions IS NOT NULL ORDER BY 1')).rows.map((r) => [r.request_id, r.live_sessions]),
      ];
      assert.ok(downs.every((m) => m.columns.length + m.tables.length + m.drops.length > 0), 'every up file read added or dropped a column, or added a table');
      // Before any down, the digests each step will be held to: the same rows, without what that step's downs dropped.
      note('migrate.withData.before', await rows([]));
      const expected: Record<string, string>[] = [];
      for (const gone of steps) expected.push(await rows(gone));
      assert.deepEqual(note('migrate.withData.marksBefore', await marks()), [['req-1', false], ['req-2', true], ['req-t', true]]);
      assert.deepEqual(note('migrate.withData.waveOneBefore', await waveOne()), [[['sess-1', ENV.chip, EVENTS.length]], [['req-1', 3]]]);
      const waveTwo = async () => [
        (await client.query("SELECT session_id, start->>'trigger' AS t, jsonb_array_length(lost_demand) AS n FROM sessions WHERE start IS NOT NULL OR lost_demand IS NOT NULL ORDER BY 1")).rows.map((r) => [r.session_id, r.t, r.n]),
        (await client.query("SELECT request_id, cancel->>'cause' AS c FROM requests WHERE cancel IS NOT NULL ORDER BY 1")).rows.map((r) => [r.request_id, r.c]),
      ];
      assert.deepEqual(note('migrate.withData.waveTwoBefore', await waveTwo()), [[['sess-1', 'task', 1]], [['req-2', CANCEL.cause]]]);
      const waveThree = async () => [
        (await client.query('SELECT session_id, masking_version, mask_counts->>\'PERSON\' AS p FROM sessions WHERE masking_version IS NOT NULL OR mask_counts IS NOT NULL ORDER BY 1')).rows.map((r) => [r.session_id, r.masking_version, r.p]),
        (await client.query("SELECT turn_id, interventions->'interrupted'->>'by' AS b FROM turns WHERE interventions IS NOT NULL ORDER BY 1")).rows.map((r) => [r.turn_id, r.b]),
      ];
      assert.deepEqual(note('migrate.withData.waveThreeBefore', await waveThree()), [[['sess-1', MASK.maskingVersion, '3']], [['turn-1', 'esc']]]);
      const waveFour = async () => [
        (await client.query('SELECT session_id, rtt_median_ms, clock_offset_ms FROM sessions WHERE rtt_median_ms IS NOT NULL OR clock_offset_ms IS NOT NULL ORDER BY 1')).rows.map((r) => [r.session_id, r.rtt_median_ms, r.clock_offset_ms]),
        (await client.query('SELECT request_id, rtt_ms, upstream_ms FROM requests WHERE rtt_ms IS NOT NULL OR upstream_ms IS NOT NULL ORDER BY 1')).rows.map((r) => [r.request_id, r.rtt_ms, r.upstream_ms]),
        (await client.query('SELECT turn_id, survival_basis, survived_lines FROM turns WHERE survival_basis IS NOT NULL ORDER BY 1')).rows.map((r) => [r.turn_id, r.survival_basis, r.survived_lines]),
      ];
      assert.deepEqual(note('migrate.withData.waveFourBefore', await waveFour()), [[['sess-1', 41.5, -12.25]], [['req-1', 40.75, 812.3], ['req-2', -2.5, null]], [['turn-1', 'merged', 100]]]);
      const waveFive = async () => [
        (await client.query("SELECT session_id, consent->>'training' AS t FROM sessions WHERE consent IS NOT NULL ORDER BY 1")).rows.map((r) => [r.session_id, r.t]),
        (await client.query('SELECT consent_training AS t FROM installs WHERE consent_training IS NOT NULL')).rows.map((r) => r.t),
      ];
      assert.deepEqual(note('migrate.withData.waveFiveBefore', await waveFive()), [[['sess-1', 'true']], [false]]);
      const waveEight = async () => [
        (await client.query('SELECT session_id, context_window_given, auto_compaction, jsonb_array_length(compactions) AS n FROM sessions WHERE context_window_given IS NOT NULL OR compactions IS NOT NULL ORDER BY 1')).rows.map((r) => [r.session_id, r.context_window_given, r.auto_compaction, r.n]),
        (await client.query("SELECT request_id, context_reset->>'kind' AS k, (gap->>'ms')::int AS g, jsonb_array_length(tool_calls) AS t, tool_calls_omitted AS o FROM requests WHERE context_reset IS NOT NULL OR gap IS NOT NULL OR tool_calls IS NOT NULL ORDER BY 1")).rows.map((r) => [r.request_id, r.k, r.g, r.t, r.o]),
      ];
      assert.deepEqual(note('migrate.withData.waveEightBefore', await waveEight()), [[['sess-1', CONTEXT.contextWindowGiven, 'on', 2]], [['req-2', 'compact', GAP.ms, 2, 3]]]);
      // N4, X6, C8, T6, K6, L6, E8, M2, M3. Down through 014, 013, 012, 011, 010, 009, 008, 007, 006, 005, 004, 003, then 002.
      for (const [i, gone] of steps.entries()) {
        const v = downs[i]!.version;
        note(`migrate.withData.down${v}`, runCli(['migrate', 'down'], env).trim());
        assert.deepEqual(note(`migrate.withData.schemaAfterDown${v}`, (await schema()).sort()), schemaWithout(gone), `the down of ${v} undid exactly what its up did`);
        assert.deepEqual(note(`migrate.withData.afterDown${v}`, await rows(gone)), expected[i], `the down of ${v} kept every row and value but its own`);
      }
      note('migrate.withData.up', runCli(['migrate', 'up'], env).trim());
      assert.deepEqual(await schema(), fullSchema, 'the up gave back every column');
      assert.deepEqual(await rows(downs), expected.at(-1), 'the up kept every request and value');
      assert.deepEqual(note('migrate.withData.marksAfterUp', await marks()), [['req-1', null], ['req-2', null], ['req-t', null]]);
      assert.deepEqual(note('migrate.withData.waveOneAfterUp', await waveOne()), [[], []]);
      assert.deepEqual(note('migrate.withData.waveTwoAfterUp', await waveTwo()), [[], []]);
      assert.deepEqual(note('migrate.withData.waveThreeAfterUp', await waveThree()), [[], []]);
      assert.deepEqual(note('migrate.withData.waveFourAfterUp', await waveFour()), [[], [], []]);
      assert.deepEqual(note('migrate.withData.waveFiveAfterUp', await waveFive()), [[], []]);
      assert.deepEqual(note('migrate.withData.waveEightAfterUp', await waveEight()), [[], []]);
    } finally {
      // Up again and serving whatever this step found, so a failure here is this step's alone.
      runCli(['migrate', 'up'], env);
      await client.end();
      srv = await startServer(env);
      srv.log.unshift(...earlier, '--- restarted after the migration step ---\n');
    }
    const d = await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token });
    assert.deepEqual(note('migrate.withData.read', d.json.requests.map((r: any) => [r.requestId, 'side' in r, r.side])), [['req-1', true, null], ['req-2', true, null], ['req-t', true, null]]);
    // An older Tars sends req-2 again, without the mark: still unknown.
    const older = await call('PUT', '/v1/batches/batch-older', { token: installA.token, body: { schema: 1, requests: [requests[1]] } });
    assert.equal(older.status, 200, String(older.buf));
    const d2 = await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token });
    assert.deepEqual(d2.json.requests.map((r: any) => [r.requestId, r.side]), [['req-1', null], ['req-2', null], ['req-t', null]]);
  });

  it('takes load window proposals from a proposer, hands each to its install alone, and keeps their states honest', async () => {
    // P2. The owner issues a proposer token on its own page: shown once, then never again.
    const pp = await page('/admin/proposers');
    assert.equal(pp.status, 200);
    const made = await form('/admin/proposers', { name: 'lab proposer', csrf: csrfOf(pp.html) });
    assert.equal(made.status, 200);
    proposer.token = /<code id="new-token">(tbp_[A-Za-z0-9_-]{43})<\/code>/.exec(made.html)?.[1] ?? '';
    proposer.id = /data-proposer="([0-9a-f-]{36})"/.exec(made.html)?.[1] ?? '';
    assert.ok(proposer.token && proposer.id, 'the new proposer token is shown');
    const listed = await page('/admin/proposers');
    assert.ok(listed.html.includes('lab proposer') && !listed.html.includes(proposer.token), 'shown once only');
    const W = {
      install: installA.id, model: 'open-model-a', endpointId: 'ep-0a1b2c', ratePerHour: 6, maxConcurrent: 3, lengthMinutes: 60,
      poolSha256: 'c'.repeat(64), notBefore: T0, notAfter: T0 + 3_600_000,
    };
    const propose = (id: string, body: unknown, token = proposer.token) => call('PUT', `/v1/propose/proposals/${id}`, { token, body });
    const answer = (inst: { token: string }, id: string, body: unknown) => call('PUT', `/v1/installs/me/proposals/${id}`, { token: inst.token, body });
    // P1. Each token opens its own prefix only.
    const wrong = [
      (await propose('w-1', W, reader.token)).status, (await propose('w-1', W, installA.token)).status,
      (await call('GET', '/v1/propose/proposals', { token: reader.token })).status, (await call('GET', '/v1/propose/proposals', { token: installA.token })).status,
      (await call('GET', '/v1/read/sessions', { token: proposer.token })).status, (await call('GET', '/v1/installs/me/proposals', { token: proposer.token })).status,
      (await call('PUT', '/v1/batches/p-1', { token: proposer.token, body: { schema: 1 } })).status, (await call('GET', '/v1/installs/me', { token: proposer.token })).status,
    ];
    assert.deepEqual(note('proposals.wrongTokens', wrong), [401, 401, 401, 401, 401, 401, 401, 401]);
    // P3. Malformed, or to nobody: refused, and nothing stored.
    const bad = [];
    for (const b of [{ ...W, ratePerHour: 1.5 }, { ...W, project: 'p' }, { ...W, notAfter: W.notBefore + 86_400_001 }, { ...W, notAfter: W.notBefore },
      { ...W, model: 'open-model-a\u{202E}\n' }]) {
      const r = await propose('w-bad', b);
      bad.push([r.status, r.json?.error]);
    }
    assert.deepEqual(note('proposals.malformed', bad), Array(5).fill([422, 'invalid_proposal']));
    assert.equal((await propose('w-bad', { ...W, install: '00000000-0000-4000-8000-000000000000' })).status, 404);
    assert.deepEqual((await call('GET', '/v1/propose/proposals', { token: proposer.token })).json.proposals, []);
    // P4. Stored once; the same body again is a repeat; another body under the id is a conflict.
    const p1 = await propose('w-1', W);
    assert.equal(p1.status, 201, String(p1.buf));
    const { proposedAt, ...shown } = p1.json;
    assert.deepEqual(note('proposals.created', shown), { proposalId: 'w-1', ...W, state: 'proposed', reason: null, decidedAt: null, startedAt: null, endedAt: null, report: null });
    assert.equal(typeof proposedAt, 'number');
    const again = await propose('w-1', W);
    assert.deepEqual([again.status, again.json.proposedAt], [200, proposedAt]);
    const other = await propose('w-1', { ...W, ratePerHour: 7 });
    assert.deepEqual(note('proposals.conflict', [other.status, other.json.error]), [409, 'proposal_conflict']);
    // P5. Each install sees its own, and answers its own only.
    assert.equal((await propose('w-2', { ...W, install: installB.id })).status, 201);
    const feedA = await call('GET', '/v1/installs/me/proposals', { token: installA.token });
    const feedB = await call('GET', '/v1/installs/me/proposals', { token: installB.token });
    assert.deepEqual(note('proposals.feeds', [feedA.json.proposals.map((p: any) => p.proposalId), feedB.json.proposals.map((p: any) => p.proposalId)]), [['w-1'], ['w-2']]);
    let cursorA = feedA.json.nextCursor;
    assert.deepEqual((await call('GET', `/v1/installs/me/proposals?cursor=${cursorA}`, { token: installA.token })).json.proposals, []);
    // P12. A taken answer says when the window started: within the window's range, five minutes either side.
    const TAKE = { state: 'taken', startedAt: W.notBefore + 30_000 };
    assert.equal((await answer(installA, 'w-2', TAKE)).status, 404);
    assert.equal((await answer(installA, 'w-none', TAKE)).status, 404);
    // P6. Only the allowed moves; a malformed answer is 422; a repeat is 200 and changes nothing.
    const early = await answer(installA, 'w-1', { state: 'stopped', reason: 'ended' });
    assert.deepEqual(note('proposals.stopFromProposed', [early.status, early.json.error, early.json.proposal?.state]), [409, 'proposal_state', 'proposed']);
    const malformed = [];
    for (const b of [{ ...TAKE, reason: 'ended' }, { state: 'refused' }, { state: 'refused', reason: 'ended' }, { state: 'withdrawn' },
      { state: 'taken' }, { ...TAKE, startedAt: W.notAfter + 300_001 }, { ...TAKE, startedAt: W.notBefore - 300_001 }, { state: 'stopped', reason: 'ended', startedAt: TAKE.startedAt }]) {
      const r = await answer(installA, 'w-1', b);
      malformed.push([r.status, r.json?.error]);
    }
    assert.deepEqual(note('proposals.malformedAnswers', malformed), Array(8).fill([422, 'invalid_answer']));
    assert.equal((await call('GET', '/v1/propose/proposals/w-1', { token: proposer.token })).json.state, 'proposed', 'none of them applied');
    const taken = await answer(installA, 'w-1', TAKE);
    assert.deepEqual([taken.status, taken.json.state, typeof taken.json.decidedAt, taken.json.startedAt, taken.json.endedAt], [200, 'taken', 'number', TAKE.startedAt, null]);
    const takenAgain = await answer(installA, 'w-1', TAKE);
    assert.deepEqual([takenAgain.status, takenAgain.json.decidedAt], [200, taken.json.decidedAt]);
    const otherStart = await answer(installA, 'w-1', { ...TAKE, startedAt: TAKE.startedAt + 1 });
    assert.deepEqual(note('proposals.takenAgainOtherStart', [otherStart.status, otherStart.json.error, otherStart.json.proposal?.startedAt]), [409, 'proposal_state', TAKE.startedAt]);
    assert.equal(note('proposals.proposerSeesStart', (await call('GET', '/v1/propose/proposals/w-1', { token: proposer.token })).json.startedAt), TAKE.startedAt);
    // P11. A session the window ran, from a third install: marked as load, with its proposal and its task, for the reader.
    const c = await call('POST', '/v1/installs', { body: { client: { name: 'tars', version: '2.0.7', platform: 'darwin' } } });
    assert.equal(c.status, 201);
    const LOAD = { trigger: 'load', via: 'tars', loadProposalId: 'w-1', loadTaskId: 'task.fix-parser' };
    const up = await call('PUT', '/v1/batches/load-1', { token: c.json.token, body: { schema: 1, sessions: [session({ sessionId: 'load-1', start: LOAD })] } });
    assert.equal(up.status, 200, String(up.buf));
    const loadRead = await call('GET', `/v1/read/sessions/${c.json.installId}/load-1`, { token: reader.token });
    assert.deepEqual(note('proposals.loadSessionStart', loadRead.json.session.start), LOAD);
    const loadListed = await call('GET', `/v1/read/sessions?install=${c.json.installId}`, { token: reader.token });
    assert.deepEqual(loadListed.json.sessions.map((s: any) => s.start?.trigger), ['load']);
    const loadBad = [];
    for (const start of [{ trigger: 'load' }, { ...LOAD, trigger: 'task' }, { ...LOAD, loadTaskId: 'fix the parser' }]) {
      const r = await call('PUT', '/v1/batches/load-bad', { token: c.json.token, body: { schema: 1, sessions: [session({ sessionId: 'load-2', start })] } });
      loadBad.push([r.status, r.json?.error]);
    }
    assert.deepEqual(note('proposals.loadSessionMalformed', loadBad), Array(3).fill([422, 'invalid_batch']));
    // P13. Its first instruction's hash reads back; with another trigger, 422.
    const H = 'e'.repeat(64);
    assert.equal((await call('PUT', '/v1/batches/load-first', { token: c.json.token, body: { schema: 1, sessions: [session({ sessionId: 'load-1', start: { ...LOAD, firstInstructionSha256: H } })] } })).status, 200);
    const firstRead = (await call('GET', `/v1/read/sessions/${c.json.installId}/load-1`, { token: reader.token })).json.session.start;
    assert.deepEqual(note('proposals.loadFirstInstruction', firstRead), { ...LOAD, firstInstructionSha256: H });
    const firstBad = await call('PUT', '/v1/batches/load-first-bad', { token: c.json.token, body: { schema: 1, sessions: [session({ sessionId: 'load-2', start: { trigger: 'task', firstInstructionSha256: H } })] } });
    assert.deepEqual(note('proposals.firstInstructionWrongTrigger', [firstBad.status, firstBad.json?.error]), [422, 'invalid_batch']);
    // C goes with its sessions, so the later steps count A's and B's alone.
    assert.equal((await call('DELETE', '/v1/installs/me', { token: c.json.token })).status, 200);
    const late = await answer(installA, 'w-1', { state: 'refused', reason: 'rate_over' });
    assert.deepEqual([late.status, late.json.error, late.json.proposal?.state], [409, 'proposal_state', 'taken']);
    const seenA = await call('GET', `/v1/installs/me/proposals?cursor=${cursorA}`, { token: installA.token });
    assert.deepEqual(seenA.json.proposals.map((p: any) => [p.proposalId, p.state]), [['w-1', 'taken']], 'the change once, the repeat not');
    cursorA = seenA.json.nextCursor;
    // P7. B refuses with its code; the proposer withdraws A's running window, and A's feed shows it.
    const refusedB = await answer(installB, 'w-2', { state: 'refused', reason: 'too_late' });
    assert.deepEqual([refusedB.status, refusedB.json.state, refusedB.json.reason], [200, 'refused', 'too_late']);
    const pulled = await call('DELETE', '/v1/propose/proposals/w-1', { token: proposer.token });
    assert.deepEqual([pulled.status, pulled.json.state, typeof pulled.json.endedAt, pulled.json.startedAt], [200, 'withdrawn', 'number', TAKE.startedAt]);
    assert.equal((await call('DELETE', '/v1/propose/proposals/w-1', { token: proposer.token })).status, 200, 'a repeat');
    const pulledB = await call('DELETE', '/v1/propose/proposals/w-2', { token: proposer.token });
    assert.deepEqual([pulledB.status, pulledB.json.proposal?.state], [409, 'refused']);
    const afterPull = await answer(installA, 'w-1', { state: 'stopped', reason: 'ended' });
    assert.deepEqual([afterPull.status, afterPull.json.proposal?.state], [409, 'withdrawn']);
    const seenPull = await call('GET', `/v1/installs/me/proposals?cursor=${cursorA}`, { token: installA.token });
    assert.deepEqual(note('proposals.installSeesWithdrawal', seenPull.json.proposals.map((p: any) => [p.proposalId, p.state])), [['w-1', 'withdrawn']]);
    const all = await call('GET', '/v1/propose/proposals', { token: proposer.token });
    assert.deepEqual(note('proposals.proposerFeed', all.json.proposals.map((p: any) => [p.proposalId, p.install === installA.id ? 'A' : 'B', p.state, p.reason])),
      [['w-2', 'B', 'refused', 'too_late'], ['w-1', 'A', 'withdrawn', null]]);
    assert.deepEqual((await call('GET', `/v1/propose/proposals?install=${installB.id}`, { token: proposer.token })).json.proposals.map((p: any) => p.proposalId), ['w-2']);
    const one = await call('GET', '/v1/propose/proposals/w-2', { token: proposer.token });
    assert.deepEqual([one.status, one.json.reason, typeof one.json.decidedAt], [200, 'too_late', 'number']);
    // P8. Twenty open on one install at most; a final one does not count.
    const opened = [];
    for (let i = 3; i <= 23; i++) opened.push((await propose(`w-${i}`, { ...W, install: installB.id })).status);
    assert.deepEqual(note('proposals.openCap', opened), [...Array(20).fill(201), 429]);
    assert.equal((await propose('w-23', { ...W, install: installB.id })).json.error, 'too_many_open');
    assert.equal((await answer(installB, 'w-3', { state: 'refused', reason: 'window_running' })).status, 200);
    assert.equal((await propose('w-23', { ...W, install: installB.id })).status, 201);
    // A taken window is still open: it keeps its place among the twenty.
    assert.equal((await answer(installB, 'w-4', TAKE)).status, 200);
    assert.equal((await propose('w-24', { ...W, install: installB.id })).status, 429, 'a taken window still counts');
    // P10. A second proposer, made from the shell, sees nothing of the first's and touches nothing of it.
    const second = /^token (tbp_[A-Za-z0-9_-]{43})$/m.exec(runCli(['proposer', 'create', 'second proposer'], env))?.[1] ?? '';
    assert.ok(second, 'the CLI shows the new token');
    const apart = [
      (await call('GET', '/v1/propose/proposals/w-23', { token: second })).status,
      (await call('DELETE', '/v1/propose/proposals/w-23', { token: second })).status,
      (await propose('w-23', { ...W, install: installB.id }, second)).status,
      (await propose('w-23', { ...W, install: installB.id, ratePerHour: 7 }, second)).status,
    ];
    assert.deepEqual(note('proposals.secondProposerOnFirsts', apart), [404, 404, 404, 404]);
    assert.deepEqual((await call('GET', '/v1/propose/proposals', { token: second })).json.proposals, [], 'its feed holds none of the first\'s');
    assert.equal((await call('GET', '/v1/propose/proposals/w-23', { token: proposer.token })).json.state, 'proposed', 'the first\'s is untouched');
    // Its own proposal, the other way round.
    assert.equal((await propose('s-1', { ...W, install: installA.id }, second)).status, 201);
    assert.deepEqual((await call('GET', '/v1/propose/proposals', { token: second })).json.proposals.map((p: any) => p.proposalId), ['s-1']);
    assert.equal((await call('GET', '/v1/propose/proposals/s-1', { token: proposer.token })).status, 404);
    assert.equal((await call('DELETE', '/v1/propose/proposals/s-1', { token: proposer.token })).status, 404);
    const firstFeed = (await call('GET', '/v1/propose/proposals', { token: proposer.token })).json.proposals.map((p: any) => p.proposalId);
    assert.ok(!firstFeed.includes('s-1'), 'the first\'s feed holds none of the second\'s');
    // The install sees and answers both proposers' alike.
    const mine = (await call('GET', '/v1/installs/me/proposals', { token: installA.token })).json.proposals.map((p: any) => p.proposalId);
    assert.ok(mine.includes('s-1'));
    assert.equal((await answer(installA, 's-1', { state: 'refused', reason: 'no_approval' })).status, 200);
  });

  it('takes a load window\'s report, counts only, once, with its stop or alone after a withdrawal', async () => {
    const REPORT = { offered: 12, started: 9, blocked: { max_concurrent: 2, busy_cap: 0, heavy_slot: 1, no_harness: 0 }, ended: 9, killedAtCap: 1 };
    const answer = (inst: { token: string }, id: string, body: unknown) => call('PUT', `/v1/installs/me/proposals/${id}`, { token: inst.token, body });
    const alone = (inst: { token: string }, id: string, body: unknown) => call('PUT', `/v1/installs/me/proposals/${id}/report`, { token: inst.token, body });
    const read = async (id: string) => (await call('GET', `/v1/propose/proposals/${id}`, { token: proposer.token })).json;
    // Q1. None yet: null. B stops its running w-4 with its report: stored, and the proposer reads it.
    assert.equal(note('report.before', (await read('w-4')).report), null);
    const stop = await answer(installB, 'w-4', { state: 'stopped', reason: 'ended', report: REPORT });
    assert.deepEqual([stop.status, stop.json.state, stop.json.report], [200, 'stopped', REPORT]);
    assert.deepEqual(note('report.read', (await read('w-4')).report), REPORT);
    // Q2. The same again: 200; another report: 409.
    assert.equal((await answer(installB, 'w-4', { state: 'stopped', reason: 'ended', report: REPORT })).status, 200);
    const other = await answer(installB, 'w-4', { state: 'stopped', reason: 'ended', report: { ...REPORT, ended: 8 } });
    assert.deepEqual(note('report.other', [other.status, other.json.error]), [409, 'report_exists']);
    assert.deepEqual((await read('w-4')).report, REPORT, 'the first stays');
    // Q3. A's w-1, taken then withdrawn by the proposer: its report alone, once. A never taken proposal: none.
    let cur = '';
    for (let more = true; more;) {
      const p = await call('GET', `/v1/propose/proposals?limit=500${cur ? `&cursor=${cur}` : ''}`, { token: proposer.token });
      [cur, more] = [p.json.nextCursor, p.json.more];
    }
    const late = await alone(installA, 'w-1', REPORT);
    assert.deepEqual([late.status, late.json.state, late.json.report], [200, 'withdrawn', REPORT]);
    const fed = await call('GET', `/v1/propose/proposals?cursor=${cur}`, { token: proposer.token });
    assert.deepEqual(note('report.inFeed', fed.json.proposals.map((p: any) => [p.proposalId, p.report?.offered ?? null])), [['w-1', REPORT.offered]]);
    assert.equal((await alone(installA, 'w-1', REPORT)).status, 200, 'the same again');
    assert.deepEqual((await alone(installA, 'w-1', { ...REPORT, started: 1 })).json.error, 'report_exists');
    const never = await alone(installA, 's-1', REPORT);
    assert.deepEqual(note('report.neverTaken', [never.status, never.json.error]), [409, 'proposal_state']);
    assert.equal((await alone(installB, 'w-1', REPORT)).status, 404, 'another install\'s');
    // Q5. A window still running gets no report alone: its counts are not final, and a stop with the final ones would
    // be refused after it, the window then held taken. Its stop, with its report, goes through.
    assert.equal((await answer(installB, 'w-22', { state: 'taken', startedAt: T0 + 30_000 })).status, 200);
    const running = await alone(installB, 'w-22', REPORT);
    assert.deepEqual(note('report.whileRunning', [running.status, running.json.error, running.json.proposal?.report]), [409, 'proposal_state', null]);
    const final = { ...REPORT, ended: 8 };
    const stopped = await answer(installB, 'w-22', { state: 'stopped', reason: 'ended', report: final });
    assert.deepEqual(note('report.stopAfterRefusedMidWindow', [stopped.status, stopped.json.state, stopped.json.report]), [200, 'stopped', final]);
    // Q4. Malformed, or on another answer: 422, nothing stored.
    const bad = [
      (await alone(installB, 'w-23', { ...REPORT, extra: 1 })).status,
      (await answer(installB, 'w-23', { state: 'refused', reason: 'too_late', report: REPORT })).status,
      (await answer(installB, 'w-22', { state: 'stopped', reason: 'ended', report: { ...REPORT, started: -1 } })).status,
    ];
    assert.deepEqual(note('report.malformed', bad), [422, 422, 422]);
    assert.equal((await read('w-23')).report, null);
  });

  it('holds each install to its quota and its rate', async () => {
    // The owner lowers the quota to what A already stores.
    const s = await page('/admin/settings');
    const r = await form('/admin/settings', { csrf: csrfOf(s.html), retentionDays: '90', registration: 'open', maxStoredMiB: '0', ratePerMinute: '120', burst: '60' });
    assert.equal(r.status, 303);
    const extra = Buffer.from('{"role":"user","content":"more"}');
    const q = await call('PUT', `/v1/blobs/${sha(extra)}`, { token: installA.token, raw: extra });
    assert.deepEqual(note('quota', [q.status, q.json.error]), [429, 'quota_exceeded']);
    const s2 = await page('/admin/settings');
    await form('/admin/settings', { csrf: csrfOf(s2.html), retentionDays: '90', registration: 'open', maxStoredMiB: '2048', ratePerMinute: '1', burst: '3' });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await call('GET', '/v1/installs/me', { token: installB.token })).status);
    assert.ok(codes.includes(429), `codes ${codes}`);
    note('rate.codes', codes);
    const s3 = await page('/admin/settings');
    await form('/admin/settings', { csrf: csrfOf(s3.html), retentionDays: '90', registration: 'open', maxStoredMiB: '2048', ratePerMinute: '600', burst: '600' });
  });

  it('refuses every write under the free-disk floor, says why, and keeps reading', async () => {
    // The floor is set above what the disk has free (1 TiB), as a disk filled to its floor would be.
    const s = await page('/admin/settings');
    assert.match(s.html, /name="minFreeMiB"/);
    await form('/admin/settings', { csrf: csrfOf(s.html), minFreeMiB: String(1024 * 1024) });
    const extra = Buffer.from('{"role":"user","content":"floor"}');
    const blob = await call('PUT', `/v1/blobs/${sha(extra)}`, { token: installB.token, raw: extra });
    const batch = await call('PUT', '/v1/batches/floor-1', { token: installB.token, body: { schema: 1 } });
    const reg = await call('POST', '/v1/installs', { body: { client: { name: 'tars' } } });
    const codes = note('floor.writes', [blob.status, blob.json.error, batch.status, batch.json.error, reg.status, reg.json.error]);
    assert.deepEqual(codes, [507, 'disk_full', 507, 'disk_full', 507, 'disk_full']);
    assert.ok(Number(blob.headers.get('retry-after')) > 0, 'a Retry-After tells the uploader when to try again');
    assert.equal((await call('GET', '/v1/read/sessions', { token: reader.token })).status, 200);
    const s2 = await page('/admin/settings');
    await form('/admin/settings', { csrf: csrfOf(s2.html), minFreeMiB: '1' });
    assert.equal((await call('PUT', `/v1/blobs/${sha(extra)}`, { token: installB.token, raw: extra })).status, 201);
  });

  it('applies the retention the owner set, and tells readers what went', async () => {
    // B uploads an old session, and one that shares A's user message.
    await call('PUT', `/v1/blobs/${h.user}`, { token: installB.token, raw: msgs.user });
    const old = { ...session({ sessionId: 'old-1', startedAt: T0 - 200 * 86_400_000, endedAt: T0 - 199 * 86_400_000, finalStatus: 'done' }) };
    const b = await call('PUT', '/v1/batches/b-1', { token: installB.token, body: { schema: 1, sessions: [old, session({ sessionId: 'b-new' })], messages: [messages[1]] } });
    assert.equal(b.status, 200, String(b.buf));
    const s = await page('/admin/settings');
    await form('/admin/settings', { csrf: csrfOf(s.html), retentionDays: '30', registration: 'open', maxStoredMiB: '2048', ratePerMinute: '600', burst: '600' });
    const run = await form('/admin/retention/run', { csrf: csrfOf(s.html) });
    assert.equal(run.status, 303);
    const del = await call('GET', '/v1/read/deletions', { token: reader.token });
    assert.deepEqual(note('retention.deletions', del.json.deletions.filter((d: any) => d.reason === 'retention').map((d: any) => [d.install, d.sessionId, d.reason])), [[installB.id, 'old-1', 'retention']]);
    const gone = await call('GET', `/v1/read/sessions/${installB.id}/old-1`, { token: reader.token });
    assert.equal(gone.status, 404);
  });

  it('deletes one session on its install\'s word, with what only it used, tells readers once, and nothing of anyone else\'s', async () => {
    // B sends two sessions: b-del names a blob only it uses, one it shares with b-del2, and A's system prompt.
    const only = Buffer.from(JSON.stringify({ role: 'assistant', content: 'Only b-del said this.' }));
    const twice = Buffer.from(JSON.stringify({ role: 'user', content: 'b-del and b-del2 both asked this.' }));
    for (const [hash, raw] of [[sha(only), only], [sha(twice), twice], [h.system, msgs.system]] as const) {
      assert.ok([200, 201].includes((await call('PUT', `/v1/blobs/${hash}`, { token: installB.token, raw })).status));
    }
    const req = (sessionId: string, refs: string[]) => ({
      requestId: `${sessionId}-r`, sessionId, turnId: `${sessionId}-t`, seq: 0, surface: 'openai_chat', startedAt: T0, totalMs: 100,
      tokensIn: 1, tokensCached: 0, tokensOut: 1, status: 200, finishReason: 'stop', streamed: false, side: false,
      messages: refs.map((hash, position) => ({ position, hash, direction: position === refs.length - 1 ? 'output' : 'input' })),
    });
    const meta = (hash: string, raw: Buffer, role: string) => ({ hash, role, createdAt: T0, size: raw.length });
    for (const [id, refs] of [['b-del', [h.system, sha(twice), sha(only)]], ['b-del2', [sha(twice)]]] as const) {
      const put = await call('PUT', `/v1/batches/${id}.1`, { token: installB.token, body: {
        schema: 1, sessions: [session({ sessionId: id, finalStatus: 'done', endedAt: T0 + 10_000, turnCount: 1, requestCount: 1, environment: { ...ENV, chip: `Chip-${id}-7731` }, events: EVENTS,
          start: { ...START, branch: `Chip-${id}-7731-branch` }, lostDemand: LOST, ...MASK, maskingVersion: `Chip-${id}-7731` })],
        turns: [{ ...turn, turnId: `${id}-t`, sessionId: id, interventions: { redelegated: { to: `Chip-${id}-7731-to`, at: T0 } } }], requests: [{ ...req(id, [...refs]), liveSessions: 5, cancel: CANCEL }],
        messages: [meta(h.system, msgs.system, 'system'), meta(sha(twice), twice, 'user'), meta(sha(only), only, 'assistant')].filter((m) => (refs as readonly string[]).includes(m.hash)),
      } });
      assert.equal(put.status, 200, String(put.buf));
    }
    const storedBefore = (await call('GET', '/v1/installs/me', { token: installB.token })).json.usage.storedBytes;
    const tombstones = async () => (await call('GET', '/v1/read/deletions', { token: reader.token })).json.deletions
      .filter((x: any) => x.sessionId === 'b-del' || x.sessionId === 'sess-1').map((x: any) => [x.install, x.sessionId, x.reason]);

    // D6. No token, a reader's: nothing.
    note('sessionDelete.noToken', (await call('DELETE', '/v1/sessions/b-del')).status);
    note('sessionDelete.readerToken', (await call('DELETE', '/v1/sessions/b-del', { token: reader.token })).status);
    assert.equal(asserted['sessionDelete.noToken'], 401);
    assert.equal(asserted['sessionDelete.readerToken'], 401);
    // D5. B asks for A's sess-1, an id B never sent: 200, nothing deleted, A's session still there.
    const foreign = await call('DELETE', '/v1/sessions/sess-1', { token: installB.token });
    assert.equal(note('sessionDelete.foreign.status', foreign.status), 200, String(foreign.buf));
    assert.equal(note('sessionDelete.foreign.sessions', foreign.json.deleted.sessions), 0);
    assert.equal((await call('GET', `/v1/read/sessions/${installA.id}/sess-1`, { token: reader.token })).status, 200);

    // D1, D2, D7. B deletes b-del.
    const filesBefore = filesUnder(blobDir).length;
    const d = await call('DELETE', '/v1/sessions/b-del', { token: installB.token });
    assert.equal(d.status, 200, String(d.buf));
    assert.deepEqual(note('sessionDelete.counts', [d.json.deleted.sessions, d.json.deleted.turns, d.json.deleted.requests, d.json.deleted.blobs]), [1, 1, 1, 2]);
    assert.match(d.json.receipt, /^del_/);
    assert.equal((await call('GET', `/v1/read/sessions/${installB.id}/b-del`, { token: reader.token })).status, 404);
    assert.equal(note('sessionDelete.blob.only', (await call('GET', `/v1/read/blobs/${sha(only)}`, { token: reader.token })).status), 404);
    assert.equal(note('sessionDelete.blob.twice', (await call('GET', `/v1/read/blobs/${sha(twice)}`, { token: reader.token })).status), 200);
    assert.equal(note('sessionDelete.blob.system', (await call('GET', `/v1/read/blobs/${h.system}`, { token: reader.token })).status), 200);
    // The reader's 404 reads the references only: the file of the blob only b-del used is gone from disk too.
    assert.deepEqual(note('sessionDelete.blobFiles', [filesBefore, filesUnder(blobDir).length]), [filesBefore, filesBefore - 1]);
    assert.equal((await call('GET', `/v1/read/sessions/${installB.id}/b-del2`, { token: reader.token })).status, 200);
    const storedAfter = (await call('GET', '/v1/installs/me', { token: installB.token })).json.usage.storedBytes;
    note('sessionDelete.storedBytes', [storedBefore, storedAfter]);
    assert.ok(storedAfter < storedBefore, 'the stored bytes count what went');
    assert.ok((await page('/admin/deletions')).html.includes(d.json.receipt), 'the receipt is in the owner\'s deletion log');
    // E6, E7. Nothing of b-del's environment, events or counts is left in any table, its log line holds none of it,
    // and neither does the server's own log.
    const client = new pg.Client({ host: db.env.PGHOST, port: Number(db.env.PGPORT), user: db.env.PGUSER, database: db.env.PGDATABASE });
    await client.connect();
    try {
      const tables = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).rows.map((r) => r.tablename as string);
      const holding: string[] = [];
      for (const t of tables) {
        const n = (await client.query(`SELECT count(*)::int AS n FROM "${t}" x WHERE to_jsonb(x)::text LIKE '%Chip-b-del-7731%'`)).rows[0].n;
        if (n) holding.push(t);
      }
      assert.deepEqual(note('env.afterSessionDelete.tablesHolding', holding), []);
      const b2 = (await client.query("SELECT environment->>'chip' AS chip, jsonb_array_length(events) AS n FROM sessions WHERE session_id = 'b-del2'")).rows;
      assert.deepEqual(b2.map((r) => [r.chip, r.n]), [['Chip-b-del2-7731', EVENTS.length]], 'the session kept keeps its own');
      const log = JSON.stringify((await client.query('SELECT * FROM deletion_log')).rows);
      assert.ok(!/Chip-|Mac15,3|Europe\/Berlin/.test(log), 'the operator\'s deletion log holds no environment');
    } finally {
      await client.end();
    }
    assert.ok(!/Chip-|Mac15,3|Europe\/Berlin/.test(srv.log.join('')), 'the server\'s log holds no environment');

    // D3, D4. Readers are told once, with the id, under a reason they know; a retry deletes nothing and tells no one.
    const again = await call('DELETE', '/v1/sessions/b-del', { token: installB.token });
    assert.equal(again.status, 200);
    assert.equal(note('sessionDelete.again.sessions', again.json.deleted.sessions), 0);
    assert.deepEqual(note('sessionDelete.tombstones', await tombstones()), [[installB.id, 'b-del', 'install_deleted']]);

    // The last session using `twice` goes, and the blob with it.
    assert.equal((await call('DELETE', '/v1/sessions/b-del2', { token: installB.token })).status, 200);
    assert.equal(note('sessionDelete.blob.twiceAfterBoth', (await call('GET', `/v1/read/blobs/${sha(twice)}`, { token: reader.token })).status), 404);
    assert.equal(filesUnder(blobDir).length, filesBefore - 2);
  });

  it('deletes everything an install sent in one call, says so, and keeps what another install still holds', async () => {
    const blobsBefore = filesUnder(blobDir).length;
    const d = await call('DELETE', '/v1/installs/me', { token: installA.token });
    assert.equal(d.status, 200);
    assert.deepEqual(note('delete.counts', [d.json.deleted.sessions, d.json.deleted.turns, d.json.deleted.requests, d.json.deleted.blobs]), [1, 1, 3, 6]);
    assert.match(d.json.receipt, /^del_/);
    assert.equal((await call('GET', '/v1/installs/me', { token: installA.token })).status, 401);
    // A's own blobs are gone from disk; the user message B also sent is still there.
    assert.equal((await call('GET', `/v1/read/blobs/${h.answer}`, { token: reader.token })).status, 404);
    assert.equal((await call('GET', `/v1/read/blobs/${h.user}`, { token: reader.token })).status, 200);
    note('delete.blobFiles', [blobsBefore, filesUnder(blobDir).length]);
    assert.equal(filesUnder(blobDir).length, blobsBefore - 5);
    const dels = await call('GET', '/v1/read/deletions', { token: reader.token });
    assert.ok(dels.json.deletions.some((x: any) => x.install === installA.id && x.sessionId === null && x.reason === 'install_deleted'));
    const log = await page('/admin/deletions');
    assert.ok(log.html.includes(d.json.receipt), 'the receipt is in the owner\'s deletion log');
    const left = await call('GET', '/v1/read/sessions', { token: reader.token });
    assert.deepEqual(left.json.sessions.map((x: any) => x.sessionId), ['b-new']);
    // P9. A's proposals went with it; B's stay.
    assert.equal(note('delete.proposalOfA', (await call('GET', '/v1/propose/proposals/w-1', { token: proposer.token })).status), 404);
    const kept = await call('GET', '/v1/propose/proposals', { token: proposer.token });
    assert.ok(kept.json.proposals.length > 0 && kept.json.proposals.every((p: any) => p.install === installB.id), 'only B\'s proposals are left');
  });

  it('revokes a reader token at once, and shows installs and volumes to the owner', async () => {
    const installs = await page('/admin/installs');
    assert.ok(installs.html.includes(installB.id) && !installs.html.includes(installA.id));
    const overview = await page('/admin');
    assert.equal(overview.status, 200);
    const readers = await page('/admin/readers');
    const rv = await form(`/admin/readers/${reader.id}/revoke`, { csrf: csrfOf(readers.html) });
    assert.equal(rv.status, 303);
    assert.equal(note('reader.afterRevoke', (await call('GET', '/v1/read/sessions', { token: reader.token })).status), 401);
    // P2. A revoked proposer token proposes nothing more, and its proposals stay as they were.
    const proposers = await page('/admin/proposers');
    assert.equal((await form(`/admin/proposers/${proposer.id}/revoke`, { csrf: csrfOf(proposers.html) })).status, 303);
    const afterRevoke = await call('PUT', '/v1/propose/proposals/w-after', { token: proposer.token, body: { install: installB.id } });
    assert.equal(note('proposer.afterRevoke', afterRevoke.status), 401);
    assert.ok((await call('GET', '/v1/installs/me/proposals', { token: installB.token })).json.proposals.length > 0);
    await form('/admin/logout', { csrf: csrfOf(readers.html) });
    assert.equal((await page('/admin/installs')).status, 303);
    assert.ok(existsSync(blobDir));
  });
});

// QA's case, added after the code at the stack's re-gate (02/12): migration 014 (#722's Audit I-2, a session's
// endpoint_name dropped) on a database an install already runs, as the change reaches its back office. A down that gave
// the column back filled with a default passed every test above, which checks the column is back, not that it is empty.
//  M1. 014's up applies anything but 014 alone, or leaves the column, or loses a row or any other value of one.
//  M2. 014's down undoes anything but 014 alone, or leaves the column out, or gives it back holding a value (its values
//      went with the up), or loses a row or any other value of one.
//  M3. Up again does not apply 014 alone, or leaves the column.
describe('migration 014 on a database that already ran every migration before it', () => {
  const COL = 'endpoint_name';
  const columnsOf = async (db: Db): Promise<string[]> =>
    (await db.query<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'sessions' ORDER BY column_name`)).rows.map((r) => r.c);
  const rowsOf = async (db: Db): Promise<Record<string, unknown>[]> =>
    (await db.query('SELECT * FROM sessions ORDER BY session_id')).rows.map((r) => JSON.parse(JSON.stringify(r)));
  const without = (rs: Record<string, unknown>[], k: string) => rs.map((r) => { const c = { ...r }; delete c[k]; return c; });

  it('the column goes, every row and value stays, and its down gives it back empty', async () => {
    let own: Pg | undefined;
    let db: Db | undefined;
    try {
      own = await startPostgres();
      Object.assign(process.env, own.env);
      db = connect();
      // Every migration before 014, applied as the runner applies them (each up in one transaction, then its row).
      await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
      const before = migrations().filter((m) => m.version < 14);
      assert.ok(before.some((m) => m.version === 12), 'the set holds 012, which added the endpoint class beside the label');
      for (const m of before) {
        const c = await db.connect();
        try {
          await c.query('BEGIN');
          await c.query(m.up);
          await c.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [m.version, m.name]);
          await c.query('COMMIT');
        } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
      }
      assert.ok((await columnsOf(db)).includes(COL), 'before 014, sessions still has endpoint_name');
      const install = randomUUID();
      await db.query('INSERT INTO installs (id, token_hash) VALUES ($1, $2)', [install, randomBytes(32)]);
      for (const [sid, label] of [['s-labelled', 'Lab'], ['s-plain', null]] as const) {
        await db.query(
          `INSERT INTO sessions (install_id, session_id, harness, model, started_at, final_status, turn_count, request_count,
             tokens_in, tokens_cached, tokens_out, changed_seq, ${COL}, endpoint_key)
           VALUES ($1, $2, 'claude', 'open-model-a', '2026-12-01T00:00:00Z', 'ended', 2, 3, 100, 10, 50, nextval('change_seq'), $3, $4)`,
          [install, sid, label, 'e'.repeat(16)]);
      }
      const seeded = await rowsOf(db);
      assert.equal(seeded.length, 2);
      assert.equal(seeded.find((r) => r.session_id === 's-labelled')?.[COL], 'Lab');

      // M1.
      assert.deepEqual(await migrateUp(db), ['14 drop_endpoint_name'], 'up applies 014 and nothing else');
      const colsUp = await columnsOf(db);
      assert.ok(!colsUp.includes(COL), 'after 014, no endpoint_name column');
      assert.deepEqual(colsUp, Object.keys(seeded[0]!).filter((c) => c !== COL).sort(), 'after 014, every other column of sessions is still there');
      assert.deepEqual(await rowsOf(db), without(seeded, COL), 'after 014, every row and every other value as it was');

      // M2.
      assert.deepEqual(await migrateDown(db, false), ['14 drop_endpoint_name'], 'one down undoes 014 and nothing else');
      assert.ok((await columnsOf(db)).includes(COL), 'after 014\'s down, the column is back');
      const back = await rowsOf(db);
      assert.ok(back.every((r) => r[COL] === null), 'after 014\'s down, the column is empty: its values went with the up');
      assert.deepEqual(without(back, COL), without(seeded, COL), 'after 014\'s down, every row and every other value as it was');

      // M3.
      assert.deepEqual(await migrateUp(db), ['14 drop_endpoint_name'], 'up again applies 014 alone');
      assert.ok(!(await columnsOf(db)).includes(COL));
    } finally {
      await db?.end().catch(() => undefined);
      own?.stop();
    }
  });
});
