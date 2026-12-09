# Trace back-office: HTTP API, v1

The back-office is a small server anyone can host. A Tars install whose user opted in uploads its
agent traces to it, and readers the operator trusts read them back with a token the operator issued.
Nothing here names or assumes one reader: every field a reader may need to join traces with its own
records (an upstream request id, the session and agent ids) is a generic, optional field.

- Base URL: the instance's own, for example `https://traces.example.com`. Every path below starts
  with `/v1`.
- Bodies are JSON (`Content-Type: application/json`) unless said otherwise, UTF-8.
- A request body may be compressed with `Content-Encoding: gzip` or `Content-Encoding: zstd`.
- Times are integers, milliseconds since the Unix epoch, UTC.
- Hashes are SHA-256, 64 lowercase hex characters.
- Ids sent by an install (`sessionId`, `turnId`, `requestId`, `batchId`) match
  `^[A-Za-z0-9._:-]{1,128}$`.

## 1. Authentication

| Who | Credential | Opens |
|---|---|---|
| An install | `Authorization: Bearer tbi_...`, returned once by `POST /v1/installs` | `/v1/installs/me`, `/v1/sessions/*`, `/v1/blobs/*`, `/v1/batches/*`, and that install's data only |
| A reader | `Authorization: Bearer tbr_...`, issued by the operator in the back-office pages, shown once | `/v1/read/*`, read only |
| A proposer | `Authorization: Bearer tbp_...`, issued by the operator in the back-office pages, shown once | `/v1/propose/*` only: load window proposals (§ 9) |
| The operator | the back-office login (and Cloudflare Access in front, when configured) | `/admin/*` |
| Anyone | no token | `POST /v1/installs` (registration, § 3) and `GET /v1/health` |

`GET /v1/health` answers `200 {"ok": true}`, or `503 {"ok": false}` when the database does not answer, and nothing
else: no version, no count, no install, no host. It is limited per source address (below), since it reaches the
database without a token. A reader learns the back-office's version and schema from `GET /v1/read/me` (§ 6.8).

- A token opens only its own prefix. An install token on `/v1/read/*`, a reader token on any
  write, and a proposer token anywhere but `/v1/propose/*` (or any other token there) get `401`.
- The server keeps only the SHA-256 of each token. A lost token cannot be shown again: the install
  registers anew, or the operator issues a new reader token.
- Revoked or unknown tokens get `401 {"error":"unauthorized"}`. A blocked install gets
  `403 {"error":"install_blocked"}`.

## 2. Errors and limits

Every error is `{"error": "<code>", "message"?: "<text>", ...}` with these statuses:

| Status | Code | When |
|---|---|---|
| 400 | `bad_request`, `bad_json`, `bad_encoding`, `bad_id`, `bad_hash` | Malformed request |
| 401 | `unauthorized` | No token, an unknown or revoked one, or the wrong kind |
| 403 | `install_blocked`, `registration_closed` | The operator blocked the install, or registration is closed (it is, on a fresh deploy, until the operator opens it) |
| 404 | `not_found` | |
| 409 | `batch_conflict`, `proposal_conflict`, `proposal_state`, `report_exists` | A `batchId` already applied with a different body; a `proposalId` used with another body; a proposal state change § 9.3 does not allow; a window's report already stored, another sent (§ 9.6) |
| 413 | `too_large` | Body over the limit, before or after decompression |
| 422 | `hash_mismatch`, `unknown_session`, `invalid_batch`, `invalid_proposal`, `invalid_answer` | The content does not match its hash, a row names a session the install never sent, or a field fails validation (`details` lists them) |
| 429 | `rate_limited`, `quota_exceeded`, `too_many_open` | Too many requests (`Retry-After` in seconds), the install's stored bytes are at its quota, or the install has 20 open proposals (§ 9) |
| 503 | `unavailable` | The server is shutting down (`Retry-After`) |
| 507 | `disk_full` | The server is below its free-disk floor and takes no write, registrations included (`Retry-After`). Reads go on |

Default limits, each set by the operator (`GET /v1/installs/me` returns the ones that apply):

| Limit | Default |
|---|---|
| Requests per install | 120 per minute, bursts of 60 |
| Batch body | 8 MiB on the wire, 64 MiB decompressed |
| Blob | 16 MiB on the wire, 64 MiB decompressed |
| Stored bytes per install | 2 GiB (its blobs as stored, plus the batch bodies kept 30 days for replays) |
| Registrations | closed by default; once opened, 10 per hour per source address, 500 per hour in all |
| Free disk | writes stop under 5 GiB free on the blob disk (`507`) |

Limits the operator does not set, held in the code:

| Limit | Value |
|---|---|
| Requests per reader token, and per proposer token | 600 per minute, bursts of 200 (`GET /v1/read/me` tells a reader its own) |
| A page of § 6's feeds | 500 rows at most (`limit`), 1,000 for the request feed (§ 6.7) |
| `GET /v1/health`, per source address | 60 per minute, bursts of 20 |

A client retries `429`, `503` and `507` after `Retry-After`, and retries network errors and other `5xx`
with backoff. Every write below is idempotent, so a retry never duplicates anything.

## 3. Register

### `POST /v1/installs` (no token)

```json
{ "client": { "name": "tars", "version": "2.0.7", "platform": "darwin" }, "consent": { "training": false } }
```

`consent` is optional: the install's training consent as it registers (§ 3, consent). Anything but
`{training: boolean}` is a `400`.

`201`:

```json
{ "installId": "6f1c...-uuid", "token": "tbi_...", "limits": { ... }, "retentionDays": 90 }
```

- The token is returned once. Tars keeps it in `~/.tars-private`.
- This is the only write without a token. It is limited per source address and in all, and
  stays closed until the operator opens it (`403 registration_closed`): a fresh deploy takes no
  install. An install that has uploaded nothing 7 days
  after registering is removed.

### `GET /v1/installs/me`

```json
{
  "installId": "...", "createdAt": 1763500000000, "lastSeenAt": 1763590000000,
  "usage": { "storedBytes": 1048576, "sessions": 12, "requests": 340, "blobs": 512 },
  "limits": { "ratePerMinute": 120, "burst": 60, "maxBatchBytes": 8388608, "maxBatchDecodedBytes": 67108864,
              "maxBlobBytes": 16777216, "maxBlobDecodedBytes": 67108864, "maxStoredBytes": 2147483648 },
  "retentionDays": 90
}
```

### `PUT /v1/installs/me/consent`

The install's current training consent, `{ "training": true | false }` and nothing else (`400` otherwise). Send it
whenever the user changes it, and again until it is answered: setting the same value twice is harmless.

`200 {"training": false, "at": 1763600000000}`.

- The value is kept on the install, and shows as `installConsent` on every read of its sessions (§ 6.2).
- Each call adds one change to the readers' consent feed (§ 6.6), so a reader learns of a change even when the
  install sends nothing after it. The value given at registration is a change too.
- Only the install's own token sets it.

### `DELETE /v1/installs/me`

Deletes everything the install sent (sessions, turns, requests, message metadata, its references to
blobs, and the blobs no other install references), revokes its token, and tells the readers (§ 6.4).
It answers only once the deletion is committed:

