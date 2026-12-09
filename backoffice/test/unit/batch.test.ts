// batch.ts: validating a batch before it touches the database.
//
// Ways it can fail, written before the code:
// 1. An unknown field, at the top or in a row, is accepted (a client mistake that sends a project
//    path or an environment slips into storage).
// 2. An id outside ^[A-Za-z0-9._:-]{1,128}$ or a hash that is not 64 lowercase hex gets through.
// 3. A value of the wrong type, a negative count, a non-integer time or an out-of-range enum
//    gets through.
// 4. A string over its limit, or an outcome or params object over 16 KiB, gets through.
// 5. A required field is missing and the batch is accepted.
// 6. A schema other than 1 is accepted.
// 7. More rows than the per-batch limits are accepted.
// 8. A valid batch is refused, or its optional fields are dropped.
// 9. A request's `side` mark (the owner's decision of 26/11) is refused when it is a boolean, or
//    taken when it is anything else ("yes", 1, "true"), or required, which would refuse every
//    upload from a Tars before the mark.
// 10. A session's `environment` (27/11: the machine and the system, exact values) takes a key it does
//     not know (a serial number, a host name would pass), a value of the wrong type, a string over
//     200, cores, memory or a UTC offset out of range, or is not an object; or a valid one, all
//     values null included, is refused.
// 11. A session's `events` (power events) takes something other than an array of {at, kind}, a
//     kind other than sleep, wake, battery or ac, a key besides those two, or more than 10,000;
//     or a valid list, the empty one included, is refused.
// 12. A request's `liveSessions` takes a negative, fractional or absurd count, or a valid one is
//     refused.
// 13 again (Backend-4's note, 27/11): a `start.branch` over 255 bytes is refused, which costs the whole batch,
//     instead of being cut to 255 bytes at a character's edge; or one over 4,096 characters is taken.
// 13. A session's `start` (27/11, what started it) takes a key it does not know, a trigger or a via
//     outside the client's closed lists, a task ref not of the form t- and 8 hex, a commit that is
//     not 40 or 64 hex, an id over its bound, a branch over 255 bytes, or a time of the wrong form,
//     or goes without its trigger; or a valid one, the trigger alone included, is refused.
// 14. A session's `lostDemand` takes an item other than {kind: queue_drop, ref, queuedAt, at, reason},
//     a reason outside the client's six, a key besides those, or more than 1,000; or a valid list is
//     refused.
// 15. A request's `cancel` takes a `by` other than harness, tars, proxy or endpoint, a cause that is
//     not one of that `by`'s, or anything but {by, cause, at, deliveredBytes} of their types; or a
//     valid one is refused.
// 16. A turn's `taskRef` (the task its instruction came from) takes something other than t- and 8
//     hex, or a valid one is refused.
// 17. A session's `maskingVersion` takes something other than a string of at most 40, or its
//     `maskCounts` takes a key other than SECRET, EMAIL, IP, PERSON, HOME and PHONE, goes without
//     one of them, or takes a count that is not an int >= 0; or valid ones are refused.
// 18. A turn's `interventions` takes a key other than interrupted, restarted, next, corrected and
//     redelegated, one of them in another shape (a `during` other than answer or tools, a name
//     where a kind belongs, a negative delay, `corrected` other than true, a `to` over 64), or a
//     valid one is refused: every key alone, all together, and a fractional delay.
// 19 again (#677's Audit, 27/11): a request's `rttMs` measured negative (clock rates, whole ms) is valid, from
//     -10^10 to 10^10; the session's `rttMedianMs` stays 0 or more.
// 19. The timings (27/11, from the endpoint's Server-Timing): a session's `rttMedianMs` and
//     `clockOffsetMs`, a request's `rttMs`, `clockOffsetMs`, `queueMs` and `upstreamMs`, each in
//     milliseconds and fractional. A negative round trip, queue or upstream, a value that is not a
//     finite number, or one over 10^10 is taken; or a valid one, a negative clock offset and a
//     fraction included, is refused.
// 20. A turn's workspace (27/11): `startHead`, `endHead`, `startTree`, `endTree` take something other
//     than 40 or 64 lowercase hex; `filesChanged`, `linesAdded`, `linesRemoved`, `changedLines`,
//     `survivedLines` take a negative or fractional count; `reverted` a non-boolean; `survivalBasis`
//     a value other than session_end, merged or deleted; or valid ones are refused.
// 18 again (#680's closed lists, 27/11): `interrupted.by` other than esc, ctrl_c, cli, stop, remove, quit or sleep,
//     `restarted.by` other than restart or replace, or `next.by` other than user, orchestrator, agent, relay, tars
//     or unknown, is taken.
// 22. A session's `lostDemandOmitted` (the lost tasks the client left out of the list) takes a negative or
//     fractional count, or a valid one is refused.
// 23. A session's context (C2, 28/11): `contextWindowGiven` outside 1,024 to 10,000,000, `outputCapGiven` outside
//     1 to 10,000,000, `autoCompaction` other than on or off, or `compactions` other than a list of at most 1,000
//     {at, kind: compact|summarize|truncate, before?, after?, requestId?, source: harness|wire} is taken; or valid
//     ones, the empty list included, are refused.
// 24. A request's `contextReset` takes a kind other than compact, summarize, truncate or new, a `droppedTokens`
//     under 1, or another key; or a valid one is refused.
// 25. A request's `gap` (C1) takes an `ms` or `heldMs` that is not an int >= 0 or missing, a `toolMs`,
//     `inputWaitMs` or `harnessMs` other than an int >= 0 or null, an `inputBy` outside #680's authors, or
//     another key; or a valid one, nulls included, is refused. Its sum is not checked (the client's tolerance).
// 26. A request's `toolCalls` takes more than 64, an item without its four booleans, a `toolCallId` over 128
//     characters, an `ms` other than an int >= 0 or null, an `exit` other than an int or null, a
//     `truncatedBytes` under 1, or another key; `toolCallsOmitted` under 1; or valid ones are refused.
// 28. (01/12, load windows) A session a load window ran: `start.trigger: "load"` is refused, or is taken without its
//     `loadProposalId` and `loadTaskId`; either id is taken with another trigger, outside ^[A-Za-z0-9._:-]{1,128}$,
//     or of another type; or a valid one is refused, or its ids are not kept as sent.
// 32. (#723's Audit, C1 and I-1) A gate's `report` that is an absolute path (/, \ or a drive letter first) or holds
//     a ".." segment is stored as sent (an owner's home and folders in it) or refuses the batch, instead of being
//     stored as `<path>/<its last segment>` (a file: URL included, the second read's I-1); a relative report, a ~ one
//     or a sentence (one that mentions a file: URL included) is changed; or a startContext
//     path of an accepted form that holds a ".." segment is kept.
// 31. (01/12, the orchestrator's decision on Backend-3's paths) A path in `outcome.load.startContext.files` that
//     does not start with `~`, `$` and a root's variable, or `<path>`, then a separator (/ or \), is stored as sent
//     (an absolute path names an account and its folders) or refuses the batch, instead of being stored as
//     `<path>/<its file name>`; or a path of those forms, Windows' included, is changed.
// 30. (01/12, the outcome documented, the Audit's C1) A session's `outcome` as the trace stack writes it today (its
//     task and tasks, #689's gates with the raw testCommand, #705's load with its startContext and its test) is
//     refused; a key the contract does not name, at any depth, is dropped or refused; or a named key of the wrong type
//     (tests without its status or with one off its list, a count as a string, turns not integer pairs, a cmdHash not
//     64 hex, a load.n as a string, a startContext file's sha256 a number, pr.number a string) is taken.
// 29. (01/12, the endpoint class, the Audit's C2) A session's `endpointProvider` off its list, or `endpointHost` off
//     the list of public API hosts, refuses the batch instead of being stored as `other` and as nothing; a private,
//     LAN or decorated host (a port, a path, a user) is kept; a listed one is not kept (lowercased); or a value of
//     the wrong type (a number, an object, a boolean) is taken.
// 29 again (#722's Audit, I-2, 02/12) A session's `endpointName`, a free label no Tars sends (its client pins it), is
//     taken, empty or not, instead of refusing the batch like any unknown key.
// 28 again (01/12, the outside project's ask, the orchestrator's go) A load session's `start.firstInstructionSha256`
//     (64 lowercase hex, #705) is taken with another trigger, or in another form; or a valid one is refused, is not
//     kept as sent, or is required; or `start` takes a `startContext`, which Tars sends in `outcome.load` only.
// 27. A session's `compactionsOmitted` (C2 after #687's Audit: the compactions past the newest 200 Tars keeps)
//     takes something other than an int >= 1, or a valid one is refused.
// 21. A session's `consent` (27/11, the training consent it was recorded under) takes anything but
//     {training: boolean}, or a valid one is refused.
// 10 again (the client's own contract, 27/11): every environment value may be null, the
//     architecture Tars runs as included, and a negative UTC offset is valid.
// 33. (10/12, an outside team's import of API v1) A session without `mixed` or `unknownTurns`, or with either null,
//     passes, and the database then refuses it (NOT NULL, a 500 the client retries for ever), instead of the batch
//     being refused here with the field named; or a session with them, `mixed` false and `unknownTurns` 0 included,
//     is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBatch } from '../../src/batch.ts';