```json
{ "deleted": { "sessions": 12, "turns": 40, "requests": 340, "blobs": 512, "storedBytes": 1048576 },
  "deletedAt": 1763600000000, "receipt": "del_..." }
```

The `receipt` is kept in the operator's deletion log with the counts and the time, and never with
the content. Calling again with the same token gets `401`: the token went with the data.

### `DELETE /v1/sessions/{sessionId}`

Deletes one session the install sent: its session, turns and requests, the install's references to
the blobs its requests named that no other request of the install names (with their message
metadata), and the blobs no install references any more. Readers are told (§ 6.4, `install_deleted`
with the `sessionId`). Tars sends it for a session it sent and then deleted, by its user or by its own
retention. It answers once the deletion is committed:

```json
{ "deleted": { "sessions": 1, "turns": 3, "requests": 12, "blobs": 20, "storedBytes": 81920 },
  "deletedAt": 1763600000000, "receipt": "del_..." }
```

- Idempotent: a session the install does not hold (never sent, already deleted, or another
  install's) answers `200` with zero counts and no `receipt`, and tells readers nothing. The answer
  is the same either way, so an install learns nothing of another's sessions.
- A batch's record (its id, its body's hash and counts, no content) is let go by the 30-day sweep,
  as every batch's is.
- `400 bad_id` for an id outside the pattern above.

## 4. Blobs: content, stored once

A blob is the exact bytes whose SHA-256 is its hash. For Tars: one message, as the canonical JSON the
client hashed, or one set of tool schemas. The server stores each blob once, and keeps a record of
which installs sent it.

### `POST /v1/blobs/missing`

```json
{ "hashes": ["<sha256>", "..."] }
```

At most 1,000 hashes. `200 {"missing": ["<sha256>", ...]}`: the ones this install has not sent yet.
The answer concerns this install only. Whether another install sent the same content is never
revealed.

### `PUT /v1/blobs/{hash}`

- Body: the blob's bytes, `Content-Type: application/octet-stream`, optionally compressed with
  `Content-Encoding: zstd` (preferred) or `gzip`.
- The server decompresses the body and checks that its SHA-256 equals `{hash}`. If it does not, it
  answers `422 hash_mismatch` and stores nothing.
- `201 {"stored": true, "size": 1234}` when this install had not sent it, `200 {"stored": false}`
  when it had. Sending a blob twice is harmless.
- It counts towards the install's stored bytes at its stored (compressed) size.

## 5. Batches: the metadata

### `PUT /v1/batches/{batchId}`

`batchId` is chosen by the client, unique per batch (a ULID is fine). The body:

```json
{
  "schema": 1,
  "sessions": [ Session, ... ],
  "turns": [ Turn, ... ],
  "requests": [ Request, ... ],
  "messages": [ Message, ... ]
}
```

Every array may be empty or absent. The batch is applied in one transaction, all or nothing.

- **Idempotent:** the same `batchId` with the same body (same SHA-256 once decompressed) answers
  `200` with `"replayed": true` and changes nothing. The same `batchId` with a different body is
  `409 batch_conflict`.
- **Rows are upserts** on their ids, scoped to the install. A session sent again replaces its
  earlier row (counters grow, `endedAt` arrives), and so do turns and requests. Uploads can resume
  from any batch, in any order, with one constraint: a turn or request must name a session the
  install has sent, in this batch or an earlier one (`422 unknown_session`).
- **Blobs may come before or after** the batch that names them. The answer lists the hashes the batch
  names that this install has not sent yet, so the client can send them:

```json
{ "batchId": "01J...", "replayed": false,
  "applied": { "sessions": 1, "turns": 3, "requests": 9, "messages": 21 },
  "missingBlobs": ["<sha256>", "..."] }
```

Recommended client loop: collect the hashes of the new rows, `POST /v1/blobs/missing`, `PUT` each
missing blob, then `PUT` the batch, and send any `missingBlobs` it reports.

### Session

| Field | Type | Req. | Meaning |
|---|---|---|---|
| `sessionId` | id | yes | The trace session id. When the client sent it upstream as a session header, the same value |
| `agentId` | id | no | The agent's id, as the client sent it upstream, if it did |
| `projectKey` | hex ≤ 64 | no | An opaque key of the project, never its path (§ 7) |
| `harness` | string ≤ 40 | yes | The agent CLI: `codex`, `pi`, `qwen-code`, `opencode`, ... |
| `harnessVersion` | string ≤ 40 | no | |
| `nativeSessionId` | string ≤ 128 | no | The CLI's own session id |
| `endpointKey` | string ≤ 64 | no | An opaque key of the model endpoint the session used |
| `endpointProvider` | string | no | Who serves the model, comparable across installs (`endpointKey` is per install): `openai`, `anthropic`, `openrouter`, `google`, `deepseek`, `local` or `other`. Any other string is stored as `other`, never refused. Kept when absent |
| `endpointHost` | string | no | The endpoint's host, only when it is a public API host: `api.openai.com`, `api.anthropic.com`, `openrouter.ai`, `generativelanguage.googleapis.com` or `api.deepseek.com`, compared lowercase and whole (no port, no path, no user). Any other host is stored as nothing (`null`), never refused: a private or LAN host is never stored. Kept when absent |
| `model` | string ≤ 200 | yes | The model id as requested |
| `startedAt` | ms | yes | |
| `endedAt` | ms | no | Absent while the session is open |
| `finalStatus` | `open` `done` `failed` `abandoned` | yes | |
| `turnCount`, `requestCount` | int ≥ 0 | yes | |
| `tokensIn`, `tokensCached`, `tokensOut` | int ≥ 0 | yes | |
| `mixed` | bool | yes | Text written by a model the client does not trace entered the session. Never filled in by the server: a session without it, or with `null`, is refused |
| `unknownTurns` | int ≥ 0 | yes | Turns whose author the client could not attribute. Never filled in by the server, as `mixed` |
| `outcome` | object ≤ 16 KiB | no | How the session ended: its task, its tests, the gates' verdicts, a load window's result (below) |
| `environment` | Environment | no | The machine and the system at the session's start, exact values (below). Sent again without it, a session keeps the one it had |
| `events` | array ≤ 10,000 | no | Power events during the session, `{ "at": ms, "kind": "sleep" \| "wake" \| "battery" \| "ac" }`, no other key. The list as a whole: a session sent with it replaces the list it had, sent without it keeps it |
| `start` | Start | no | What started the session (below). Sent again without it, a session keeps it |
| `lostDemand` | array ≤ 1,000 | no | Tasks that left the agent's queue never to start while the session ran: `{ "kind": "queue_drop", "ref": task ref, "queuedAt": ms, "at": ms, "reason": "cancelled" \| "taken_back" \| "dropped_with_stop" \| "queue_cleared" \| "agent_removed" \| "not_handed_again" }`, all required, no other key. The list as a whole, kept when absent |
| `lostDemandOmitted` | int ≥ 0 | no | How many lost tasks the client left out of `lostDemand`, past its own bound. Kept when absent |
| `maskingVersion` | string ≤ 40 | no | The version of the masking the client applied to the content before upload. Kept when absent |
| `maskCounts` | object | no | What that masking replaced, by type: exactly `SECRET`, `EMAIL`, `IP`, `PERSON`, `HOME` and `PHONE`, each an int ≥ 0, all required, no other key. Kept when absent |
| `consent` | `{ "training": bool }` | no | The training consent the session was recorded under, no other key. Kept when absent |
| `contextWindowGiven` | int 1,024 to 10,000,000 | no | The context window Tars gave the harness at launch. Kept when absent |
| `outputCapGiven` | int 1 to 10,000,000 | no | The output cap Tars gave it. Kept when absent |
| `autoCompaction` | `"on"` \| `"off"` | no | Whether the harness compacts its history on its own; absent when not measured. Kept when absent |
| `compactions` | array ≤ 1,000 | no | One per compaction, by time: `{ "at": ms, "kind": "compact" \| "summarize" \| "truncate", "before"?: int ≥ 0, "after"?: int ≥ 0, "requestId"?: id, "source": "harness" \| "wire" }`, no other key. The list as a whole: sent with it, a session's list is replaced; sent without it, kept |
| `compactionsOmitted` | int ≥ 1 | no | How many compactions the client left out of `compactions`, past the newest it keeps (Tars keeps 200). Kept when absent |
| `rttMedianMs` | ms, a number from 0 to 10^10 | no | The median round trip of the session's requests, from the endpoint's Server-Timing. Kept when absent |
| `clockOffsetMs` | ms, a number from -10^10 to 10^10 | no | The endpoint's clock against the client's, from the lowest round trip. Kept when absent |