const H = 'f'.repeat(64);
const session = { sessionId: 's-1', harness: 'codex', model: 'm', startedAt: 1, finalStatus: 'open', turnCount: 0, requestCount: 0, tokensIn: 0, tokensCached: 0, tokensOut: 0, mixed: false, unknownTurns: 0 };
const turn = { turnId: 't-1', sessionId: 's-1', index: 0, startedAt: 1, requestCount: 1, toolCallCount: 0, toolErrorCount: 0, tokensIn: 0, tokensCached: 0, tokensOut: 0 };
const request = { requestId: 'r-1', sessionId: 's-1', turnId: 't-1', seq: 0, surface: 'openai_chat', startedAt: 1, messages: [{ position: 0, hash: H, direction: 'input' }] };
const message = { hash: H, role: 'user', createdAt: 1, size: 3 };
const ok = { schema: 1, sessions: [session], turns: [turn], requests: [request], messages: [message] };
const errs = (b: unknown) => { const r = validateBatch(b); return 'errors' in r ? r.errors : []; };

test('1. unknown fields are refused, at any level', () => {
  assert.ok(errs({ ...ok, extra: 1 }).length);
  assert.ok(errs({ ...ok, sessions: [{ ...session, projectPath: '/Users/x' }] }).length);
  assert.ok(errs({ ...ok, requests: [{ ...request, messages: [{ ...request.messages[0], text: 'x' }] }] }).length);
});

test('2. ids and hashes are checked', () => {
  for (const id of ['', 'a b', 'a/b', 'é', 'x'.repeat(129)]) assert.ok(errs({ ...ok, sessions: [{ ...session, sessionId: id }] }).length, id);
  for (const h of ['F'.repeat(64), 'f'.repeat(63), 'g'.repeat(64)]) assert.ok(errs({ ...ok, messages: [{ ...message, hash: h }] }).length, h);
});

test('3. types, ranges and enums', () => {
  assert.ok(errs({ ...ok, sessions: [{ ...session, tokensIn: -1 }] }).length);
  assert.ok(errs({ ...ok, sessions: [{ ...session, startedAt: 1.5 }] }).length);
  assert.ok(errs({ ...ok, sessions: [{ ...session, finalStatus: 'weird' }] }).length);
  assert.ok(errs({ ...ok, sessions: [{ ...session, mixed: 'yes' }] }).length);
  assert.ok(errs({ ...ok, requests: [{ ...request, surface: 'grpc' }] }).length);
  assert.ok(errs({ ...ok, requests: [{ ...request, messages: [{ position: 0, hash: H, direction: 'sideways' }] }] }).length);
  assert.ok(errs({ ...ok, messages: [{ ...message, role: 'robot' }] }).length);
  assert.ok(errs({ ...ok, turns: 'no' }).length);
});

test('4. lengths and sizes', () => {
  assert.ok(errs({ ...ok, sessions: [{ ...session, model: 'm'.repeat(201) }] }).length);
  assert.ok(errs({ ...ok, sessions: [{ ...session, outcome: { x: 'y'.repeat(17 * 1024) } }] }).length);
  assert.ok(errs({ ...ok, requests: [{ ...request, params: { x: 'y'.repeat(17 * 1024) } }] }).length);
  assert.ok(errs({ ...ok, requests: [{ ...request, error: 'e'.repeat(2001) }] }).length);
});

test('5. required fields', () => {
  const noModel: Record<string, unknown> = { ...session };
  delete noModel.model;
  assert.ok(errs({ ...ok, sessions: [noModel] }).length);
  const noMessages: Record<string, unknown> = { ...request };
  delete noMessages.messages;
  assert.ok(errs({ ...ok, requests: [noMessages] }).length);
});

test('6. schema 1 only', () => {
  assert.ok(errs({ ...ok, schema: 2 }).length);
  assert.ok(errs({ sessions: [] }).length);
  assert.ok(errs(null).length);
  assert.ok(errs([]).length);
});

test('7. per-batch limits', () => {
  assert.ok(errs({ schema: 1, sessions: Array.from({ length: 1001 }, (_, i) => ({ ...session, sessionId: `s-${i}` })) }).length);
});

test('8. a valid batch passes whole, optional fields kept, absent arrays empty', () => {
  const full = { ...ok, sessions: [{ ...session, agentId: 'a-1', projectKey: 'ab12', outcome: { branch: 'b' }, mixed: true, endedAt: 9 }] };
  const r = validateBatch(full);
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.sessions[0], full.sessions[0]);
  const empty = validateBatch({ schema: 1 });
  assert.ok(!('errors' in empty));
  assert.deepEqual([empty.sessions, empty.turns, empty.requests, empty.messages], [[], [], [], []]);
});

test('9. side: a boolean or nothing', () => {
  for (const side of [true, false]) {
    const r = validateBatch({ ...ok, requests: [{ ...request, side }] });
    assert.ok(!('errors' in r), `side ${side}: ${JSON.stringify(r)}`);
    assert.equal(r.requests[0]!.side, side);
  }
  assert.ok(!('errors' in validateBatch(ok)), 'a request without side, from a Tars before the mark, is taken');
  for (const side of ['yes', 'true', 1, 0, {}]) assert.ok(errs({ ...ok, requests: [{ ...request, side }] }).length, String(side));
});

const environment = {
  osName: 'macOS', osVersion: '15.6.1', kernel: '24.6.0', arch: 'arm64', machineModel: 'Mac15,3', chip: 'Apple M3', cpuCores: 8,
  ramBytes: 17179869184, tarsVersion: '2.0.7', tarsArch: 'arm64', locale: 'de-DE', timeZone: 'Europe/Berlin', utcOffsetMinutes: 60, onBattery: false,
};
const withSession = (over: Record<string, unknown>) => ({ ...ok, sessions: [{ ...session, ...over }] });

test('10. environment: the known keys, each of its type', () => {
  const r = validateBatch(withSession({ environment, nativeSessionId: 'n-1' }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.sessions[0]!.environment, environment);
  const nulls = Object.fromEntries(Object.keys(environment).map((k) => [k, null]));
  assert.ok(!('errors' in validateBatch(withSession({ environment: nulls }))), 'every value unknown is still an environment, tarsArch included');
  assert.ok(!('errors' in validateBatch(withSession({ environment: {} }))), 'an empty environment');
  assert.ok(!('errors' in validateBatch(withSession({ environment: { ...environment, utcOffsetMinutes: -300, ramBytes: 2 ** 36 } }))), 'west of UTC, and memory over 2^31');
  const bad: Array<Record<string, unknown> | unknown> = [
    'macOS', [], { ...environment, serialNumber: 'C02XYZ' }, { ...environment, hostName: 'my-mac' }, { ...environment, cpuCores: '8' },
    { ...environment, cpuCores: -1 }, { ...environment, cpuCores: 1.5 }, { ...environment, cpuCores: 100_000 }, { ...environment, ramBytes: -1 },
    { ...environment, utcOffsetMinutes: 1000 }, { ...environment, utcOffsetMinutes: 30.5 }, { ...environment, onBattery: 'no' },
    { ...environment, chip: 'x'.repeat(201) }, { ...environment, locale: 5 }, { ...environment, tarsArch: 64 },
  ];
  for (const e of bad) assert.ok(errs(withSession({ environment: e })).length, JSON.stringify(e).slice(0, 80));
});

test('11. events: a list of {at, kind}', () => {
  const events = [{ at: 1, kind: 'sleep' }, { at: 2, kind: 'wake' }, { at: 3, kind: 'battery' }, { at: 4, kind: 'ac' }];
  const r = validateBatch(withSession({ events }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.sessions[0]!.events, events);
  assert.ok(!('errors' in validateBatch(withSession({ events: [] }))), 'no event yet');
  const bad: unknown[] = [
    {}, 'sleep', [{ at: 1, kind: 'reboot' }], [{ at: 1, kind: 'sleep', by: 'lid' }], [{ at: -1, kind: 'sleep' }], [{ at: 1.5, kind: 'wake' }],
    [{ kind: 'wake' }], [{ at: 1 }], ['sleep'], Array.from({ length: 10_001 }, (_, i) => ({ at: i, kind: 'sleep' })),
  ];
  for (const e of bad) assert.ok(errs(withSession({ events: e })).length, JSON.stringify(e).slice(0, 80));
});

test('12. liveSessions: a count', () => {
  for (const n of [0, 1, 40]) assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, liveSessions: n }] })), String(n));
  for (const n of [-1, 1.5, '3', true, 1_000_001]) assert.ok(errs({ ...ok, requests: [{ ...request, liveSessions: n }] }).length, String(n));
});

const start = {
  trigger: 'task', via: 'api', taskRef: 't-0a1b2c3d', taskId: 'task-1', requesterAgentId: 'agent-0', queuedAt: 10, handedAt: 12,
  firstRequestAt: 15, commit: '0123456789abcdef0123456789abcdef01234567', branch: 'feat/x', redelegatedFrom: 'tr_old',
};