A *task ref* is `t-` and 8 lowercase hex characters. Every kind below is one of a closed list, the client's own: anything else refuses the batch.

**Outcome.** The rule, once for every depth: a key named below is held to its type, and a key not named, at any depth,
is kept as sent (an older Tars, and fields to come). A named key of the wrong type refuses the batch; a value of the
right type never does. `null` stands for absent.

| Key | Types |
|---|---|
| `task` | object: `id`, `status` strings; its other keys kept |
| `tasks`, `tasksOmitted` | an array of objects shaped as `task`; an integer |
| `tests` | object: `status`, **required**, one of `passed`, `failed`, `not_run`, `error`; `passed`, `failed`, `skipped`, `ms`, `at` integers; `cmdHash` 64 lowercase hex, the SHA-256 of the test command (the command itself is not sent; the hash is unkeyed, so a common command such as `npm test` can be guessed from it: it serves equality only) |
| `gates`, `gatesOmitted` | an array of gate verdicts: `kind`, `verdict` (`merge` or `no_merge`), `head`, `by`, `byName`, `byRole`, `report` strings; `testCmdHash` 64 lowercase hex, the SHA-256 of the gate's test command, unkeyed like `tests.cmdHash`; `at`, `pr`, `passed`, `failed`, `skipped` integers; `turns` an array of `[from, to]` integer pairs; an integer. A `testCommand` from an older client is not named, so it is kept as sent. A `report` that is an absolute path (/, \, a drive letter or `file:` first) or holds a `..` segment is stored as `<path>/<its last segment>`, never as sent and never refused; a sentence, even one that mentions such a path, is kept |
| `load` | object, on a load window's session (`start.trigger: "load"`, § 9): `proposalId`, `taskId`, `tag` (`load:<runId>`), `runId`, `split` strings; `n` integer (the arrival); `trainOk` boolean; `startContext` `{ sha256: string, files: [{ path: string, sha256: string }] }`, each path under the session's home (`~/...`), under a root's variable (`$CODEX_HOME/...`) or masked (`<path>/...`), / or \ after it: any other path, and one of those forms that holds a `..` segment, is stored as `<path>/<its file name>`, never as sent and never refused; `diffStat` `{ files, insertions, deletions }` integers; `test`, the window's `test_cmd` result: `result` (`passed`, `failed` or `not_run`), `reason` (with `not_run` only: `none`, `heavy_slot`, `stopped`, `worktree_moved`, `no_home`) strings, `exitCode`, `durationMs`, `slotWaitMs` integers, `atCap` boolean (true with `failed` only) |
| `branch`, `head` | strings |
| `pr` | object: `number` integer, `state` string, `at` integer |

The values listed are what Tars sends; the back-office checks the types, not the values (but `tests.status`'s).

**Start.** An object of these keys and no other:

| Key | Type |
|---|---|
| `trigger` | required: `owner`, `task`, `channel`, `restart`, `start`, `wake`, `redelegation`, `load` or `unknown` |
| `loadProposalId` | with `trigger: "load"` only, and then required: the id of the proposal (§ 9) whose window ran this session, `^[A-Za-z0-9._:-]{1,128}$` |
| `loadTaskId` | with `trigger: "load"` only, and then required: the id of the pool's task this session ran, `^[A-Za-z0-9._:-]{1,128}$` |
| `firstInstructionSha256` | with `trigger: "load"` only, and optional there: the SHA-256, 64 lowercase hex, of the UTF-8 bytes of the exact text the session was sent first (the pool task's `preamble`, then two newlines, then its `prompt`; the `prompt` alone when the `preamble` is empty; Tars's own preamble when the task has none), so a reader that knows the pool line can rebuild it byte for byte; absent when Tars did not see the launch. The session's start context is not here: Tars sends it in `outcome.load` |
| `via` | how it came, by kind, never who: `window`, `chat`, `api`, `telegram`, `slack`, `discord`, `hermes`, `relay`, `settings`, `asked` or `tars` |
| `taskRef` | task ref |
| `taskId`, `requesterAgentId` | string ≤ 200 |
| `redelegatedFrom` | string ≤ 64: the session that had this task before |
| `queuedAt`, `handedAt`, `firstRequestAt` | ms |
| `commit` | 40 or 64 lowercase hex |
| `branch` | string ≤ 4,096 characters. The server keeps at most its first 255 bytes, cut at a character's edge: a longer name is cut, never refused (Tars does not bound it, and git hosts refuse refs over 255 bytes) |

A session a load window ran (§ 9) has `trigger: "load"`, with the proposal's id and the pool task's id; no other session
has either id. A reader that keeps its user's own traffic apart leaves out every session whose `start.trigger` is
`load`, and joins the rest of a window's sessions to their proposal by `loadProposalId`. The back-office checks the
two ids' form, not that the proposal exists: the install says which window it ran, and a batch is never refused for a
proposal the reader cannot see.

**Environment.** An object of these keys and no other; a key may be left out. Any other key (a serial number,
a host name, a user name) refuses the batch.

| Key | Type |
|---|---|
| `osName`, `osVersion`, `kernel`, `arch`, `machineModel`, `chip`, `tarsVersion`, `locale`, `timeZone` | string ≤ 200, or null when the client could not read it |
| `tarsArch` | string ≤ 40, the architecture Tars itself runs as, or null |
| `cpuCores` | integer 0 to 4096, or null |
| `ramBytes` | integer ≥ 0, or null |
| `utcOffsetMinutes` | integer -840 to 840, the time zone's offset at the session's start, or null |
| `onBattery` | bool, or null when the system does not say |

### Turn

| Field | Type | Req. | Meaning |
|---|---|---|---|
| `turnId` | id | yes | |
| `sessionId` | id | yes | |
| `index` | int ≥ 0 | yes | Unique per session |
| `startedAt` | ms | yes | |
| `endedAt` | ms | no | |
| `gapBeforeMs` | int ≥ 0 | no | |
| `requestCount`, `toolCallCount`, `toolErrorCount` | int ≥ 0 | yes | |
| `toolMs`, `modelMs` | int ≥ 0 | no | |
| `tokensIn`, `tokensCached`, `tokensOut` | int ≥ 0 | yes | |
| `finalStatus` | string ≤ 20 | no | |
| `finalFinishReason` | string ≤ 40 | no | |
| `author` | string ≤ 40 | no | `user`, `orchestrator`, `chat`, `relay`, `agent`, `tars`, `unknown` |
| `authorDetail` | string ≤ 128 | no | An agent or chat id; never a person's name |
| `taskRef` | task ref | no | The task the turn's instruction came from. Sent again without it, a turn keeps it |
| `interventions` | object | no | What was done to the turn, each key optional, no other: `interrupted {at, by, during: "answer" \| "tools"}`, `restarted {at, by}`, `next {by, delaySec}` (the next instruction's author kind and its delay in seconds, a number ≥ 0), `corrected: true`, `redelegated {to: a session id ≤ 64, at}`. Each `by` is a kind from its closed list: `interrupted`: `esc`, `ctrl_c`, `cli`, `stop`, `remove`, `quit`, `sleep`; `restarted`: `restart`, `replace`; `next`: `user`, `orchestrator`, `agent`, `relay`, `tars`, `unknown`. Kept when absent |
| `startHead`, `endHead` | 40 or 64 lowercase hex | no | The commit the turn started from and ended on, as git names them |
| `startTree`, `endTree` | 40 or 64 lowercase hex | no | The tree hashes at the turn's start and end |
| `filesChanged`, `linesAdded`, `linesRemoved`, `changedLines`, `survivedLines` | int ≥ 0 | no | What the turn changed, and how many of its changed lines survive |
| `reverted` | bool | no | |
| `survivalBasis` | `session_end` \| `merged` \| `deleted` | no | What the survival was measured against. A session uploaded again after a merge or a deleted branch updates these; one sent without them keeps them |

### Request

| Field | Type | Req. | Meaning |
|---|---|---|---|
| `requestId` | id | yes | The client's own id for the call |
| `sessionId`, `turnId` | id | yes | |
| `seq` | int ≥ 0 | yes | Order inside the session |
| `upstreamRequestId` | string ≤ 128 | no | The request id the model endpoint returned (an `X-Request-Id` header, for instance), for readers that join on it |
| `surface` | `openai_chat` `openai_responses` `anthropic_messages` `models` `other` | yes | The wire protocol |
| `modelRequested`, `modelServed` | string ≤ 200 | no | |
| `params` | object ≤ 16 KiB | no | temperature, top_p, max_tokens, tool names, reasoning |
| `toolsHash` | sha256 | no | The blob holding the tool schemas sent |
| `startedAt` | ms | yes | |
| `ttftMs`, `totalMs` | int ≥ 0 | no | |
| `tokensIn`, `tokensCached`, `tokensOut` | int ≥ 0 | no | |
| `status` | int | no | The HTTP status the endpoint answered |
| `error` | string ≤ 2,000 | no | |
| `finishReason` | string ≤ 40 | no | |
| `streamed` | bool | no | |
| `side` | bool | no | `true` for a harness's side request (a title request with no tools, a memory request with another system prompt), `false` for the agent's own loop. Leave it out when the client does not know. A request sent again without it keeps the mark it had |
| `liveSessions` | int 0 to 1,000,000 | no | How many sessions were live on the install when the request was sent. Sent again without it, a request keeps the count it had |
| `cancel` | object | no | A request cut before the endpoint answered: `{ "by", "cause", "at": ms, "deliveredBytes": int }`, all required, no other key, the cause one of its `by`'s: `harness`: `esc`, `ctrl_c`, `cli_interrupt`, `abandoned_while_held`, `unknown`; `tars`: `stop`, `restart`, `sleep`, `remove`, `quit`, `replace`; `proxy`: `hold_ceiling`; `endpoint`: `stream_cut`. Kept when absent |
| `rttMs` | ms, a number from -10^10 to 10^10 | no | The round trip, kept as measured: the endpoint's span can read longer than the client's (clock rates, whole ms), so it may be negative. Absent when the endpoint sends no Server-Timing, never 0. Kept when absent |
| `queueMs`, `upstreamMs` | ms, a number from 0 to 10^10 | no | The endpoint's queue and upstream times from its Server-Timing. Absent when it sends no such header, never 0. Kept when absent |
| `contextReset` | object | no | On the first request after its history was rewritten: `{ "kind": "compact" \| "summarize" \| "truncate" \| "new", "droppedTokens"?: int ≥ 1 }`, no other key. Kept when absent |
| `gap` | object | no | The time before the request, split: `{ "ms": int ≥ 0, "toolMs", "inputWaitMs", "harnessMs": int ≥ 0 or null, "heldMs": int ≥ 0, "inputBy"?: "user" \| "orchestrator" \| "agent" \| "relay" \| "tars" \| "unknown" }`, no other key. `ms` and `heldMs` are required. The parts' sum is not checked here. Kept when absent |
| `toolCalls` | array ≤ 64 | no | The request's tool calls: `{ "toolCallId": string ≤ 128, "exit": int or null, "ms": int ≥ 0 or null, "denied", "timedOut", "failed", "truncated": bool (all four required), "truncatedBytes"?: int ≥ 1 }`, no other key. Kept when absent |
| `toolCallsOmitted` | int ≥ 1 | no | How many tool calls past the 64 sent. Kept when absent |
| `clockOffsetMs` | ms, a number from -10^10 to 10^10 | no | |
| `reqBytes`, `respBytes` | int ≥ 0 | no | |
| `messages` | array ≤ 10,000 | yes | `{ "position": int, "hash": sha256, "direction": "input" \| "output" }`: what the request sent, in order, then what it produced |

### Message

Metadata of a message blob, sent once per hash (sending it again is harmless):

| Field | Type | Req. |
|---|---|---|
| `hash` | sha256 | yes |
| `role` | `system` `user` `assistant` `tool` `developer` | yes |
| `createdAt` | ms | yes |
| `size` | int ≥ 0 (bytes, uncompressed) | yes |
| `toolCallCount` | int ≥ 0 | no |
| `hasThinking` | bool | no |

Limits per batch: 1,000 sessions, 10,000 turns, 10,000 requests, 50,000 messages.

## 6. Reading (reader token)

### 6.1 `GET /v1/read/sessions`

Incremental by cursor: every write that adds or changes a session, or a turn or request of it, gives
the session a new place in a single increasing sequence. A reader that keeps `nextCursor` and calls
again gets every session that is new or grew since, each once per change, oldest change first.

| Query | Meaning |
|---|---|
| `cursor` | Opaque; absent for the start |
| `limit` | 1 to 500, default 100 |
| `harness`, `model` | Exact match |
| `install` | An install id |
| `project` | A `projectKey` |
| `agent` | An `agentId` |
| `from`, `to` | ms, on `startedAt`, `from` included, `to` excluded |

```json
{ "sessions": [ { "install": "...", "sessionId": "...", ...Session fields..., "receivedAt": 1763590000000 } ],
  "nextCursor": "...", "more": false }
```

`nextCursor` is returned even when the page is empty. Keep it: a filtered reader does not rescan.

### 6.2 `GET /v1/read/sessions/{install}/{sessionId}`

`200 {"session": Session, "turns": [Turn], "requests": [Request], "messages": [Message]}`, with
`requests` ordered by `seq`, and `messages` the metadata of every hash the requests name.

Every request read back, here and in § 6.5, carries `side`, always present:

- `true`: a side request;
- `false`: the agent's own loop;
- `null`: the uploading Tars did not say (one before the mark). A reader treats `null` as side,
  so a side request is never passed off as a main one. The server never turns a missing mark into
  `false`.

The fields added after a client may have been built without them are always present when read, with `null` for
"the uploading Tars did not send it":

- every session, here and in § 6.1: `environment`, `events`, `start`, `lostDemand`, `lostDemandOmitted`,
  `maskingVersion`, `maskCounts`, `rttMedianMs`, `clockOffsetMs`, `consent`, `contextWindowGiven`, `outputCapGiven`,
  `autoCompaction`, `compactions`, `compactionsOmitted`, `endpointProvider` and `endpointHost`, each as stored; and `installConsent`, the install's current training consent,
  `{ "training": bool, "at": ms }`, or `null` when it has never set one;
- every request, here and in § 6.5: `liveSessions`, `cancel`, `rttMs`, `clockOffsetMs`, `queueMs`, `upstreamMs`, `contextReset`, `gap`, `toolCalls` and `toolCallsOmitted`;
- every turn, here: `taskRef`, `interventions`, and its workspace (`startHead` to `survivalBasis`).

### 6.3 `GET /v1/read/blobs/{hash}`

- The blob's bytes, `Content-Type: application/octet-stream`, with its SHA-256 in `ETag`.
- With `Accept-Encoding: zstd`, the stored zstd bytes are sent as they are, `Content-Encoding: zstd`.
- `404` when no install that sent it still exists.

### 6.4 `GET /v1/read/deletions`

What was deleted, so a reader deletes its own copies:

```json
{ "deletions": [ { "install": "...", "sessionId": null, "reason": "install_deleted", "at": 1763600000000 },
                 { "install": "...", "sessionId": "...", "reason": "retention", "at": 1763600000000 } ],
  "nextCursor": "...", "more": false }
```

- `sessionId: null` means every session of the install.
- Reasons: `install_deleted` (the install asked: every session, or the one named, § 3), `operator`
  (the operator deleted it), `retention`.
- Same cursor rules as § 6.1. A reader that keeps copies must read this feed and act on it.

### 6.5 `GET /v1/read/requests?upstreamRequestId=...`

The requests carrying that upstream request id (normally one), each with its `install`, `sessionId`
and `turnId`, for a reader that starts from its own request id.

### 6.6 `GET /v1/read/install-consent`

Every change of an install's training consent, oldest first:

```json
{ "changes": [ { "install": "...", "training": false, "at": 1763600000000 } ], "nextCursor": "...", "more": false }
```

- One change per `PUT /v1/installs/me/consent`, and one for the value given at registration.
- Same cursor rules as § 6.1. A reader that keeps sessions must read this feed: an install that turns training
  off and then sends nothing would otherwise never be seen, and its sessions already read would stay eligible.
- A deleted install's changes go with it; its deletion is in § 6.4.

### 6.7 `GET /v1/read/requests`: the request feed

The same path as § 6.5: with `upstreamRequestId` it is § 6.5's join, unchanged; without it, every request across
sessions, by cursor, so a reader need not fetch each session to see its requests.

| Query | Meaning |
|---|---|
| `cursor` | Opaque; absent for the start |
| `limit` | 1 to 1,000, default 100 |
| `from`, `to` | ms, on the request's `startedAt`, `from` included, `to` excluded |
| `model` | Exact match on `modelServed`, or on `modelRequested` when no model served it |
| `harness` | Exact match on its session's `harness` |
| `install` | An install id |

```json
{ "requests": [ { "install": "...", "sessionId": "...", "turnId": "...", "requestId": "...", "seq": 0,
                  ...every Request field of § 5 but messages... } ],
  "nextCursor": "...", "more": false }
```

- Incremental, with the same cursor rules as § 6.1: every write that adds or changes a request (a batch that sends
  it, again included) gives it a new place in the change sequence. A reader that keeps `nextCursor` gets each new or
  changed request once per change, oldest change first.
- No content: no `messages`, and no message hash. Content stays behind § 6.2 and § 6.3.
- No consent either: a request carries no `installConsent`, and the feed returns the requests of every install,
  those whose training consent is off included. A reader that uses requests for training takes each install's
  consent from § 6.6 (or from a session's `installConsent`, § 6.2), by `install`.
- Every Request field reads back as § 6.2 reads it, the fields of the waves `null` when the install did not send them.
- A deleted request leaves the feed with its session; § 6.4 says which.

### 6.8 `GET /v1/read/me`

The reader's own record, the back-office's version and schema, and the limits that hold for its token:

```json
{ "name": "lab reader", "createdAt": 1764500000000, "lastUsedAt": 1764590000000, "version": "0.1.0", "schema": 1,
  "limits": { "ratePerMinute": 600, "burst": 200, "maxPage": 500, "maxRequestsPage": 1000 } }
```

- `lastUsedAt` is updated at most once a minute; `null` before the token's first use.
- It counts against the reader's rate like any read. A reader that gets `429` waits for `Retry-After`.

### 6.9 `GET /v1/read/stats`: aggregates

Over the requests started in `[from, to)`, with their sessions' values:

| Query | Meaning |
|---|---|
| `from`, `to` | ms, required, on the request's `startedAt`, `from` included, `to` excluded; 93 days apart at most (7 when `concurrency` is asked, below) |
| `groupBy` | One to three of `day`, `hour` (UTC), `model` (the request's, served else requested, else its session's), `harness`, `harnessVersion`, `endpointProvider`, `surface`, `trigger` (`start.trigger`); comma separated. Absent: one group of all |
| `metrics` | Any of the names below, comma separated; all of them when absent |

```json
{ "groups": [ { "key": { "day": "2026-12-14", "model": "..." }, "installs": 12, "sessions": 340, "requests": 9100, ... } ],
  "suppressed": 3, "minInstalls": 5, "generatedAt": 1766000000000 }
```

| Metric | What, over the group's requests |
|---|---|
| `installs`, `sessions`, `requests` | Counts: distinct installs (always given), distinct sessions with a request in the group, requests |
| `tokens` | `{ in, cached, out }`, sums |
| `context` | `{ p50, p90, p99 }` of `tokensIn` |
| `ttft` | `{ p50, p95 }` of `ttftMs` |
| `decode` | `{ p50 }` of `tokensOut / (totalMs - ttftMs)`, tokens per second, over requests with both and some `tokensOut` |
| `errors` | Requests by `status`, every status of 400 or more, and `0` for a request with none |
| `cancels` | Requests cut, `{ <by>: { <cause>: n } }` |
| `toolCalls` | `{ calls, errors }`, sums over the group's turns (`toolCallCount`, `toolErrorCount`) |
| `outcomes` | Sessions `{ finalStatus: { <status>: n }, tests: { <outcome.tests.status>: n } }` |
| `interventions` | Turns with each `interventions` key, `{ <key>: n }` |
| `liveSessions` | `{ p95, max }` of a request's `liveSessions`, each install's own count |
| `concurrency` | `{ p50, p95, max }` of the requests in flight at once across the group's installs (below) |

Percentiles are nearest-rank: a value that occurs. A metric with no row to take it from is `null`.

**`concurrency`, exactly:**
- A request is in flight from its `startedAt` to `startedAt` + `totalMs`, its end excluded; one without `totalMs`
  counts for 60 seconds from its start, until a batch sends its `totalMs`. So an end and a start at the same
  millisecond do not count together: two requests back to back count 1, not 2.
- A request counts as in flight for 2 hours at most, whatever its `totalMs`: one huge value raises nothing past its
  first 2 hours. And the requests started up to 2 hours before `from`, still in flight at it, count from `from`
  (while every other metric is over the requests started in `[from, to)`), so the range's first minutes do not
  undercount.
- `max` is exact: the most requests in flight at one instant, from every start and end in time order, so a request
  shorter than a minute counts. `p50` and `p95` come from the count at the start of each UTC minute of the range in
  which at least one request is in flight. Every count is within the group's range: what requests did together
  outside it counts for nothing in it.
- With `day` or `hour` in `groupBy`, a request counts in every day or hour it is in flight in, not only the one it
  started in: a request open across 11:00 is carried into hour 11, from 11:00 on. Each group is sampled within its
  own day or hour.
- `startedAt` is each install's own clock, so a count across installs carries their skew. It is for sizing, not for
  timing one request against another.
- Asked with `from` and `to` 7 days apart at most: `400 bad_request` past that, naming the metric. Every other metric
  takes the route's 93 days; leave `concurrency` out of `metrics` to ask for more.

**Rules:**
- **Aggregates only.** No content, no hash, no id of an install, a session, a project or an agent, in any key or
  value. `groupBy` refuses `install`, `project`, `agent` and anything not listed (`400 bad_request`).
- **At least 5 distinct installs per group.** A group with fewer is left out whole and counted in `suppressed`;
  `groups` holds no total row.
- **That threshold is a courtesy, not anonymity.** The route serves readers, who already read every session (§ 6.1
  to § 6.3), so it tells them nothing new. It does not make a group anonymous: two queries that overlap (two ranges an
  hour apart, `model` against `model` and `hour`) can be subtracted to show a smaller group. Stats for an audience
  that does not read sessions are not built here; they would need, as their condition, a token kind of their own that
  opens the stats and nothing else, `from` and `to` on whole UTC days only, `hour` only over a week or more, and no
  answer to a query that overlaps an earlier one by less than a group (or noise on every value).
- **Sharing installs only.** An install whose share switch is off (its consent, § 3: Tars ties training to its one
  share switch, so `false` means it stopped sharing) is left out of every group from then on, its earlier rows
  included. An install that never shared sent nothing. One whose consent was never sent (`null`, a Tars before the
  field) is counted: it uploads, so it shares.
- Read with the reader token, under the reader's limits.

## 7. What a client sends, and does not

The server stores what it is given, so privacy is decided on the client:

- **Projects:** a `projectKey`, never a path. Tars sends `HMAC-SHA256(installSecret, projectPath)`
  in hex, with a secret that never leaves the install. Paths hold user names and private folder
  names; a reader only needs to group sessions by project, which the key allows. The same project
  on two installs gets two unrelated keys.
- **Endpoints:** an `endpointKey` of the same kind, a provider class (`endpointProvider`), and the host only of a
  public API on § 5's list (`endpointHost`). Never a base URL, a private host, a key, or a name: `endpointName`, a
  free label, is refused like any unknown key, and no column holds one (migration `014_drop_endpoint_name`).
- **The machine:** a session's `environment` holds exact values (the model, the chip, the cores, the memory, the
  system, the locale, the time zone), and only the keys of § 5's table, so no serial number, host name or user
  name can come with them. The server keeps them on the session's own row: every deletion of the session or the
  install takes them, and the operator's deletion log and the server's log never hold them.
- **Content:** message and tool blobs, after the client's own scrubbing of secrets.
- **Never:** API keys, tokens, environment variables, user names or email addresses as metadata,
  nor an agent's name (free text a person typed; the `agentId` is enough to join on, and a
  session that sends `agentName` is refused).

## 8. Versioning

`schema: 1` in a batch is this document. A later version adds a new number. The server accepts
the numbers it knows and refuses the others with `400 bad_request`. Unknown fields inside a known
schema are refused (`422 invalid_batch`), so a client mistake is seen at once rather than lost.

**Additive fields stay in v1.** A new optional field, such as a request's `side`, is added to
schema 1 and to `/v1` without a new number:

- an older client that leaves it out is still accepted, and its rows read back with the field's
  "unknown" value (`null` for `side`);
- a reader ignores fields it does not know, and finds every documented field on every read.

A new number is kept for changes that alter or remove what a field means. Because writes refuse
unknown fields, a client may send a new field only to a server that knows it: update the server
before the clients.

| Added | Field |
|---|---|
| 26/11/2026 | `side` on a request (§ 5, read back in §§ 6.2 and 6.5), migration `002_request_side` |
| 27/11/2026 | `environment` and `events` on a session (read back in §§ 6.1 and 6.2), `liveSessions` on a request (§§ 6.2 and 6.5), migration `003_session_environment` |
| 27/11/2026 | `start` and `lostDemand` on a session, `taskRef` on a turn, `cancel` on a request (read back the same way), migration `004_session_start` |
| 27/11/2026 | `maskingVersion` and `maskCounts` on a session, `interventions` on a turn (read back the same way), migration `005_masking_and_interventions` |
| 27/11/2026 | the timings (`rttMedianMs`, `clockOffsetMs` on a session; `rttMs`, `clockOffsetMs`, `queueMs`, `upstreamMs` on a request) and a turn's workspace, migration `006_timing_and_workspace` |
| 27/11/2026 | the training consent: `consent` on registration and on a session, `PUT /v1/installs/me/consent`, `installConsent` on session reads, the feed `GET /v1/read/install-consent` (§ 6.6), migration `007_training_consent` |
| 28/11/2026 | what the harness was given and its compactions on a session (`contextWindowGiven`, `outputCapGiven`, `autoCompaction`, `compactions`, `compactionsOmitted`); `contextReset`, `gap`, `toolCalls` and `toolCallsOmitted` on a request, migration `008_context_and_tool_calls` |
| 01/12/2026 | load window proposals: the proposer token, `/v1/propose/*`, `GET` and `PUT /v1/installs/me/proposals` (§ 9), migration `009_load_proposals` |
| 01/12/2026 | a load window's sessions: `trigger: "load"`, `loadProposalId` and `loadTaskId` in a session's `start` (§ 5, no migration: `start` is stored whole since 004); the window's start: `startedAt` on a taken answer, read back on every proposal (§ 9), migration `010_proposal_started_at` |
| 01/12/2026 | a load session's `start.firstInstructionSha256` (§ 5), with `trigger: "load"` only; no migration |
| 01/12/2026 | the request feed, `GET /v1/read/requests` without `upstreamRequestId` (§ 6.7), migration `011_request_changes` |
| 01/12/2026 | `GET /v1/health` (§ 1), `GET /v1/read/me` (§ 6.8), the token and health limits in § 2; no migration |
| 01/12/2026 | `endpointProvider` and `endpointHost` on a session (§ 5), read back on every session, migration `012_endpoint_class` |
| 01/12/2026 | `outcome` documented (§ 5): its named keys held to their types, every other key kept as sent; nothing Tars already sends is refused; no migration |
| 01/12/2026 | a load window's report on a stop, or alone (§ 9.6), read back as `report` on every proposal, migration `013_proposal_report` |
| 01/12/2026 | `GET /v1/read/stats` (§ 6.9): aggregates for readers, groups of at least 5 installs, sharing installs only; no migration |
| 02/12/2026 | a session's `endpointName` is refused like any unknown key, and neither read names it (§ 5, § 6.1, § 6.2); migration `014_drop_endpoint_name` drops its column |
| 10/12/2026 | a session's `mixed` and `unknownTurns` documented as required (§ 5), which the server always held them to: its database refused a session without either, and the client got a `500`. Such a batch is now refused whole with `422 invalid_batch`, the field named in `details`. Nothing a server ever stored changes; no migration |

## 9. Load window proposals

A load window is a period during which an install runs tasks from a pool against an endpoint, within limits its
user approved once on that install. A proposer the operator trusts proposes windows here; the install reads the
proposals addressed to it, checks every field against its own approval, and says what it did. The back-office
decides nothing: it stores proposals, keeps their state honest, and opens no path from a proposer to an install
other than this one. The install polls; it is never called.

### 9.1 Credential

| Who | Credential | Opens |
|---|---|---|
| A proposer | `Authorization: Bearer tbp_...`, issued by the operator in the back-office pages (Proposers) or with `node src/cli.ts proposer create <name>`, shown once | `/v1/propose/*` only |

- A proposer token is a kind of its own. It cannot read traces, and a reader token cannot propose: a reader token
  or an install token on `/v1/propose/*` gets `401`, and so does a proposer token on `/v1/read/*`, on
  `/v1/installs/*` or on any upload route.
- Revoking a proposer token stops its proposing at once. Proposals already made stay, in their state.
- Each proposer sees and withdraws its own proposals only. Another proposer's is `404 not_found` on every
  proposer route, exactly as an unknown id is, and never in its feed; a `PUT` under an id another proposer holds is
  `404` too, so nothing tells that the id is taken. An install sees and answers every proposal addressed to it,
  whoever made it.

### 9.2 A proposal

| Field | Type | Rule |
|---|---|---|
| `proposalId` | id | In the path, chosen by the proposer, `^[A-Za-z0-9._:-]{1,128}$`, unique on the instance |
| `install` | uuid | The install it is addressed to; an unknown one is `404 not_found` |
| `model` | string | 1 to 200 characters, none of them a control or bidi character (C0, DEL, C1, U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069): an install may show it to its user |
| `endpointId` | id | `^[A-Za-z0-9._:-]{1,128}$` |
| `ratePerHour` | whole number | 1 to 3600: new tasks per hour, on average |
| `maxConcurrent` | whole number | 1 to 16: tasks running at once, at most |
| `lengthMinutes` | whole number | 1 to 1440 |
| `poolSha256` | hash | 64 lowercase hex: the SHA-256 of the pool the install must run, and no other |
| `notBefore` | ms | A whole number of ms since the epoch, 0 or more: the install starts no earlier |
| `notAfter` | ms | A whole number of ms, above `notBefore` and at most 24 hours (86 400 000 ms) after it: the install starts no later, and refuses the proposal `too_late` past it |

The proposal names no project: the projects are the approved pool's, which the install checks against its approval.
The install keeps `proposalId` on the window it runs, so its traces can be joined to the proposal.

Every number is a whole number: `1.5`, `"6"`, `true` and `null` are refused. A body with a field missing or a field
not listed here is `422 invalid_proposal` with `details`, as a batch is (§ 8).

What the back-office adds, read back on every route:

| Field | Meaning |
|---|---|
| `state` | `proposed`, `taken`, `refused`, `stopped` or `withdrawn` |
| `reason` | `null`, or the install's code for `refused` and `stopped` (§ 9.5) |
| `proposedAt` | ms, when the back-office stored it |
| `decidedAt` | ms when it was taken or refused, else `null` |
| `startedAt` | ms, by the install's clock: when the window started, as its taken answer said (§ 9.5); `null` until it is taken, and for a proposal never taken |
| `endedAt` | ms when it was stopped or withdrawn, else `null` |
| `report` | A window's report, counts only (§ 9.6), or `null` until the install sends one |

### 9.3 States

```
proposed --install--> taken --install--> stopped
    |                   |
    |                   +--proposer--> withdrawn   (the install stops the window when it reads this)
    +--install--> refused
    +--proposer--> withdrawn
```

- `taken` means the window is running: the install takes a proposal when its window starts, never before, and
  says when (`startedAt`, § 9.5). A proposal the install means to run at `notBefore` stays `proposed` until then.
  There is no separate running state: it would follow `taken` at once and say nothing more.
- `refused`, `stopped` and `withdrawn` are final. A change from a final state, or one the table does not allow,
  is `409 proposal_state` with the proposal as it stands.
- The same change sent again (same state, same reason, same `startedAt`) is `200` and changes nothing: every route
  here is idempotent, so a retry is safe.

### 9.4 Proposer routes

`PUT /v1/propose/proposals/{proposalId}`: propose. Body: the fields of § 9.2 but `proposalId`.

- `201` with the proposal when it is new; `200` when the same body is sent again; `409 proposal_conflict` when
  this proposer used the id with another body; `404` when another proposer holds it (§ 9.1).
- At most 20 proposals per install are open (`proposed` or `taken`); one more is `429 too_many_open`.

`DELETE /v1/propose/proposals/{proposalId}`: withdraw. `200` with the proposal, `withdrawn`; `409 proposal_state`
when it is already `refused` or `stopped`.

`GET /v1/propose/proposals/{proposalId}`: one of the proposer's own proposals.

`GET /v1/propose/proposals?cursor=...&limit=...&install=...`: every proposal of this proposer's that is new or changed since the
cursor, oldest change first, each once per change, with the same cursor rules as § 6.1 (`limit` 1 to 500, default
100; `install` filters on one install).

```json
{ "proposals": [ { "proposalId": "w-0001", "install": "...", "model": "...", "endpointId": "...",
                   "ratePerHour": 6, "maxConcurrent": 3, "lengthMinutes": 60, "poolSha256": "...",
                   "notBefore": 1764600000000, "notAfter": 1764643200000, "state": "taken", "reason": null,
                   "proposedAt": 1764590000000, "decidedAt": 1764600031000, "startedAt": 1764600030000,
                   "endedAt": null } ],
  "nextCursor": "...", "more": false }
```

### 9.5 Install routes (install token)

The install uses the token it uploads traces with (`tbi_`), for both reading its proposals and saying what it did.
It never holds a proposer token, and the proposer never holds its token.

`GET /v1/installs/me/proposals?cursor=...&limit=...`: the proposals addressed to this install, new or changed
since the cursor, the same shape and cursor rules as above. An install polls it; without a cursor it gets every
proposal addressed to it still on the instance.

**How often an install reads, and what that means for `notAfter`.**

- An install whose user's standing approval stands reads this feed at least once a minute: Tars reads it every
  60 seconds while the approval stands. An install with no approval, or whose user withdrew it, does not read it.
- So a proposal is picked up within about a minute of being made, while the install runs and is online. A machine
  asleep, offline or quit picks it up at its first read after it comes back, and not before.
- Set `notAfter` at least 5 minutes after `notBefore`, so a missed read or two and a retry still start the window,
  and no later than the last start the proposer can use. A proposal the install reads after `notAfter` is refused
  `too_late`.
- A proposal to an install that never reads again stays `proposed`, and counts among its 20 open ones: withdraw it.

**When a window ends.** The back-office stores what the install says; this is what the install does, for a proposer
to plan by. The caps are the pool's, the one `poolSha256` names: each task of its `tasks.jsonl` has a `time_cap_min`
(whole minutes, 10 to 120), and its `setup` lines, when it has any, run within 10 minutes in all.

- At `startedAt` + `lengthMinutes`, no new task starts. A task already started runs on within its own caps, which the
  install enforces and kills it at: its setup within 10 minutes, then its session within its `time_cap_min`, then its
  test (`test_cmd`, when it has one), which may wait for the machine's heavy-run slot up to its `time_cap_min` and then
  runs within its `time_cap_min` again.
- The install posts its stop, `ended`, within a minute of the window's last task ending, and never while a task of
  the window still runs.
- The bound a proposer can rely on: `startedAt` + `lengthMinutes` + 12 minutes + 3 times the longest `time_cap_min`
  among the pool's tasks. Past it, nothing of the window runs on the install, whatever it has posted. With the pool's
  largest cap of 120 minutes, that is `lengthMinutes` + 372 minutes at most. The 2 minutes beyond the setup's 10 are
  what the caps' clocks do not count: the task's worktree and its home made before the setup's clock starts (about a
  minute), and its session started and stopped around its own cap.