test('13. start: what started the session', () => {
  const r = validateBatch(withSession({ start }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.sessions[0]!.start, start);
  assert.ok(!('errors' in validateBatch(withSession({ start: { trigger: 'unknown' } }))), 'the trigger alone');
  for (const trigger of ['owner', 'task', 'channel', 'restart', 'start', 'wake', 'redelegation', 'unknown']) {
    assert.ok(!('errors' in validateBatch(withSession({ start: { trigger } }))), trigger);
  }
  for (const via of ['window', 'chat', 'api', 'telegram', 'slack', 'discord', 'hermes', 'relay', 'settings', 'asked', 'tars']) {
    assert.ok(!('errors' in validateBatch(withSession({ start: { trigger: 'owner', via } }))), via);
  }
  assert.ok(!('errors' in validateBatch(withSession({ start: { ...start, commit: 'a'.repeat(64) } }))), 'a sha-256 commit');
  assert.ok(!('errors' in validateBatch(withSession({ start: { ...start, taskId: 'x'.repeat(200), branch: 'é'.repeat(127) } }))), 'at the bounds');
  // 13 again (Backend-4, 27/11): a branch over 255 bytes is cut there, at a character's edge, never refused for it.
  const cut = validateBatch(withSession({ start: { ...start, branch: 'é'.repeat(128) } }));
  assert.ok(!('errors' in cut), JSON.stringify(cut));
  assert.equal((cut.sessions[0]!.start as { branch: string }).branch, 'é'.repeat(127), '256 bytes of two-byte letters cut to 254, not split');
  const long = validateBatch(withSession({ start: { ...start, branch: 'b'.repeat(300) } }));
  assert.ok(!('errors' in long) && (long.sessions[0]!.start as { branch: string }).branch === 'b'.repeat(255));
  const bad: unknown[] = [
    'task', [], {}, { ...start, trigger: undefined }, { ...start, who: 'someone' }, { ...start, trigger: 'Owner Name' }, { ...start, trigger: 'reboot' },
    { ...start, via: 'fax' }, { ...start, queuedAt: -1 }, { ...start, handedAt: '12' }, { ...start, branch: 'b'.repeat(4097) },
    { ...start, taskRef: 7 }, { ...start, taskRef: 'ref-1' }, { ...start, taskRef: 't-0A1B2C3D' }, { ...start, commit: '<SECRET_1>' },
    { ...start, commit: 'abc123' }, { ...start, taskId: 'x'.repeat(201) }, { ...start, requesterAgentId: 'x'.repeat(201) },
    { ...start, redelegatedFrom: 'x'.repeat(65) },
  ];
  for (const s of bad) assert.ok(errs(withSession({ start: s })).length, JSON.stringify(s).slice(0, 80));
});

test('14. lostDemand: tasks that left the queue unstarted', () => {
  const lost = [{ kind: 'queue_drop', ref: 't-00000002', queuedAt: 20, at: 30, reason: 'cancelled' }];
  const r = validateBatch(withSession({ lostDemand: lost }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.sessions[0]!.lostDemand, lost);
  for (const reason of ['cancelled', 'taken_back', 'dropped_with_stop', 'queue_cleared', 'agent_removed', 'not_handed_again']) {
    assert.ok(!('errors' in validateBatch(withSession({ lostDemand: [{ ...lost[0], reason }] }))), reason);
  }
  const bad: unknown[] = [
    {}, [{ ...lost[0], kind: 'crash' }], [{ ...lost[0], by: 'x' }], [{ ...lost[0], reason: 'Not A Word' }], [{ ...lost[0], reason: 'forgotten' }],
    [{ ...lost[0], at: -1 }], [{ ...lost[0], ref: 'ref-2' }], [{ kind: 'queue_drop', ref: 't-00000002', queuedAt: 1, at: 2 }],
    Array.from({ length: 1001 }, () => lost[0]),
  ];
  for (const l of bad) assert.ok(errs(withSession({ lostDemand: l })).length, JSON.stringify(l).slice(0, 80));
});

test('15. cancel: who cut a request, why, when, what reached the harness', () => {
  const cancel = { by: 'harness', cause: 'abandoned_while_held', at: 40, deliveredBytes: 0 };
  const r = validateBatch({ ...ok, requests: [{ ...request, cancel }] });
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.requests[0]!.cancel, cancel);
  const causes: Record<string, string[]> = {
    harness: ['esc', 'ctrl_c', 'cli_interrupt', 'abandoned_while_held', 'unknown'],
    tars: ['stop', 'restart', 'sleep', 'remove', 'quit', 'replace'],
    proxy: ['hold_ceiling'],
    endpoint: ['stream_cut'],
  };
  for (const [by, list] of Object.entries(causes)) {
    for (const cause of list) assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, cancel: { ...cancel, by, cause } }] })), `${by} ${cause}`);
  }
  const bad: unknown[] = [
    'harness', { ...cancel, by: 'Some One' }, { ...cancel, by: 'user' }, { ...cancel, cause: '' }, { ...cancel, cause: 'teleport' },
    { ...cancel, by: 'tars', cause: 'esc' }, { ...cancel, by: 'endpoint', cause: 'hold_ceiling' }, { ...cancel, at: 1.5 },
    { ...cancel, deliveredBytes: -1 }, { ...cancel, note: 'x' }, { by: 'harness', cause: 'abandoned_while_held', at: 40 },
  ];
  for (const c of bad) assert.ok(errs({ ...ok, requests: [{ ...request, cancel: c }] }).length, JSON.stringify(c).slice(0, 80));
});