- An install that sleeps, goes offline or quits during a window posts nothing meanwhile. When it comes back, it ends
  whatever is past its caps and posts its stop at its first read (`restarted` when it quit or restarted). A proposer
  need not wait for that post: it may close its side of the window at the bound.

`PUT /v1/installs/me/proposals/{proposalId}`: what the install did, one of:

```json
{ "state": "taken", "startedAt": 1764600030000 }
{ "state": "refused", "reason": "rate_over" }
{ "state": "stopped", "reason": "ended" }
```

- `taken` and `refused` from `proposed` only; `stopped` from `taken` only. Anything else is `409 proposal_state`.
- `startedAt` is required with `taken` and refused with any other state: when the window started, whole ms by the
  install's clock, from 5 minutes before `notBefore` to 5 minutes after `notAfter` (the clocks may differ), else
  `422 invalid_answer`. The same `taken` with another `startedAt` is `409 proposal_state`.
- A proposal addressed to another install is `404 not_found`, as an unknown one is.
- `reason` is required with `refused` and `stopped`, refused with `taken`, and one of the codes below. The
  back-office checks only that the code is in the list for that state; what it means is the install's. Any other
  body (another state, a missing or misplaced reason, another key) is `422 invalid_answer` with `details`.
- Neither this route nor the proposer's withdrawal is held back by the free-disk floor: a stop or a withdrawal is
  always recorded. A new proposal is, like every other write (`507`).
- The install takes one window at a time: a proposal that arrives while another runs is refused `window_running`.

`refused`, the install's own check of every field against its user's standing approval and the machine:

| Code | Meaning |
|---|---|
| `invalid` | The install could not read the proposal as one |
| `no_approval` | Its user has given no standing approval |
| `withdrawn` | Its user withdrew the approval; every proposal waiting is refused so |
| `stopped` | Its user pressed stop; every proposal waiting is refused so, and the approval stays |
| `pool_changed` | `poolSha256` is not the approved pool's, or the pool changed since the approval |
| `project_not_allowed` | The pool's work names a project the approval does not hold |
| `project_not_ready` | An approved project no longer qualifies on the install (its repository, traces or endpoint) |
| `model_not_allowed` | `model` is not the one the approval holds for the endpoint |
| `endpoint_not_allowed` | `endpointId` is not an endpoint the approval holds |
| `rate_over` | `ratePerHour` is over the approval's limit |
| `concurrent_over` | `maxConcurrent` is over the approval's limit |
| `window_too_long` | `lengthMinutes` is over the approval's limit |
| `windows_per_day` | The approval's windows for the day are used |
| `window_running` | Another window is running |
| `disk_floor` | The install's machine is short of disk |
| `too_late` | The install read it after `notAfter` |