test('17. masking: the version and the six counts', () => {
  const maskCounts = { SECRET: 2, EMAIL: 1, IP: 0, PERSON: 3, HOME: 4, PHONE: 0 };
  const r = validateBatch(withSession({ maskingVersion: 'tars-scrub-2', maskCounts }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual([r.sessions[0]!.maskingVersion, r.sessions[0]!.maskCounts], ['tars-scrub-2', maskCounts]);
  const five: Record<string, number> = { ...maskCounts };
  delete five.PHONE;
  const bad: Array<Record<string, unknown>> = [
    { maskingVersion: 2 }, { maskingVersion: 'v'.repeat(41) }, { maskCounts: five }, { maskCounts: { ...maskCounts, NAME: 1 } },
    { maskCounts: { ...maskCounts, EMAIL: -1 } }, { maskCounts: { ...maskCounts, IP: 1.5 } }, { maskCounts: { ...maskCounts, HOME: '4' } }, { maskCounts: [] },
  ];
  for (const b of bad) assert.ok(errs(withSession(b)).length, JSON.stringify(b).slice(0, 80));
});

test('18. a turn\'s interventions', () => {
  const all = {
    interrupted: { at: 5, by: 'esc', during: 'answer' }, restarted: { at: 6, by: 'restart' }, next: { by: 'user', delaySec: 12.5 },
    corrected: true, redelegated: { to: 'tr_later', at: 7 },
  };
  const r = validateBatch({ ...ok, turns: [{ ...turn, interventions: all }] });
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.turns[0]!.interventions, all);
  for (const [k, v] of Object.entries(all)) {
    assert.ok(!('errors' in validateBatch({ ...ok, turns: [{ ...turn, interventions: { [k]: v } }] })), `${k} alone`);
  }
  assert.ok(!('errors' in validateBatch({ ...ok, turns: [{ ...turn, interventions: { interrupted: { ...all.interrupted, during: 'tools', by: 'cli' } } }] })), 'during tools');
  const bad: unknown[] = [
    [], 'interrupted', { paused: { at: 1 } }, { interrupted: { ...all.interrupted, during: 'thinking' } }, { interrupted: { ...all.interrupted, by: 'Some One' } },
    { interrupted: { at: 5, by: 'esc' } }, { restarted: { at: -1, by: 'stop' } }, { next: { by: 'user', delaySec: -1 } }, { next: { by: 'user' } },
    { corrected: false }, { corrected: 'yes' }, { redelegated: { to: 'x'.repeat(65), at: 7 } }, { redelegated: { to: 'tr_later' } },
    { next: { ...all.next, note: 'x' } }, { interrupted: { ...all.interrupted, by: 'teleport' } }, { restarted: { at: 6, by: 'stop' } },
    { next: { by: 'chat', delaySec: 1 } },
  ];
  for (const b of bad) assert.ok(errs({ ...ok, turns: [{ ...turn, interventions: b }] }).length, JSON.stringify(b).slice(0, 80));
});

test('19. the timings', () => {
  const s = { rttMedianMs: 41.5, clockOffsetMs: -12.25 };
  const q = { rttMs: 40.75, clockOffsetMs: -3.5, queueMs: 0, upstreamMs: 812.3 };
  const r = validateBatch({ ...ok, sessions: [{ ...session, ...s }], requests: [{ ...request, ...q }] });
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual([r.sessions[0]!.rttMedianMs, r.sessions[0]!.clockOffsetMs], [41.5, -12.25]);
  assert.deepEqual([r.requests[0]!.rttMs, r.requests[0]!.clockOffsetMs, r.requests[0]!.queueMs, r.requests[0]!.upstreamMs], [40.75, -3.5, 0, 812.3]);
  for (const [k, v] of [['rttMedianMs', -1], ['rttMedianMs', '41'], ['clockOffsetMs', 1e11], ['clockOffsetMs', -1e11], ['clockOffsetMs', true]] as const) {
    assert.ok(errs({ ...ok, sessions: [{ ...session, [k]: v }] }).length, `session ${k} ${v}`);
  }
  assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, rttMs: -0.5 }] })), 'a request\'s round trip measured negative is kept as measured');
  for (const [k, v] of [['rttMs', -1e11], ['queueMs', -1], ['upstreamMs', 1e11], ['upstreamMs', '812'], ['clockOffsetMs', {}], ['rttMs', []]] as const) {
    assert.ok(errs({ ...ok, requests: [{ ...request, [k]: v }] }).length, `request ${k} ${v}`);
  }
});

test('20. a turn\'s workspace', () => {
  const w = {
    startHead: 'a'.repeat(40), endHead: 'b'.repeat(40), startTree: 'c'.repeat(64), endTree: 'd'.repeat(64), filesChanged: 3, linesAdded: 120,
    linesRemoved: 7, changedLines: 127, survivedLines: 100, reverted: false, survivalBasis: 'merged',
  };
  const r = validateBatch({ ...ok, turns: [{ ...turn, ...w }] });
  assert.ok(!('errors' in r), JSON.stringify(r));
  for (const [k, v] of Object.entries(w)) assert.equal((r.turns[0] as Record<string, unknown>)[k], v, k);
  for (const basis of ['session_end', 'merged', 'deleted']) assert.ok(!('errors' in validateBatch({ ...ok, turns: [{ ...turn, survivalBasis: basis }] })), basis);
  const bad: Array<[string, unknown]> = [
    ['startHead', 'abc'], ['endHead', 'A'.repeat(40)], ['startTree', 'c'.repeat(63)], ['endTree', 7], ['filesChanged', -1], ['linesAdded', 1.5],
    ['linesRemoved', '7'], ['changedLines', -3], ['survivedLines', true], ['reverted', 'no'], ['survivalBasis', 'rebased'],
  ];
  for (const [k, v] of bad) assert.ok(errs({ ...ok, turns: [{ ...turn, [k]: v }] }).length, `${k} ${String(v)}`);
});

test('18 again. the interventions\' closed lists', () => {
  const lists: Array<[string, (by: string) => unknown, string[]]> = [
    ['interrupted', (by) => ({ interrupted: { at: 1, by, during: 'answer' } }), ['esc', 'ctrl_c', 'cli', 'stop', 'remove', 'quit', 'sleep']],
    ['restarted', (by) => ({ restarted: { at: 1, by } }), ['restart', 'replace']],
    ['next', (by) => ({ next: { by, delaySec: 0 } }), ['user', 'orchestrator', 'agent', 'relay', 'tars', 'unknown']],
  ];
  for (const [name, make, values] of lists) {
    for (const by of values) assert.ok(!('errors' in validateBatch({ ...ok, turns: [{ ...turn, interventions: make(by) }] })), `${name} ${by}`);
  }
});

test('22. lostDemandOmitted: a count', () => {
  for (const n of [0, 1, 250]) assert.ok(!('errors' in validateBatch(withSession({ lostDemandOmitted: n }))), String(n));
  for (const n of [-1, 1.5, '3', true]) assert.ok(errs(withSession({ lostDemandOmitted: n })).length, String(n));
});

test('21. a session\'s consent', () => {
  for (const training of [true, false]) {
    const r = validateBatch(withSession({ consent: { training } }));
    assert.ok(!('errors' in r), JSON.stringify(r));
    assert.deepEqual(r.sessions[0]!.consent, { training });
  }
  for (const c of [true, {}, { training: 'yes' }, { training: 1 }, { training: true, resale: true }, []]) {
    assert.ok(errs(withSession({ consent: c })).length, JSON.stringify(c));
  }
});