`stopped`, why a taken window ended:

| Code | Meaning |
|---|---|
| `ended` | It ran its length, or its work was done |
| `stopped` | Its user pressed stop |
| `withdrawn` | Its user withdrew the approval |
| `disk_floor` | The machine ran short of disk |
| `restarted` | The install restarted during the window |
| `error` | The window failed on the install |

A window the proposer withdrew while it ran stays `withdrawn` (the state, the proposer's): the install stops it and
sends nothing more. The reason `withdrawn` is the install's user withdrawing the approval, a different thing.

### 9.6 A window's report

Counts only, one per arrival, as the install's engine records them. The install sends it with its stop, or alone
after a withdrawal; the proposer reads it on the proposal itself (`report`, `null` until the install sends one).

```json
{ "state": "stopped", "reason": "ended",
  "report": { "offered": 12, "started": 9, "blocked": { "max_concurrent": 2, "busy_cap": 0, "heavy_slot": 1, "no_harness": 0 },
              "ended": 9, "killedAtCap": 1 } }
```

| Count | What |
|---|---|
| `offered` | The arrivals planned before the window's end |
| `started` | Those given a worktree and a session (or a setup) |
| `blocked` | Those that could not start, by the install's reason: `max_concurrent` (the window's sessions at its `maxConcurrent`), `busy_cap` (the machine too busy), `heavy_slot` (the heavy-run slot taken, for a setup), `no_harness` (no load agent free for the task) |
| `ended` | The started ones that ended, however they ended |
| `killedAtCap` | The started ones where something was killed at its cap (a setup at its 10 minutes, a session at its `time_cap_min`, a test at its cap), each arrival once |

- So `offered` = `started` + the four `blocked`, and `ended` and `killedAtCap` are at most `started`. The back-office
  checks that every key is there and no other, and that each count is a whole number of 0 or more (`422
  invalid_answer` otherwise), not the sums: a stop must always be recorded. An install whose stop with a report is
  ever refused sends the stop again without it.
- `report` comes with `stopped` only (`422 invalid_answer` with another state), and is optional: an install that
  could not count sends none.
- **Once:** the same report again is `200` and changes nothing; another is `409 report_exists`, the first staying.
- **Alone,** for a window the proposer withdrew while it ran (it ends without a stop answer, § 9.5):
  `PUT /v1/installs/me/proposals/{proposalId}/report`, the report as its body. Only on a window withdrawn after it was
  taken (state `withdrawn`, with a `startedAt`); on any other, a running one included, `409 proposal_state`: a running
  window's counts are not final, and it sends its report with its stop. Another install's is `404`. Never held back by
  the free-disk floor.
- Storing a report is a change: both feeds give the proposal again.

### 9.7 Deletion

An install's proposals are deleted with it (§ 3). A proposer then gets `404` for them; nothing else names them.