test('23. a session\'s context and compactions', () => {
  const compactions = [
    { at: 10, kind: 'compact', before: 180000, after: 40000, requestId: 'r-1', source: 'harness' },
    { at: 20, kind: 'truncate', source: 'wire' },
  ];
  const good = { contextWindowGiven: 200000, outputCapGiven: 32000, autoCompaction: 'on', compactions };
  const r = validateBatch(withSession(good));
  assert.ok(!('errors' in r), JSON.stringify(r));
  for (const [k, v] of Object.entries(good)) assert.deepEqual((r.sessions[0] as Record<string, unknown>)[k], v, k);
  assert.ok(!('errors' in validateBatch(withSession({ compactions: [], autoCompaction: 'off', contextWindowGiven: 1024, outputCapGiven: 1 }))), 'at the bounds, no compaction');
  const bad: Array<Record<string, unknown>> = [
    { contextWindowGiven: 1023 }, { contextWindowGiven: 10_000_001 }, { contextWindowGiven: 2.5 }, { outputCapGiven: 0 }, { outputCapGiven: 10_000_001 },
    { autoCompaction: true }, { autoCompaction: 'auto' }, { compactions: {} }, { compactions: [{ at: 1, kind: 'squash', source: 'wire' }] },
    { compactions: [{ at: 1, kind: 'compact' }] }, { compactions: [{ at: 1, kind: 'compact', source: 'log' }] },
    { compactions: [{ at: 1, kind: 'compact', source: 'wire', before: -1 }] }, { compactions: [{ at: 1, kind: 'compact', source: 'wire', note: 'x' }] },
    { compactions: [{ at: 1, kind: 'compact', source: 'wire', requestId: 'a b' }] }, { compactions: Array.from({ length: 1001 }, (_, i) => ({ at: i, kind: 'compact', source: 'wire' })) },
  ];
  for (const b of bad) assert.ok(errs(withSession(b)).length, JSON.stringify(b).slice(0, 80));
});

test('24. a request\'s contextReset', () => {
  for (const kind of ['compact', 'summarize', 'truncate', 'new']) {
    assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, contextReset: { kind } }] })), kind);
  }
  const r = validateBatch({ ...ok, requests: [{ ...request, contextReset: { kind: 'compact', droppedTokens: 140000 } }] });
  assert.ok(!('errors' in r) && (r.requests[0]!.contextReset as { droppedTokens: number }).droppedTokens === 140000);
  for (const c of [{ kind: 'reset' }, { droppedTokens: 5 }, { kind: 'new', droppedTokens: 0 }, { kind: 'new', why: 'x' }, 'new']) {
    assert.ok(errs({ ...ok, requests: [{ ...request, contextReset: c }] }).length, JSON.stringify(c));
  }
});

test('25. a request\'s gap', () => {
  const gap = { ms: 5000, toolMs: 3000, inputWaitMs: 1500, inputBy: 'user', heldMs: 0, harnessMs: 500 };
  const r = validateBatch({ ...ok, requests: [{ ...request, gap }] });
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.requests[0]!.gap, gap);
  assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, gap: { ms: 10, toolMs: null, inputWaitMs: null, heldMs: 0, harnessMs: null } }] })), 'nulls, no inputBy');
  assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, gap: { ...gap, ms: 1 } }] })), 'a sum over ms is the client\'s to judge');
  for (const by of ['user', 'orchestrator', 'agent', 'relay', 'tars', 'unknown']) {
    assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, gap: { ...gap, inputBy: by } }] })), by);
  }
  const bad: unknown[] = [
    { ...gap, ms: -1 }, { ...gap, ms: undefined }, { ...gap, heldMs: 1.5 }, { ...gap, heldMs: undefined }, { ...gap, toolMs: -1 },
    { ...gap, inputWaitMs: '1500' }, { ...gap, harnessMs: 2.5 }, { ...gap, inputBy: 'chat' }, { ...gap, note: 'x' }, [],
  ];
  for (const g of bad) assert.ok(errs({ ...ok, requests: [{ ...request, gap: g }] }).length, JSON.stringify(g));
});

test('26. a request\'s toolCalls', () => {
  const call = { toolCallId: 'call_3f9a8b7c6d5e4f3a2b1c0d9e', exit: 0, ms: 1200, denied: false, timedOut: false, failed: false, truncated: true, truncatedBytes: 4096 };
  const r = validateBatch({ ...ok, requests: [{ ...request, toolCalls: [call, { ...call, exit: null, ms: null, truncated: false, truncatedBytes: undefined }], toolCallsOmitted: 3 }] });
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual((r.requests[0]!.toolCalls as unknown[])[0], call);
  assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, toolCalls: [{ ...call, exit: -1073741819, toolCallId: 'x'.repeat(128) }] }] })), 'a negative exit, an id at the bound');
  assert.ok(!('errors' in validateBatch({ ...ok, requests: [{ ...request, toolCalls: Array.from({ length: 64 }, () => call) }] })), '64 calls');
  const badCalls: unknown[] = [
    Array.from({ length: 65 }, () => call), [{ ...call, denied: undefined }], [{ ...call, truncated: 'no' }], [{ ...call, toolCallId: 'x'.repeat(129) }],
    [{ ...call, toolCallId: undefined }], [{ ...call, ms: -1 }], [{ ...call, exit: 1.5 }], [{ ...call, truncatedBytes: 0 }], [{ ...call, name: 'shell' }], {},
  ];
  for (const t of badCalls) assert.ok(errs({ ...ok, requests: [{ ...request, toolCalls: t }] }).length, JSON.stringify(t).slice(0, 80));
  for (const n of [0, -1, 1.5]) assert.ok(errs({ ...ok, requests: [{ ...request, toolCallsOmitted: n }] }).length, String(n));
});

test('27. compactionsOmitted: a count', () => {
  for (const n of [1, 200, 1_000_000]) assert.ok(!('errors' in validateBatch(withSession({ compactionsOmitted: n }))), String(n));
  for (const n of [0, -1, 1.5, '3', true]) assert.ok(errs(withSession({ compactionsOmitted: n })).length, String(n));
});

test('30. outcome: what the stack sends is taken whole, a named key is held to its type, an unnamed one kept', () => {
  const H = 'c'.repeat(64);
  // As the trace stack writes it (trace-store.ts TraceOutcome, gate-verdicts.ts, #705's outcome.load), with keys the
  // contract does not name at every depth.
  const outcome = {
    task: { id: 'task-1', status: 'done', ref: 't-0a1b2c3d', queuedAt: 1, alsoIn: ['s-2'] },
    tasks: [{ id: 'task-1', status: 'done' }, { id: 'task-0', status: 'failed', source: 'kanban' }], tasksOmitted: 3,
    tests: { status: 'passed', passed: 12, failed: 0, skipped: 1, cmdHash: H, ms: 4200, at: 1764600000000 },
    gates: [{ kind: 'qa', verdict: 'merge', at: 1764600000000, pr: 700, head: 'f804e9666', turns: [[0, 3], [5, 5]], by: 'agent-q',
      byName: 'QA', byRole: 'qa', testCommand: 'npm test', testCmdHash: H, passed: 85, failed: 0, skipped: 0, report: 'reports/x.md', extra: 1 }],
    gatesOmitted: 2,
    load: { proposalId: 'w-1', taskId: 'task.fix-parser', tag: 'load:run-1', runId: 'run-1', n: 4, split: 'train', trainOk: true,
      startContext: { sha256: H, files: [{ path: '~/.claude/CLAUDE.md', sha256: H }, { path: '~/AGENTS.md', sha256: null }] },
      diffStat: { files: 2, insertions: 10, deletions: 3 },
      test: { result: 'failed', exitCode: 1, durationMs: 9000, slotWaitMs: 200, atCap: true, unnamed: 'kept' } },
    branch: 'feat/x', head: 'abc123', pr: { number: 12, state: 'merged', at: 1764600000000 },
    heldRequests: 2, requestErrors: 0, abandonedWhileHeld: 1, somethingNew: { deep: [1, 'two'] },
  };
  const r = validateBatch(withSession({ outcome }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.sessions[0]!.outcome, outcome, 'taken whole, every unnamed key kept');
  assert.ok(!('errors' in validateBatch(withSession({ outcome: { load: { test: { result: 'not_run', reason: 'heavy_slot', exitCode: null } } } }))));
  const bad: Record<string, unknown>[] = [
    { tests: { passed: 1 } }, { tests: { status: 'ok' } }, { tests: { status: 'passed', passed: '3' } }, { tests: { status: 'passed', cmdHash: 'abc' } },
    { tests: 'passed' }, { gates: { kind: 'qa' } }, { gates: [{ kind: 'qa', turns: [[1, '2']] }] }, { gates: [{ verdict: 1 }] },
    { gates: [{ testCmdHash: 'x'.repeat(64) }] }, { gatesOmitted: '2' }, { task: { id: 7 } }, { tasks: [{ status: 1 }] }, { tasksOmitted: 1.5 },
    { load: { n: '3' } }, { load: { trainOk: 'yes' } }, { load: { startContext: { files: [{ path: '~/a', sha256: 5 }] } } },
    { load: { diffStat: { files: '2' } } }, { load: { test: { atCap: 'true' } } }, { pr: { number: '12' } }, { branch: 3 }, { head: ['x'] },
  ];
  for (const o of bad) assert.ok(errs(withSession({ outcome: o })).length, JSON.stringify(o));
});

test('32. a gate report that is an absolute path or climbs with .. is stored masked, and so is a climbing startContext path', () => {
  const keptReports = ['reports/audit-723.md', 'reports\\qa\\x.md', '~/reports/a.md', 'MERGE: the four questions hold', '',
    'NO-MERGE, see file:///Users/someone/r.md for why'];
  const maskedReports: [string, string][] = [
    ['/Users/someone/Documents/reports/audit-723.md', '<path>/audit-723.md'], ['\\\\server\\share\\r.md', '<path>/r.md'],
    ['C:\\Users\\someone\\reports\\r.md', '<path>/r.md'], ['d:/reports/r.md', '<path>/r.md'],
    ['reports/../../someone/secret.md', '<path>/secret.md'], ['..\\outside\\r.md', '<path>/r.md'], ['~/../someone/r.md', '<path>/r.md'],
    // #723's second read, I-1: a file: URL is a path too, the owner's home in it; a sentence that mentions one stays.
    ['file:///Users/someone/reports/r.md', '<path>/r.md'], ['FILE://server/share/r.md', '<path>/r.md'],
  ];
  const gates = [...keptReports, ...maskedReports.map(([r]) => r)].map((report) => ({ kind: 'audit', verdict: 'merge', report, other: 1 }));
  const paths: [string, string][] = [['~/.qwen/QWEN.md', '~/.qwen/QWEN.md'], ['~/../someone/.claude/CLAUDE.md', '<path>/CLAUDE.md'],
    ['$CODEX_HOME/../../x/AGENTS.md', '<path>/AGENTS.md']];
  const files = paths.map(([path]) => ({ path, sha256: null }));
  const r = validateBatch(withSession({ outcome: { gates, load: { startContext: { sha256: 'a'.repeat(64), files } } } }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  const out = r.sessions[0]!.outcome as { gates: { report: string; other: number }[]; load: { startContext: { files: { path: string }[] } } };
  assert.deepEqual(out.gates.map((g) => g.report), [...keptReports, ...maskedReports.map(([, m]) => m)]);
  assert.ok(out.gates.every((g) => g.other === 1), 'nothing else touched');
  assert.deepEqual(out.load.startContext.files.map((f) => f.path), paths.map(([, m]) => m));
});

test('31. a startContext path off its forms is stored as <path>/<its file name>, never refused', () => {
  const kept = ['~/.qwen/QWEN.md', '$CODEX_HOME/AGENTS.md', '$XDG_CONFIG_HOME/opencode/AGENTS.md', '$PI_CODING_AGENT_DIR/AGENTS.md',
    '<path>/CLAUDE.md', '~\\.qwen\\QWEN.md', '$CODEX_HOME\\AGENTS.md'];
  const masked: [string, string][] = [
    ['/Users/someone/.claude/CLAUDE.md', '<path>/CLAUDE.md'], ['C:\\Users\\someone\\AGENTS.md', '<path>/AGENTS.md'],
    ['CLAUDE.md', '<path>/CLAUDE.md'], ['$codex_home/AGENTS.md', '<path>/AGENTS.md'], ['~someone/x.md', '<path>/x.md'],
    ['home/someone/notes/', '<path>/'], ['', '<path>/'],
  ];
  const files = [...kept, ...masked.map(([p]) => p)].map((path) => ({ path, sha256: null }));
  const r = validateBatch(withSession({ outcome: { load: { startContext: { sha256: 'a'.repeat(64), files }, taskId: 'k-1' }, other: 1 } }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  const out = r.sessions[0]!.outcome as { load: { startContext: { files: { path: string }[] }; taskId: string }; other: number };
  assert.deepEqual(out.load.startContext.files.map((f) => f.path), [...kept, ...masked.map(([, m]) => m)]);
  assert.deepEqual([out.load.taskId, out.other], ['k-1', 1], 'nothing else touched');
});

test('29. the endpoint class: a provider off the list is other, a host off the list is nothing, a wrong type refuses', () => {
  const sent = (s: Record<string, unknown>) => {
    const r = validateBatch(withSession(s));
    assert.ok(!('errors' in r), JSON.stringify(r));
    const out = r.sessions[0]! as Record<string, unknown>;
    return [out.endpointProvider, out.endpointHost];
  };
  for (const p of ['openai', 'anthropic', 'openrouter', 'google', 'deepseek', 'local', 'other']) assert.deepEqual(sent({ endpointProvider: p }), [p, undefined], p);
  for (const p of ['acme-cloud', 'OpenAI', '', 'x'.repeat(5000)]) assert.equal(sent({ endpointProvider: p })[0], 'other', p.slice(0, 20));
  for (const [h, kept] of [['api.openai.com', 'api.openai.com'], ['API.Anthropic.com', 'api.anthropic.com'], ['openrouter.ai', 'openrouter.ai'],
    ['generativelanguage.googleapis.com', 'generativelanguage.googleapis.com'], ['api.deepseek.com', 'api.deepseek.com']]) {
    assert.deepEqual(sent({ endpointHost: h }), [undefined, kept], h);
  }
  for (const h of ['localhost', '192.0.2.10', 'gpu-box.lan', 'llm.internal.example.com', 'api.openai.com:443', 'api.openai.com/v1',
    'user@api.openai.com', 'https://api.openai.com', 'evil-api.openai.com', 'api.openai.com.example.com', '',
    // #722's Audit, I-1: a trailing dot (the same host to DNS, another string here), and a look-alike with a Cyrillic o.
    'api.openai.com.', `api.${String.fromCodePoint(0x43e)}penai.com`]) {
    assert.equal(sent({ endpointHost: h })[1], null, h);
  }
  assert.deepEqual(sent({}), [undefined, undefined], 'neither sent: neither set');
  for (const bad of [{ endpointProvider: 7 }, { endpointProvider: { name: 'openai' } }, { endpointProvider: true },
    { endpointHost: 443 }, { endpointHost: ['api.openai.com'] }, { endpointHost: false }]) {
    assert.ok(errs(withSession(bad)).length, JSON.stringify(bad));
  }
});

test('29 again. a session\'s endpointName is an unknown key: refused, whatever its value', () => {
  for (const endpointName of ['Lab', '', null]) {
    assert.ok(errs(withSession({ endpointName })).length, JSON.stringify(endpointName));
  }
});

test('28. start: a load window\'s session, with its proposal and its task', () => {
  const load = { trigger: 'load', via: 'tars', loadProposalId: 'w-0001', loadTaskId: 'task.fix-parser:3' };
  const r = validateBatch(withSession({ start: load }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.sessions[0]!.start, load);
  assert.ok(!('errors' in validateBatch(withSession({ start: { ...load, loadProposalId: 'p'.repeat(128), loadTaskId: 't'.repeat(128) } }))), 'at the bounds');
  const bad: unknown[] = [
    { trigger: 'load' }, { trigger: 'load', loadProposalId: 'w-1' }, { trigger: 'load', loadTaskId: 'k-1' },
    { ...load, trigger: 'owner' }, { trigger: 'task', loadProposalId: 'w-1' }, { trigger: 'unknown', loadTaskId: 'k-1' },
    { ...load, loadProposalId: '' }, { ...load, loadProposalId: 'p'.repeat(129) }, { ...load, loadProposalId: 'w 1' }, { ...load, loadProposalId: 'w/1' },
    { ...load, loadTaskId: '' }, { ...load, loadTaskId: 't'.repeat(129) }, { ...load, loadTaskId: 'fix the parser' }, { ...load, loadTaskId: 7 },
    { ...load, loadProposalId: null }, { ...load, loadTaskId: null },
  ];
  for (const s of bad) assert.ok(errs(withSession({ start: s })).length, JSON.stringify(s).slice(0, 80));
});

test('28 again. start: a load session\'s first instruction, with trigger load only, optional; no start context', () => {
  const H = 'b'.repeat(64);
  const load = { trigger: 'load', loadProposalId: 'w-1', loadTaskId: 'k-1' };
  const full = { ...load, firstInstructionSha256: H };
  const r = validateBatch(withSession({ start: full }));
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.deepEqual(r.sessions[0]!.start, full, 'kept as sent');
  assert.ok(!('errors' in validateBatch(withSession({ start: load }))), 'optional: a launch Tars did not see');
  const bad: unknown[] = [
    { trigger: 'owner', firstInstructionSha256: H }, { trigger: 'task', firstInstructionSha256: H },
    { ...load, firstInstructionSha256: 'B'.repeat(64) }, { ...load, firstInstructionSha256: H.slice(1) }, { ...load, firstInstructionSha256: `${H}0` },
    { ...load, firstInstructionSha256: 7 }, { ...load, firstInstructionSha256: '' },
    // The start context goes in outcome.load (#705), never in start.
    { ...full, startContext: { sha256: H, files: [] } },
  ];
  for (const s of bad) assert.ok(errs(withSession({ start: s })).length, JSON.stringify(s).slice(0, 80));
});

test('16. a turn\'s taskRef', () => {
  const r = validateBatch({ ...ok, turns: [{ ...turn, taskRef: 't-0a1b2c3d' }] });
  assert.ok(!('errors' in r), JSON.stringify(r));
  assert.equal(r.turns[0]!.taskRef, 't-0a1b2c3d');
  for (const taskRef of ['ref-1', 't-0a1b2c3', 't-0a1b2c3d4', 7]) assert.ok(errs({ ...ok, turns: [{ ...turn, taskRef }] }).length, String(taskRef));
});

test('33. a session\'s mixed and unknownTurns are required: refused absent or null, with the field named', () => {
  for (const field of ['mixed', 'unknownTurns']) {
    const absent: Record<string, unknown> = { ...session };
    delete absent[field];
    assert.deepEqual(errs({ ...ok, sessions: [absent] }), [`sessions[0].${field}: required`], `${field} absent`);
    assert.deepEqual(errs({ ...ok, sessions: [{ ...session, [field]: null }] }), [`sessions[0].${field}: required`], `${field} null`);
  }
  for (const [mixed, unknownTurns] of [[false, 0], [true, 3]] as const) {
    const r = validateBatch({ ...ok, sessions: [{ ...session, mixed, unknownTurns }] });
    assert.ok(!('errors' in r), JSON.stringify(r));
    assert.deepEqual([r.sessions[0]!.mixed, r.sessions[0]!.unknownTurns], [mixed, unknownTurns]);
  }
});
