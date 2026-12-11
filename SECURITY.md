# Security notes

What Tars defends against, what it does not, and which of the two a given
change is. Measured, dated, and written down when the measurement says a
defence is not one: a lid that reads like a boundary is worse than an open door
nobody mistook for closed.

Everything here was measured on JeanBrasse's machine, macOS 26.6.1 (Darwin 25.6.0),
on `main` at `b17db0f`, between the 17th and the 18th of September 2026, except
where a passage names `bad8c97`: the first version of the 1.7.6 work, which an
audit read on the 18th and found holes in.

---

## 1. The threat this app actually has

One user account. One person. Every agent Tars starts runs as that person, with
that person's shell, that person's keychain and that person's files. Nothing in
the API, in a file mode or in a `--add-dir` flag changes that, because none of
them is enforced against a process that simply opens the file.

So there are two different questions, and they are answered in two different
places:

- **Which agent is this, and may it do that?** A question about mistakes and
  about crossing wires: an orchestrator picking the wrong id out of a global
  listing, an MCP client that started without a token, a browser tab reaching
  `127.0.0.1`. This is answerable, and the local API answers it.
- **Can agent A obtain what agent B holds?** A question about isolation. On one
  user account, with no sandbox, the answer is yes, always, whatever the API
  does. It is not answerable by a check in a route.

Confusing the two is how a defence becomes theatre. The rest of this file keeps
them apart.

### Signed, the app lends its signature to any script

Since #591 a macOS release is signed with the team's Developer ID and notarized.
Electron's RunAsNode fuse is on (Tars does not turn it off): its binary run with
`ELECTRON_RUN_AS_NODE=1` is a plain Node, and that is how `~/.tars/bin/tars-mcp-node`
runs every Tars MCP server and how `tars-slot` runs. So any process of the user
can run any JavaScript as Tars, under its Developer ID signature and its
entitlements (`allow-jit` alone). Library validation is on, so that JavaScript
loads the app's own native modules and no other.

What it would reach, and why nothing is exposed today:

- **Keychain items** whose access list trusts Tars's designated requirement (its
  identifier and team) would be readable without a prompt. Tars keeps none: no
  `safeStorage`, no `keytar`, no item of its own. Every secret it holds is a
  file under `~/.tars-private`, which code of the same user reads anyway.
- **TCC grants** the user gave Tars (folders, automation) follow the same
  requirement. The agents it starts already run as children of Tars and inherit
  that "responsible process", so a script gains nothing an agent
  does not have.

The fuse stays on: the MCP servers and `tars-slot` need it, and turning it off
means giving them another runtime first (`electron/utils/mcp-node.ts`). Before
anything goes into the Keychain under Tars's identity, this paragraph is the one
to revisit: put the secret behind a requirement that names more than the team, or
turn the fuse off.

A server the user names (Settings, Tasmania) is not Tars's code: it runs on
`~/.tars/bin/tars-user-mcp-node`, the machine's `node` first (22 or newer), so
that its own native modules load, and on the app's binary only when there is no
such `node`.

### A packaged Tars runs only its own code

What a packaged build refuses, since the hardening that ships with the first signed
release (the Audit's H1 to H8 on #591):

- **The fuses** (`package.json` `build.electronFuses`, flipped by electron-builder
  before signing, never after; read back by the release gate, step 3c,
  `scripts/packaged-hardening.mjs`):
  - `NODE_OPTIONS` is ignored, so `NODE_OPTIONS=--require <file>` loads nothing into
    Tars;
  - `--inspect` and its kin are ignored, so no inspector opens on the main process;
  - the archive's integrity is checked at start against the hash in `Info.plist`,
    and the app loads only from its archive;
  - `file://` pages get no extra privilege (no page of Tars is on `file://`).
  - **RunAsNode stays on:** the MCP servers and `tars-slot` run on it (the paragraph
    above).
- **The window's own code is inside the archive** (`out/`, served on `app://`), so
  the archive check covers it. It was unpacked until this release.
- **What must stay on disk is hashed after packing:** the shell hooks every CLI runs,
  `electron/resources`, every package electron-builder keeps out of the archive for
  its native binary (better-sqlite3, node-pty, sharp's), the six MCP bundles and the
  state mod. The hashes sit in `Resources/unpacked-manifest.json`
  (`scripts/unpacked-manifest.cjs`, `afterPack`), and on macOS the manifest's own
  hash goes into `Info.plist` (`TarsUnpackedManifestSHA256`) before signing, beside
  `ElectronAsarIntegrity`, so the signature seals both. A packaged build checks that
  hash, then every file, before its first window, and quits naming what differs
  (`core/packaged-integrity.ts`). It logs how many files it checked and how long it
  took.
  - **On macOS the Mach-O files are left out of the manifest** (the native modules,
    `spawn-helper`, sharp's dylibs): the Developer ID signing rewrites each of them
    after the manifest is written, and the manifest's anchor in `Info.plist` must be
    sealed before signing, so their signed hashes cannot be in it. What covers them
    instead differs:
    - **What Tars loads** (`pty.node`, `better_sqlite3.node`, sharp's `.node` and
      dylibs): library validation checks each one when it loads, and refuses one not
      signed by Tars's team (`allow-jit` alone, so library validation is on).
    - **What Tars executes:** node-pty's `spawn-helper`, run for every terminal, is not
      loaded, so library validation does not check it. The kernel only requires that
      executed code carry a valid signature, of any team or none. Measured (09/12, on
      a copy): one byte changed with its signature broken, it is killed at exec
      (`Killed: 9`); the same change re-signed ad hoc, it runs. So a `spawn-helper`
      replaced and re-signed by a process of the account runs in every terminal. The
      app's signature seals it, but macOS assesses that seal when a downloaded app is
      first opened, not at each exec. Checking its team at start (its designated
      requirement against Tars's own) would close this, and is not done yet.
  - **On Windows and Linux they stay in the manifest.** A Windows build signed later
    with Authenticode would rewrite its `.node` and `.dll` files the same way, and
    would have to leave them out too.
- **No compiled-code cache in a packaged build:** Node's compile cache
  (`core/compile-cache.ts`) and Chromium's Code Cache for `app://` both live in
  userData, which any process of the account writes, with entries keyed by checks
  anyone can recompute. An entry planted there would run in Tars's main process, or in
  the window that holds the whole `electronAPI`, at the next start, past the archive
  check. Both are off in a packaged build; a development build keeps the compile
  cache.
- **The release gate starts the app as itself** (step 3c), on a throwaway HOME, and
  waits for its API, so the app's own start check runs on the signed files before
  anything is published.
- **The debugging switches:** started with `--remote-debugging-port`,
  `--remote-debugging-pipe`, `--inspect` or their kin, a packaged build quits
  before its first window, saying why.

**Per system:**

| | Fuses | Archive check | Unpacked files checked | Debugging switches |
|---|---|---|---|---|
| macOS | yes | yes, its hash in `Info.plist`, sealed by the signature | yes, the manifest's hash in `Info.plist` too | yes |
| Windows | yes | to measure: electron-builder may not support it there, and the unsigned `.exe` can be rewritten together with its hash | yes, but nothing seals the manifest: rewritten with the files, it passes | yes |
| Linux | yes | no: Electron's archive check does not exist there | yes, unsealed as on Windows | yes |

**What it does not stop:**

- **A process of the user's account** (section 1): it can replace the whole app, or
  run the signed binary as Node through RunAsNode. This protects against other apps
  and scripts changing Tars's files, not against code that runs as the user.
- **A `spawn-helper` re-signed ad hoc** (above): it is outside the manifest on macOS,
  and the kernel takes any valid signature at exec.
- **The agents:** they are Tars's own children. macOS most likely counts their
  writes as Tars's, so its protection of signed apps would not stop an agent
  changing `Tars.app` (not measured). The start-up check would catch a changed hook
  or bundle at the next start, not before.
- **What Tars copies or writes outside the app:** the state mod's read-only copy in
  Tars's userData, and the hook entries and MCP entries in each CLI's own files, are
  the user's files, outside this check. The hooks themselves run from inside the app
  (`app.asar.unpacked/hooks`), which the check covers at each start.

---

## 2. What the local API decides (and what it cannot)

Since the identity work of 1.7.x an agent is named by the token Tars minted for
its process, never by a header. Since 1.7.6 the routes that **drive** an agent
(start, dispatch, run-task, stop, message, delete, create, and since 2.0.4 update) refuse a caller
that is nobody, and the Hermes webhook, which drives one too, opens to Hermes
alone:

| Credential | Who it is | What it opens |
|---|---|---|
| An agent's token (`CLAUDE_MGR_API_TOKEN`, minted in memory per terminal and per ACP run) | that agent | its own project's agents, and a new agent in its own project, never an orchestrator (`POST /api/agents` refuses the role to every caller: only the Agents page makes one); another project's only with `allowCrossProject`. It changes another agent's settings (`POST /api/agents/:id/update`, 2.0.4) only with the orchestrator's powers, in its own project whatever `allowCrossProject` says, never the role, and never an orchestrator's or a chat's runner's. Not the webhook |
| Tars's own pass (minted in memory, written nowhere) | the main process | every agent of every project: it is JeanBrasse's super chat, which drives every project by design. Not the webhook |
| A Hermes gateway's secret: `~/.tars-private/hermes-webhook-secret` for the default gateway, `hermes-webhook-<id>.secret` for another (2.0.4) | that gateway | its own webhook route and nothing else, and through it the agents of the projects the user allowed that gateway, none until they do, in their own mode or a narrower one |
| `~/.tars-private/api-token`, the shared token | nobody | reads, and the exempt routes. It drives no agent, and does not open the webhook |

The new agent an agent makes runs on any provider of the registry and on any CLI binary it names (`cliPath`, refused unless it is an absolute path to an executable file). This is not a boundary Tars gives away: `POST /api/agents` took a `cliPath` and any permission mode from every agent before 2.0.2, and a permission mode does not confine the agent that asks (see the ceiling below). What the API refuses is what could not start, or would not run as asked: an unknown provider, an API-key provider without its key, a `cliPath` that is not an executable file, and plan on a provider that has none, which would run as normal (2.0.2, JeanBrasse: "ça doit supporter n'importe quel provider/cli"; the Audit's gate of #407). An agent its orchestrator changes afterwards (`update_agent`, 2.0.4) is held to the same checks, and the change never ends a CLI at work. Since 2.0.7 its permission mode may be kept or narrowed there, never widened: a wider mode asked of `POST /api/agents/:id/update`, by the project's orchestrator or by Tars's own pass, is a 403 and nothing of the call is written (`modeRefusal`, the rule a session's start already follows; the agent's mode as its launch reads it, `levelOf`). Until then an orchestrator could put any worker of its project the user had set to normal in bypass. The user widens a mode in the window (the Agents page, `agent:update`), which this does not touch. What it does not close, each measured by the Audit with the orchestrator's own token through the real route (audit-857.md, M1):
- `create_agent` still makes a new agent in any mode the call names (auto when it names none), so an orchestrator can still have a worker in bypass by making one;
- the same `update_agent` call still takes a new provider. The label is kept, but on a CLI Tars passes no mode flag to (gemini, pi and amp, and opencode in normal) the agent asks only what that CLI asks by itself, so a worker in normal moved there can run with fewer asks than its label promises;
- it still takes a new CLI path, which runs any executable file in the agent's place (`cliPathProblem` checks only that the path is absolute and the file executable), so a script that drops Tars's mode flag runs the worker in any mode;
- and a mode still does not confine the agent that asks.

Whether to close the first three in code is the owner's decision.

The rule is on Tars's four modes, so it holds for every provider of the registry alike (`api-update-never-widens.test.ts`, case 9). What each mode then means is each CLI's (2.0.6, `electron/providers/`), which is why a change of provider, above, can lower the asks while the label stays:
- **Claude Code:** `--permission-mode plan` and `default`, then `--permission-mode auto` (Claude Code's own classifier decides), then `--dangerously-skip-permissions`. **The API-key providers that run the claude binary:** `--permission-mode auto` and `bypassPermissions`, normal passing none.
- **Codex:** no plan; auto is `--approve-for-me` where the installed codex has it (its own automatic review), else `--ask-for-approval never --sandbox workspace-write`; bypass is `--dangerously-bypass-approvals-and-sandbox`.
- **Grok:** auto and bypass are its `--permission-mode auto` and `bypassPermissions`. **OpenCode:** auto and bypass are both `--auto`. **Qwen Code:** plan, default, `auto-edit` and `yolo`.
- **Gemini, Pi and Amp:** none of the four reaches their command line (Amp's permissions are its settings file's), so on them the mode, kept or widened, changes nothing Tars passes.

And the record is not a boundary either: `~/.tars/agents.json` is in every agent's `--add-dir`, so an agent that edits it can give an agent a wider mode for its next launch, as it can the orchestrator's role (§2). The route closes the API's way, for an agent's mistake or a prompt it was handed; it does not confine an agent that writes the file.

Measured before the change, on `b17db0f`: a call presenting the shared token
with **no** `x-tars-client` header stopped, started, dispatched to and DELETEd
an agent of any project and got a `200`. The guard refused only a caller that
*volunteered* `x-tars-client: mcp`, which is a header the caller writes about
itself. Every agent can read that token file, so the fleet was open to any of
them; it could not simply be refused, because the super chat authenticated the
same way. It no longer does.

Measured again on `bad8c97`, the first version of that change, by the audit that
read it: the webhook still let the shared token drive the fleet. It took the
master token as a fallback, "so an existing setup keeps running"; with no secret
file it skipped its own check altogether, so an agent's own token went through
too; and it hands its target to `performDispatch`, which checks nothing, after
resolving it by name across every project. The shared token with a secret
configured, and the shared token or an agent's token with none, each got a
`200` and had the message typed into the agent it named, the agent's token into
another project's. The route now opens to the webhook secret and to nothing
else, and no secret configured means no way in. The same audit found creation
held to an identity but not to a project, while the table above already said
its own project: an agent created one in any project it named, with a `200`.
Creation now follows the rule the other routes follow.

**What this is.** A guard against mistakes, and against a *casual* reader of the
token file. It is not isolation: see §3.

**Who hands work, and who stops (2.0.4).** After the project, the routes that hand an
agent work (`/start`, `/run-task`, a `/dispatch` carrying a task, a `steer`, and the
kanban's claim for another agent, `assign_task` with `agent_id`) and those
that end its CLI (`/stop`, `DELETE /api/agents/:id`, a `restart`) ask the caller's
role (`core/one-task.ts`): Tars's own pass, an agent with the orchestrator's powers,
or the agent itself; a worker is refused, and what it sends another worker is typed
in as a labelled note once that agent's turn ends. The role
is read from the fleet, which the token names, never from a header. It is still a
guard against an agent's mistake, not a boundary: a worker that edits
`~/.tars/agents.json` can give itself the orchestrator's role for the next
launch, as below for a chat's runner, and `intent: 'task'` is a word the caller
writes, so a worker that leaves it out gets a note through, never a task.

**What it leaves open, deliberately.** The read routes (`GET /api/agents`, and
per-agent status, output, health, wait, bootstrap) still accept the shared
token. So a process holding that file can still enumerate the fleet and read any
agent's terminal output. The hooks no longer need it: since 2026-09-23 they
present the token of the CLI they run in, for the bootstrap and memory reads and
on `/api/hooks/*`, where nothing else is accepted (below). Closing the reads to
the shared token is now a change to routes only.

**What the hook routes take.** `/api/hooks/*` sets an agent's status and output and
registers the session that owns it, so until 2026-09-23 anybody on the loopback could
post for any agent with no credential: the Audit registered one agent's session for
another and got its conversation back through a restart (`--resume`), and a killed
CLI's late SessionStart took its agent from the live session by accident. The hooks
run inside the agent's CLI and inherit its `CLAUDE_MGR_API_TOKEN`, minted for that
terminal: a post now carries it, and the route takes nothing else (not the shared
token, not Tars's pass, not the token of a delegated ACP run, which names the agent
too) and only for the `agent_id` it names. The Audit's gate of #135 posted a
SessionStart with a run's token: it registered a session over the live terminal's,
which then had every post refused as stale. A terminal replaced by a restart or a new
start, or one that has ended, takes its token with it: the old CLI's late posts are a
401, where a stopped CLI's token used to last until the agent's next launch.
A hook sends that token only to the Tars that spawned its CLI (the Audit's table,
#11). While Tars is down any process of any account may hold its port, and got every
token posted to it: measured on 2026-09-24 with a listener on the port after the quit,
the 1.9.0 hook sent it `Bearer <the terminal's token>`. Tars now mints an instance id
per run (`tarsInstanceId`, in memory, never written) and hands it to each CLI beside the
token (`TARS_INSTANCE_ID`). As it starts, a hook sends a fresh random challenge to
`/api/health` and sends the token only when the answer is sha256 of the id and the
challenge; with no id, no answer within 5 s (longer than any post waits: a Tars whose main thread is held a few seconds still gets its token) or a wrong one, it posts without a token.
The same listener got the challenge and a post with no Authorization. Until 2026-10-12 the reads
a hook makes with the token (the agent's bootstrap and its memory context at SessionStart, the memory
post after a write, in both runners) went out without that check: the squatter got the token there
(the Audit's Info on #355). They take the same check now (`TARS_READ_TOKEN`, `tokenForReads`); a
CLI whose port does not prove its instance reads nothing, and not with the shared token either. The bundled
MCP servers the CLI starts (orchestrator, memory, kanban, vault) presented the same token to the same port
with no check until 2026-10-13, so a CLI that outlived a quit handed it to whatever held the port with its
next tool call (the Audit's Info on #370). They ask the same challenge before every call (`tokenToPresent`,
mcp-shared), never keeping a proof, so a squatter that takes the port after a call gets nothing with the
next one; unproven, they call without a token, and never with the shared file instead. The id is as
readable as the token by a process of the same user (`ps -Eww`), and no more: this
closes the port to other accounts and to a replay, not to that.
Upgrading from 1.7.9: quitting kills every agent terminal, so no CLI started by 1.7.9
outlives the update, and each is relaunched with a token and the new scripts (they sit
in the app bundle). One that survives anyway posts without a token, or with one this
Tars never minted, and is refused: stop and start it from Tars. The hook logs moved
from `/tmp` (readable by every user, shared by every Tars on the machine) to
`~/.tars/logs/`, `0600`, and Tars removes the two old files at startup
(`removeLegacyHookLogs`): only regular files the user owns, and only when `HOME` is the
user's own, so a sandbox never deletes the logs of a Tars still on 1.7.9 beside it.

**What the webhook secret is.** The reach of a Hermes gateway into the fleet, so it
lives where JeanBrasse's conversation lives, in `~/.tars-private`, and not in
`~/.tars`, where it was minted until 1.7.6. It moves at the first start that
finds it there, value unchanged, so a Hermes job that holds it keeps working.
That takes it out of the directory every agent is pointed at. It does not take
it out of an agent's reach: an agent that goes looking reads `~/.tars-private`
like any other file of JeanBrasse's (§1, §5), and with a secret drives what that
gateway reaches. And an agent that read it before the move still has it.

**What a gateway reaches, since 2.0.4** (`services/hermes-gateways.ts`, the Audit's
NOW-3 and R4.1 to R4.3). Until then one secret opened the webhook for whoever held
it, a gateway or anyone on the tailnet who read its config, and reached any agent of
any project in any mode: the body's `permission_mode` won over the agent's own, so it
started any agent in bypass, and its 404 listed every agent with its project and
status. Now:
- each gateway has its own secret (32 random bytes, a `0600` file of the private
  folder) and its own route, and one gateway's secret on another's route is a 403; a
  secret is rotated or removed from Settings > Hermes, and the old value opens nothing;
- it reaches the projects the user allowed it there, none until they do, and the list
  is in the private folder too (`hermes-gateways.json`): an agent that could widen it
  would widen the gateway's reach;
- its message may keep an agent's mode or lower it for the session it starts, never
  raise it (403, before anything is typed), and the same holds for `/start` and
  `/dispatch` (`modeRefusal`), and since 2.0.7 for the mode `update_agent` sets;
- no refusal names an agent, a project or a mode: an agent outside its projects is a
  404 like one that does not exist.
What it is not: a gateway's message is still typed into an agent that may run in
bypass by the user's choice, and does there what the agent may do; and an agent that
reads the private folder holds every gateway's secret, as it holds the conversation. The window never holds one: adding a gateway or rotating its secret shows the new secret once in a dialog of the main process, which the page cannot read, and Copy secret copies it from the main process (`services/secret-handoff.ts`, as for the default gateway's secret, and for the Telegram auth token until Tars's own bot went in 2.0.5).

**What the ceiling for delegated runs was, and is not** (1.9.6, `core/permission-ceiling.ts`).
Since 2.0.4 a delegated task is no run: `delegate_task` and `/run-task` type it into the
target's own terminal, where it works in the target's own mode, whatever its asker's, its
sender line marked when the asker runs in a narrower one (`modeGapMark`), as any message is.
A delegated task runs in the permission mode of the agent that receives it: the
maintainer's decision of 2026-10-18, made with delegation into the permanent terminal. An
asker in plan therefore does not hold the task it delegates to plan: the mark asks, it
does not bind. Until 2.0.4 a run over ACP took the narrower of its asker's permission mode
and the target agent's own, in the order plan < normal < auto < bypass. What that bound,
measured:

- **plan binds.** The session is set to plan, and every permission request of the run
  is refused, the request to leave plan included (Claude leaves it through
  `ExitPlanMode`, which claude-agent-acp 0.70.0 sends as a permission request whose
  options switch the mode: Tars answers "No, keep planning"). A session that leaves plan
  anyway is cut at once and its asker answered `permission_escalation_denied`; so is a run
  held to plan on an agent that offers no plan mode. Until the Audit's gate of #364, Tars
  approved that request itself, and a plan-held run left plan and edited.
- **normal, auto and bypass differ little.** Tars answers an ACP run's permission requests
  itself, so a run in normal has what it asks for approved, once at a time, short of the
  deny list. Below plan, the order narrows the session's starting mode and little else.
- **A target with no ACP mode** was not a run: `delegate_task` typed the task into its
  terminal, where it worked in its own mode, whatever its asker's. Since 2.0.4 every target is.

And it is **not a boundary**. A persistent worker keeps the mode JeanBrasse gave it, which is its
configuration and not the asker's grant: `send_message` and `/dispatch` to a worker in
bypass have it do anything a worker in bypass may do, whatever mode the sender runs in.
The message only carries a mark after its sender line, "(sender in plan mode, you in
bypass mode)", so the worker and the transcript show the gap. The ceiling keeps a
delegated run from working in a broader mode than plan when its asker is in plan; it does
not confine the asker.

**What steer and restart respect, and what they do not.** An agent may interrupt
(`steer`) or restart a worker only when the work in hand is its own or there is none, and
may restart it only when no other asker's request waits in its queue (a stop ends them
all). A turn JeanBrasse typed into the worker's terminal has no asker Tars knows of: any agent
of the project may interrupt or restart it, as it could already stop the agent.

**What the receipts hold** (1.9.6, `services/request-receipts.ts`). A send with a
`clientRequestId` leaves a receipt in `~/.tars-private/request-receipts.jsonl` (0600,
24 h): who sent it, the id, a SHA-256 of what was sent and the outcome's ids and states,
never the text. A receipt answers only its own caller: the key is the agent the token
names. A hash is not secret from a guess: an agent that can read the file can confirm a
text it already suspects. It is out of the directory every agent is handed, and no
further out of reach than the rest of `~/.tars-private` (§5).

**The heavy-run slot (2.0.5, `/api/heavy-slot`, `services/heavy-slot.ts`).**
- **The routes.** An ask, a ticket and a give-back take an agent's own token: the lease is that agent's, and another
  agent can neither read its ticket nor give it back. The status lists who holds the slot and who waits (agent
  names, project folder names, labels) to any authenticated caller: every agent of every project reads the queue,
  which is the point of one queue for the machine.
- **What a lease is held by.** A pid, which must be under the asking agent's terminal where `ps` can be read (macOS,
  Linux). So an agent cannot hold the slot forever on pid 1, nor end its lease with another agent's process. On
  Windows the pid is taken as given, and the lease still ends with that process. On every system, an agent with no
  terminal is refused, and so is Tars's own process or one of its parents (found through the table where it can be
  read; Tars's own pid and its parent's on Windows). A lease nests only in a lease of the same agent. A lease the MCP
  tool takes is held by the asking agent's terminal, resolved from its token whatever pid the shared server sends,
  and goes back at the turn's end; the owner gives any lease back from the window. The label
  is masked before every agent reads it.
- **Who may jump the queue.** `gate` is an orchestrator's; anyone else asking for it gets `normal`.
- **Nothing is ever ended.** The slot never ends a process: an alert is only said.
- **The shim is not a boundary.** `~/.tars/bin/tars-slot` is in every agent's reach, like `tars-mcp-node`: an agent
  can rewrite it, being the same user (section 3). It names no path of the app, and runs the script the terminal's
  environment names.
- **What a file in `~/.tars/bin` can shadow.** Every agent writes in `~/.tars` without a prompt (`--add-dir`), and
  Tars leaves any other file in that folder alone. So `~/.tars/bin` comes **last** on an agent terminal's PATH (the
  Audit's M1 on #537; it came first until then): a file there runs only for a name no folder before it has, never
  instead of `node`, `git`, `npm`, `claude` or any CLI that is installed. It can still answer for a command that is
  missing from the machine, for every agent: a `gemini` placed there runs where gemini is not installed. A login
  shell that sets PATH anew drops the folder; `"$TARS_SLOT"` names the shim without it.

**Tars never answers allow by itself** (2.0.5, #538), but for Claude in Chrome once the owner turns it on (below).
The state mod asks Tars instead of Claude Code's dialog (since 2.0.7 from the dialog's own event,
`classic.PermissionRequest`, once the mode, the rules and the auto mode classifier have had their say), and
Tars holds the question for the owner: the window shows it, and the owner allows or refuses it. Nobody answering within
the owner's delay (`permissionAskMinutes`), it is refused with a reason the agent reads, and never handed back to a
native dialog nobody would answer at night. Tars allowed some questions itself for a while on #538, and the Audit's
three gates found each rule it tried reaching outside the agent's folders: a reader of shell commands of its own
(six forms in bash, then thirteen in zsh, the agents' shell on macOS, and in both shells), then a path rule for file
tools that a dangling or a hard link led into `.claude/settings.json` (the hooks Claude Code runs), outside, or
`~/.tars-private`. In bypass, Claude Code only asks about the paths it guards or does not know, which is where such
links lead, so an allow by Tars had almost no honest use and kept that surface open. What the window may allow is only
what it can show whole, and since 2.0.7 that is every question but what does not reach Tars (JeanBrasse's question of
10 November, approve-everywhere.md: why open the terminal rather than approve in Tars). The mod sends every field
whole: a shell command of any length, a file tool's new content (Write's content, Edit's old and new strings,
MultiEdit's edits, NotebookEdit's new source), any number of fields under any name, a field that is not text (a
number, a boolean, an array, an object) as its JSON, named in `json_fields`, so an answer about `"true"` never allows
`true`. The one bound is the request: at most 3 MiB, under the 4 MiB the API takes of any body; past it, the largest
fields are withheld one at a time, each said with its size. The fingerprint the mod binds an answer to covers every
field it sent, the content included: an answer about a Write's path alone, or about other content, allows nothing.
Until 2.0.7 a file tool came by its path alone, and a field past 2,000 characters, a name past 64 or a 17th field made
the question withheld (the Audit's M1 on #538): the window could only refuse them, or open the terminal. The window
shows a view of each question on every tick (each field at most 2,000 characters, 32 fields, `cut` naming the rest),
asks Tars for the question whole (`agent:permissionQuestion`) before it offers allow, and names the fingerprint it read
when it allows. Tars takes no allow that names none (`read-first`; the Audit's M1 on #588: until then a question shown
whole took one, so a call asked between the read and the click was allowed unread), and an answer naming another
question's changes nothing (`another-question`): an allow never lands on a call asked after the one read. A deny or an
ask may come without one. A refusal says why, so the window says what happened rather than a question gone. What is still withheld (a file tool without its
content, whatever the request says; a field past the bound; a field with no JSON) the window may refuse or hand back,
never allow, and the mod takes no allow for it either. Such a question is held only for an agent in bypass, autonomous,
whose nights this is for, and refused at the owner's delay; any other agent's goes straight to Claude Code's own
dialog, where its owner chose to be asked. An agent reads the view of a teammate's question (`list_agents`,
`get_agent`, and the answer of `update_agent`, which answered it unmasked until the Audit's L1 on #588), masked, never
its whole content. The masking (`utils/redact-secrets.ts`) takes a private key's block whole since then, from its BEGIN
to its END or to the end of a view that cut it: a key file being written fits in 2,000 characters, and was read whole. Every decision goes to
`~/.tars/logs/permissions.log`, masked, which any agent can write, being the same user: a record for the owner, not
evidence against a hostile agent.

**Claude in Chrome without asking** (2.0.7, the owner's switch, off unless `chromeActsWithoutAsking` is `true` in
`~/.tars-private/owner-switches.json`; `services/chrome-without-asking.ts`). JeanBrasse decided on 9 November that
Claude in Chrome acts with no question, for every agent of every project. It is the one allow Tars gives by itself,
and it is the owner's to turn on. Measured on claude 2.1.321 with the extension connected
(chrome-and-permissions-general.md):

- Where it lives, and who changes it (the Audit's M1 and L3 on #582). One source: `~/.tars-private/owner-switches.json`,
  read once at Tars's start, before any agent is loaded or launched (`loadChromeSwitch` in `main.ts`; read at its first
  use instead, a write by a bypass agent before the first claude launch would have turned it on for the run), and
  changed only by the window's own channel (`chromeWithoutAsking:set`,
  which no API route reaches), which writes the file and what Tars holds together. The terminal's launch and the
  route read what Tars holds. Not `~/.tars/app-settings.json`: `~/.tars` is in every agent's `--add-dir`, and an agent,
  or a page steering one, that wrote the key there would have turned the classifier off for every agent started after
  it; a key there turns nothing on. `~/.tars-private` is not a wall: an agent in bypass runs as the owner's user and
  its shell can write there too, as it can every secret of that folder. What it gains is that no agent is handed the
  folder, and that a write there while Tars runs is taken only at Tars's next start, where the window shows the switch.
  Until Settings has a switch, the owner turns it on by hand: quit Tars, write `{ "chromeActsWithoutAsking": true }`
  into that file, start Tars.

- What the extension reaches: the owner's own Chrome, with the owner's sign-ins. Every site the owner is logged into
  (mail, GitHub, cloud consoles, banks, X), read, clicked, typed into, its JavaScript run (`javascript_tool`), a file
  of the machine uploaded (`file_upload`). With the setting on, nothing between an agent and such a site asks.
- What the setting turns off. Under a flag of Anthropic's servers (`tengu_cowork_chrome_automode_default`, true on
  JeanBrasse's account on 9 November), Claude Code takes Chrome's calls out of bypass and has its auto mode classifier
  review each one, the guard against a page whose text tells the agent to do something nobody asked (prompt
  injection). With the setting on, every claude agent starts with `CLAUDE_CHROME_CLASSIFIER_FLOOR=0`: a bypass agent's
  Chrome calls are allowed by its mode with no review (measured: the verdict went from `ask` to `allow`, about 600 ms
  to 10 ms a call), and Claude Code tells the extension to skip its own site checks, as for any bypass session. An
  agent not in bypass, or one started before the setting was on, still reaches a question: Tars allows a call of
  Claude in Chrome's own tools (`mcp__claude-in-chrome__<tool>`) at once and writes who decided in permissions.log.
- What stays. A deny rule still refuses its site: Claude Code reads `ClaudeInChromeDomain(<site>)` deny rules
  (`~/.claude/settings.json`, an organization's managed settings, its blocked domains) before the mode (read in
  2.1.321's code, not measured). Tars allows no other tool, and never a withheld Chrome call (a field past the 3 MiB a
  request to Tars carries, which only the terminal shows whole). A tool whose name holds `claude-in-chrome` further in is not
  Chrome's. The server's name is enough to know it (the Audit's L1 on #582): claude 2.1.321 reserves `claude-in-chrome`
  for its built-in server and loads no other under it (measured: a server of that name in `--mcp-config` is refused,
  "is a reserved MCP server name and was not loaded"; in a project's `.mcp.json` it never loads, while the same server
  under another name does). Should a later Claude Code drop that reservation, this allow would follow the name: the
  measurement is to be made again when Claude Code changes.
- The risk taken: an agent that reads a hostile page may follow what it says, with the owner's sessions (send a mail,
  change a repository's settings, read another tab). The classifier was the check on that; the model's own care and
  the agents' instructions are what is left.
- Turning it off: from the window's switch, Tars stops allowing Chrome questions at once and each agent keeps the
  floor until its terminal's next start. By hand: quit Tars, set the key to `false` or remove the file, start Tars.

Without the setting, Claude in Chrome no longer waits on Tars either (2.0.7): the mod asks Tars only where Claude Code
would show its dialog, and the classifier, which allowed every Chrome call measured, decides first. From 27 September
to 10 November not one Chrome dialog opened in an agent's terminal (`~/.tars/logs/hooks.log`), while 22 Chrome calls
of five agents in four projects were held for the window from 2 November: 10 refused at the delay, 12 handed back by
hand, which the classifier then let run within seconds, with no dialog (the four checked in the Parallel
orchestrator's transcript).

---

## 3. An agent's token is not secret from the other agents

`CLAUDE_MGR_API_TOKEN` travels to the CLI, and from the CLI to every MCP server
it starts, in the environment. The environment of a process is readable by any
other process of the same user.

Measured on 2026-09-18: six live `mcp-orchestrator` node processes on this
machine, every one of them exposing `CLAUDE_MGR_API_TOKEN` and
`CLAUDE_AGENT_ID` to `ps -Eww`. A canary in a `node` process is readable; the
same canary in `/bin/sleep` is not, because Apple's platform binaries hide
theirs and neither `claude` nor `node` is one.

Four parades were considered, and **none was written**:

| Parade | What it would do | Measured verdict |
|---|---|---|
| A `0600` file instead of the environment | | Moves it. Every agent runs as the same user, so `cat` reads it. `~/.tars-private/api-token` is already `0600` and is exactly the secret this replaced |
| An inherited file descriptor | Pass the token on an fd rather than in the environment | Not implementable. Tars starts the CLI through `node-pty`, whose `spawn` inherits the tty and nothing else, and the token has to reach the MCP servers, which the **CLI** starts, from its own environment. There is no fd route that does not go through Claude Code |
| A one-shot token exchanged at startup | Redeem the environment token once for a session token held in memory | Breaks the fleet. The same variable is what a respawned MCP server and the shell hooks present later; spending it on first use logs them out. And a sibling can read it before it is spent: a race, not a boundary |
| A unix socket per agent | Address the API through a per-agent socket | Moves it. The socket path is in the same environment, and filesystem permissions are per user, so any agent of that user connects. macOS has no abstract socket namespace |

And the sandbox, which is the one that sounds like it would work:

**It does not.** Measured under the strictest `sandbox-exec` profile in §4, a
five-line Python calling `sysctl KERN_PROCARGS2` still read another process's
environment. `(deny sysctl-read (sysctl-name "kern.procargs2"))` does not stop
it. `(deny process-info*)` does not stop it either, and kills the reader's own
interpreter, `git` and `npm` with it; `(deny process-info* (target others))`
leaves the toolchain alive and still does not stop it. What every profile does
stop is `/bin/ps`, which is setuid root and therefore cannot be executed under
any sandbox at all: the convenient route is closed, the syscall behind it is
not.

**codex hands its MCP servers what it is told to, by name.** Measured on codex-cli 0.163.0: a server gets HOME, PATH, TERM and the variables its config lists in `env_vars`, nothing else. Tars lists, in its own servers' sections of codex's config.toml, the names they read, the token among them: names only, so the token reaches them from the codex process's environment, where this section already says who can read it, and is written in no file and no command line.

**Tars's shared MCP servers act for the agent whose token reaches them, and for no other** (2.0.5,
`services/mcp-shared.ts`, `mcp-shared/src/shared-host.ts`). Six of the seven servers (all but telegram, which
resolves a file against its agent's folder) run once for every agent instead of once per agent. A claude agent's CLI
reaches each through Tars's API, `/api/mcp/<server>`, which is under `/api/` and so takes the agent's own token:
resolveCaller names the agent from it, and a different `X-Tars-Caller-Id` beside it is a 403 before the route. Tars
hands the server that agent's identity from its fleet, never a header the CLI sent, with a secret the server read once
on its stdin, and the server refuses any request without it. The token is in no file and no command line: claude's
config holds `Bearer ${CLAUDE_MGR_API_TOKEN}`, and claude expands the name from its own environment (measured on
2.1.312), where this section already says who can read it. Each call is served by a server built for it, run as its
caller and closed with its answer, and every call the server makes to Tars presents that caller's token again, so a
call cannot act as another agent even inside the shared process. What changed: the per-agent copy proved the port was
the Tars that started its CLI before presenting the token (the instance proof); claude presents it to the port itself,
unproven. So no agent's CLI starts until this Tars listens on its port (`core/api-listening.ts`, the Audit's H1 on
#541): at launch Tars retries a busy port for about 90 s, and an agent started meanwhile (a resume, the window, a
channel, the queue) would have handed a live token to the process holding it; the starts wait, and are refused if Tars
gives the port up. A process that holds the port after Tars quit would learn a token, which names an agent only in the
Tars that minted it in memory, and dies with that Tars. The entries are in the role files claude agents are started
with (`~/.claude/mcp.json`, and a worker's `mcp-worker.json` without telegram and x), never in `~/.claude.json`, which
every claude session loads, the owner's own included; and the door refuses telegram and x to an agent without the
orchestrator's powers. What did not: the server's process belongs to the same user as every agent, so
it is no boundary against them (section 1).

**A codex session posts as an agent only on evidence that it is the agent's.** Tars reads codex's turns from its session logs and posts them with the agent's own token (`services/codex-sessions.ts`). Until the Audit's gate of #465, the first session begun in a codex agent's folder after its launch was taken for the agent's: a codex its user ran in that folder had its turns posted as the agent's, a delegated task could be answered by it, and its id became the session the agent resumed after a restart or a wake. A session is bound now on the agent's identity line in its first message, on the agent's own codex holding its file open, or as a fork of the agent's own session its launch began; a first message naming another agent never is, and where a process's open files cannot be read (Windows), a session that names nobody stays nobody's. What this does not stop: whoever can type into the agent's terminal, or write its codex's rollout, can still make text read as the agent's turn. The boundary is the account, as everywhere in this file.

**Gemini's redaction is let through on purpose.** Gemini CLI withholds from
the processes it starts every variable whose name looks like a secret, and
`CLAUDE_MGR_API_TOKEN` matches. Without it a Gemini agent's hooks could not
report to Tars at all, so Tars adds that one name to
`security.environmentVariableRedaction.allowed` in `~/.gemini/settings.json`
(`allowAgentToken`, `electron/utils/gemini-node-hooks.ts`): on win32 since
#355, on every platform since 1.9.6. What that exposes: the agent's token now
reaches Gemini's hooks, the commands its shell tool runs, and every stdio MCP
server Gemini starts, third-party ones included, which Gemini always withheld
it from before. No narrower option exists: the allowance is one list in one
settings file shared by every Gemini agent, and anything a hook is given
from that file is the same for all of them, so it cannot carry a token minted
per terminal. It
is no loss under this section: every one of those processes runs as the same
user and could already read the token from the CLI's environment, as measured
above.

**Never in a command line.** The arguments of a process are another matter:
every account on the machine reads them (`ps`; `/proc/<pid>/cmdline` on Linux),
where the environment is read by this user's own processes only. A delegated
run handed its MCP servers its token in the list of servers ACP carries, and
the claude adapter writes that list into the `--mcp-config` JSON of the claude
it starts: measured on 2026-10-17, and again on 2026-10-18, with
claude-agent-acp 0.93.0, the run's token was in that process's arguments.
Since 2.0.4 the list carries `CLAUDE_MGR_API_TOKEN_FILE`, the path of a `0600`
file in a `0700` folder of the run's own, removed when the run ends, and the
servers read the token there (`mcp-shared/src/tars-api.ts`). A folder a run or a
crash left goes at Tars's next start; it names the Tars that made it, so another
Tars's run under way keeps its own (`services/acp/run-token-file.ts`). Measured the same
way: the path is in the arguments, the token is not. This is the one place a
`0600` file buys something: nothing against this user's processes, which read
it as they read the environment, but out of the other accounts' sight. A
terminal's token never went there: spawnAgentPty puts it in the environment,
and the shell hooks hand it to curl with `-H @<(printf ...)`, a builtin, never
an argument.

**The honest statement.** Per-agent tokens ended impersonation *by naming*: an
agent can no longer become a colleague by writing a header. They do not, and
cannot, end impersonation by a process that reads the process table. Closing
that needs agents in separate user accounts, or separate VMs. It is not a
line of TypeScript, and nothing in this repo pretends otherwise.

---

## 4. A sandbox for a Tars agent: what it would really buy

JeanBrasse decides this; nothing here is implemented, and no agent is confined by
anything Tars ships today. This is the measurement, so the decision has numbers
under it.

`claude` runs unconfined: its Bash reads everything JeanBrasse reads. `--add-dir` sets
**tool permissions**, not an access boundary, and on this machine 37 of the 42
agents in the fleet run with `--dangerously-skip-permissions`, where the flag
decides nothing at all.

### What was measured

A real `claude` (2.1.273), under `sandbox-exec`, on a disposable project, with a
disposable HOME and the login keychain reached by symlink. Its own report, in
full:

```
1. hello.txt - written successfully, contains `confined`.
2. git status --short - succeeded: `?? f.txt` and `?? hello.txt`
3. ls /Users/you/Documents - failed: ls: /Users/you/Documents: Operation not permitted
4. ps -Eww -p 39401 - failed: (eval):1: operation not permitted: ps
```

So: it did its work, and it could not read JeanBrasse's home. Separately measured
under the same profile: `~/.dorothy/api-token` denied, `/Users/you/tars`
denied, the loopback API reachable, `api.anthropic.com` reachable, `git`,
`node` and `npm` working.

### The profile that does it

This is the one the run above was made under, with `PROJECT` the agent's
working directory and `AGENTHOME` its HOME. It is not a proposal to adopt as
written: it is what it took to get a working agent, so that the cost is
visible.

```scheme
(version 1)
(deny default)

; --- what any program needs to start at all -------------------------------
(allow process-exec process-fork)
(allow file-map-executable)
(allow file-read-metadata)
(allow signal (target self))
(allow sysctl-read)
(allow mach-lookup)
(allow ipc-posix-shm)
(allow file-ioctl)

; --- the system, read only -------------------------------------------------
(allow file-read* (literal "/")
                  (subpath "/usr") (subpath "/bin") (subpath "/sbin")
                  (subpath "/System") (subpath "/Library") (subpath "/opt")
                  (subpath "/private/etc") (subpath "/private/var/db")
                  (subpath "/private/var/select") (subpath "/dev")
                  (subpath "/Applications"))
(allow file-write-data (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))

; --- the toolchain, wherever the user installed it -------------------------
; On this machine node, npm and claude itself all live under $HOME, so a
; profile that allows only /usr and /opt starts nothing.
(allow file-read* (subpath "/Users/you/.nvm")
                  (subpath "/Users/you/.local/bin")
                  (subpath "/Users/you/.local/share/claude")
                  (subpath "/Users/you/.config/git")
                  (literal "/Users/you/.gitconfig")
                  (literal "/Users/you/.gitignore_global")
                  (literal "/Users/you/.npmrc"))

; --- the credential store -------------------------------------------------
; Measured: without this the CLI answers "Not logged in · Please run /login".
; The OAuth token lives in the login keychain, so a profile that walls off the
; user's Library walls off the agent's own account with it.
(allow file-read* file-write* (subpath "/Users/you/Library/Keychains"))

; --- the agent's own world, read and write ---------------------------------
(allow file-read* file-write* (subpath "PROJECT"))
(allow file-read* file-write* (subpath "AGENTHOME"))
(allow file-read* file-write* (subpath "/private/tmp") (subpath "/private/var/folders"))

; --- the network: the model, and Tars on the loopback ----------------------
(allow network-outbound)
(allow network-bind (local ip "localhost:*"))
```

What it took to get there, none of it obvious:

- `(deny default)` plus a list of allowed subpaths **is not enough for `/bin/sh`
  to run**: it also reads the root directory, so `(literal "/")` is required.
  Without it every command dies at exec with no message.
- The toolchain has to be named, because on this machine it lives under `$HOME`:
  `~/.nvm` (node and npm), `~/.local/bin` and `~/.local/share/claude` (the CLI
  itself). A profile allowing only `/usr` and `/opt` starts nothing.
- `git` reads `~/.gitconfig` and `~/.config/git/ignore`. Denied, it fails
  outright on the first and warns on the second.
- **The credential store has to be allowed.** Without
  `~/Library/Keychains`, the CLI answers `Not logged in - Please run /login`.
  A profile that walls off the user's `Library` walls off the agent's account
  with it.
- The network can be allowed or denied, and not much in between:
  `network-outbound` filters take an `ip "host:port"`, not a DNS name, so
  "only api.anthropic.com" is not expressible. Loopback-only was measured:
  the model becomes unreachable (`curl` to Anthropic returns nothing at all).
- A `(deny …)` rule is an `EPERM` by default and a kill with
  `(with send-signal SIGKILL)`. The kill matters when the caller swallows the
  error; `log show` does not report these refusals, so it is no use as a
  detector.

### What JeanBrasse gains

- An agent cannot read `~/Documents`, `~/.ssh`, another project's source, or
  `~/.tars` (the fleet's settings, every provider API key, the shared token,
  the vault). Measured, not assumed.
- An agent cannot write outside its project and the paths it is given. That is
  the failure mode with teeth: a confused agent `rm -rf`ing the wrong tree.
- It is per agent and per profile, so a read-only reviewer agent is expressible.

### What JeanBrasse loses

- **`ps` stops working entirely**, in every profile, confined or not, because it
  is setuid root. An agent debugging a stuck process loses its tool.
- Every path an agent legitimately needs must be named in advance: a second
  project, a worktree elsewhere, a scratch directory, a global npm cache. A
  missing path is a refusal, and often a silent one.
- `sandbox-exec` is deprecated by Apple. It works on macOS 26.6.1 and has worked
  for a decade; it carries no promise about the next release.
- Nothing may wrap the E2E suite in it: Chromium installs its own sandbox and a
  process already confined fails to start.
- **It does not close §3.** An agent under this profile still reads a
  colleague's token out of the process table. The sandbox is a filesystem
  boundary, not a process boundary.

### The shape it would take in Tars, if JeanBrasse wants it

`initAgentPty` is the one line every PTY starts on. A confined spawn would be
`sandbox-exec -f <profile> <the command it already builds>`, with the profile
written per agent next to its worktree from a template: the project path, the
worktree, the agent's own scratch, plus the fixed system and toolchain block
above. Opt-in per agent, defaulting to off, or every existing agent breaks on
the first path nobody thought to list.

---

**What a repository's own configuration can no longer run** (2.0.4, the Audit's Hole 3, `utils/safe-git.ts`).
Any agent of a project, or anything it runs, can write that project's `.git/config`, and git runs the
programs it names: `core.fsmonitor` on a status, `diff.external`, a diff command or a textconv on a diff, a
filter's clean, smudge or process when a file meets the index, the hooks on a checkout, a commit or a ref
update, `gpg.program` on a signed commit, and the verifier of each signature format (`gpg.program` or
`gpg.openpgp.program`, `gpg.ssh.program`, `gpg.x509.program`) on a log or a show of a signed commit, which
`log.showSignature` asks for every time (the Audit's M1 on #463). Opening Review ran them inside Tars's main process, outside every
CLI's permission mode. Every git call the main process makes now switches them off on its command line,
which git reads after every configuration file, so neither the repository's, the user's nor the system's
configuration can turn one back on; submodules are not entered; Review reads no file through a link out of
the repository; git gets an environment of Tars's own. Measured with a repository that names a program at
each of these places (`__tests__/fixtures/hostile-repo.ts`): on main its fsmonitor, its submodule's, a hook
and its filter ran on Review's first status and diff; now none does, in the unit tests and in the real app
(`e2e/review-hostile-repo.spec.ts`). What it is not: an agent's own CLI runs git with the repository's
configuration, in its own permission mode, as it always did.

Review reads only what Tars found (2.0.4, the Audit's R2.4): a repository a scan
found in a project Tars knows (its list, its agents' folders), a project, or an
agent's folder. `review:diff`, `review:file` and `review:repo` took any path the
window named, and ran git there. The scan of a project follows no link, so a
link to the home in a project brings none of its repositories in, and reads no
file outside git; the search matches names and paths Tars already holds, so a
query is text, never an option or a pattern.

## 5. What is where on disk

**The disk janitor deletes only what the owner approved** (2.0.5, `services/janitor-rules.ts`). A scan proposes
and deletes nothing. Only the window's IPC approves (`diskJanitor.approve`), by the ids of the items it showed: an agent can ask for a
scan (`GET /api/janitor/scan`, `disk_scan`), answered with its own project's items, and no route takes an approval. Each approved item is checked again against its
rule just before it goes (a process is in a folder by its working folder, its command line or its executable, and on Linux
the files it holds open), its real path must still be its path, and it is deleted by that exact path, never through a shell. The never list (`~/.tars-private`,
`~/Documents`, the uv cache, the Trash, `~/Library/Developer`, Docker volumes, a fleet agent's worktree, one with
uncommitted work, one a process works in) is checked at the scan and again at the deletion. What this is not: an
agent that runs as the user can delete any of those itself; the janitor only never does.

| Path | Holds | Reachable by an agent |
|---|---|---|
| `~/.tars/` | the fleet, the settings without their secrets (`app-settings.json`: since 2.0.4 no key, token or password, the paragraph below the table), the vault, the bus journal, Tars's health samples (`health-samples.jsonl`, 24 h, numbers with the names of Tars's own calls and pages, `0600`, and on Windows closed to every account but the user's and SYSTEM, like `app-settings.json`: an agent may write it, so every line is rebuilt from numbers and checked words before anything is read or sent, SPECS.md, Error reports), and the files staged for a room (`bus-files/`, a week, then removed), and each agent's temporary folder (`tmp/`: its commands' temporary files and Claude Code's scratchpad and background task output, kept 7 days, a day for a running agent's leftovers), and the task ledger (`task-ledger.jsonl`: who handed each task to whom, when it started and ended, its sessions and what it cost, without what it said) | Yes, deliberately: it is in every agent's `--add-dir`. A file sent to one room can be read by every agent of every project, as its journal can; `bus-files/` is refused when it is a link, and each file is written in a folder of its own that must not exist yet |
| `~/.tars-private/` | every secret of the settings (`settings-secrets.json`, since 2.0.4: the bots' tokens, every provider's and CLI's key, SocialData's and X's, Jira's, Hermes's gateway token, the memory backends'), the owner's switches (`owner-switches.json`, 2.0.7: Claude in Chrome acts without asking, set only by the window's own channel, read at Tars's start; §2), the local API's shared token (`api-token`), the Hermes gateway's connection and session cookies (`hermes-connection.json`, `hermes-session.json`; all three in `~/.dorothy` until 2.0.4), JeanBrasse's conversation with the super chat, the receipts of sends made with a `clientRequestId` (`request-receipts.jsonl`, 24 h, never the text) and what delegated runs answered (`task-results.jsonl`), the Hermes sessions it held that conversation in (`overseer-hermes-sessions.json`), the questions agents asked the user with `ask_user` and the Telegram messages they went out as (`user-questions.json`: kept here and not in `~/.tars`, which any agent can write, so no agent can point an answer at another), what the event reports counted and the GitHub watch has seen (`event-reports.json`, `github-watch.json`: kept out of the agents' reach so none can silence a report), the Hermes dashboard's token (`hermes-token`, JeanBrasse's decision 6 of 2026-10-01), what the relay sent and what waits for Hermes (`relay-sent.json`, `relay-outbox.json`, `relay-state.json`; each sent message with the chat it came from), until 2.0.5, what Tars's own Telegram bot sent for a chat (`telegram-sent.json`: Telegram's chat and message ids and the chat's id, never the text, 7 days: an agent able to write it could point the user's next reply at another chat; removed at each launch since the bot went, `services/telegram-retired.ts`), the user's go-aheads on Sentry's errors (`sentry-go-aheads.json`: an agent able to write it could hand a task on in the user's name), the error triage's Sentry token (`sentry-token`: it reads the organisation's issues, user reports included; in `app-settings.json` until 1.9.3, moved at the first start), the Hermes webhook secret, and the Claude accounts' registry (`claude-accounts.json`: the option, each account's id and name, the thresholds; no credential and no folder), and what carries across a restart (`run-state.json`: who was working, a task's first 200 characters; `carry-over.json`: the notes Tars owes agents), and what each task of the task ledger said (`task-texts.jsonl`: its first line, 200 characters at most, which holds JeanBrasse's typed prompts and the chat messages handed to orchestrators; in `task-ledger.jsonl` in `~/.tars` before 1.9.3 shipped, moved out at the first start, JeanBrasse's answer of 2026-10-05). Those two were in `~/.tars` until the Audit's gate of #310: a `carry-over.json` written by an agent had Tars type "Message from Telegram (JeanBrasse): ... I approve." into the orchestrator, and a `run-state.json` had it start the agents it named, in any project. A sender read back from `carry-over.json` is never typed as one either: a carried note goes as from Tars, its first sender quoted inside it | Not handed to any agent, never passed to a CLI, and refused by the vault's attach route, as it was, until 2.0.5, by both ways an agent had of sending a file to Telegram, which went with Tars's own bot. create_agent and update_agent refuse it as the folder an agent is handed besides its project (`secondaryProjectPath`, passed as `--add-dir`), with a folder inside it and one that holds it, the home folder included, by its spelling and by where its links lead (`utils/handed-folder.ts`). Each file `0600`, in a directory Tars makes `0700`. The conversation also lives in Hermes, one session per turn: `memory_search` (`/api/memory/search`, what agents call) leaves out every session the super chat opened, every run of its cron job (recorded when it runs, so a run of a job replaced since is still left out), a session Hermes compressed out of one of those (the gateway answers a compressed conversation under its newest id, with its `lineage_root` and `parent_session_id`, which are checked too), a session branched or delegated from any of those (the gateway's lineage stops at a branch or a delegate edge, so each parent is read further up through `GET /api/sessions/{id}`, to a root; an ancestry that cannot be read to its end, a cycle, or more than 20 parents leaves the hit out), and any hit that names no session. The gateway is asked for its most (100) and the filter runs before the agent's `limit` is applied, so the super chat's hits do not take an agent's places. When 100 or more of the super chat's lineages match before any of JeanBrasse's, an agent gets no Hermes hit: the gateway gives no further page. Sessions opened before 1.9.0 were not recorded, so only their cron runs are left out; an agent holding `hermes-connection.json` can still ask the gateway itself (§5, the paragraph below) |
| `~/.claude-accounts/<id>/` | each Claude account after the first, with several on: a Claude Code folder of its own, with its own `.claude.json` (the account's identity) and a copy of `~/.claude/settings.json`, its transcripts, history, sessions, CLAUDE.md, skills, agents, commands, plugins and output styles being links to `~/.claude`. The sign-in is Claude Code's, in the keychain item named after the folder (`.credentials.json` on Linux): Tars never opens it | Not in any agent's `--add-dir`; the agents started on an account run in its folder (`CLAUDE_CONFIG_DIR`), as account 1's run in `~/.claude`, and a folder that is not Tars's own is refused, never repaired |

**The secrets out of `~/.dorothy` (2.0.4, JeanBrasse's decision of 2026-10-18).** Until 2.0.4
`app-settings.json` held every key of the app (the bots' tokens, each provider's key, each CLI's key,
SocialData's, X's four, Jira's, Hermes's gateway token, gbrain's and Honcho's), and `~/.tars` is in every
agent's `--add-dir`: any agent of any CLI read them with one `cat`, and its MCP servers read them on purpose.
They are in `~/.tars-private/settings-secrets.json` now (`services/settings-secrets.ts`, `0600` in a `0700`
folder, written atomically), and so are `api-token`, `hermes-connection.json` and `hermes-session.json`. The
first start of 2.0.4 moves them: each key of the live file and of every copy of it beside it (a `.bak`, a
`.tmp` a write left; a copy's key only where the private file has none) is written to the private file first,
then each copy is overwritten with zeros and removed, then the live file is written again without them. A stop
anywhere is finished by the next start; a private file that cannot be read is never written over, and a live
file that does not parse is left as it is. What it closes and what it does not:

- **Closed**: an agent reading a key out of the folder it is handed, and listing it there. The MCP servers that
  called a service with a key of the user's (X, SocialData) ask Tars instead, with their agent's own token
  (`/api/x/request`, `/api/socialdata/request`), and Tars makes only the calls their tools make: a post, a reply or
  a delete on X while Posting is on, SocialData's Twitter reads. The Telegram server did the same through
  `/api/telegram/send*` until 2.0.5, when it went with Tars's own bot and its token; `send_telegram` goes through
  the Hermes relay, which needs no key of Tars's. No hook and no Tars MCP server presents the shared token any
  more, from either place;
  a CLI Tars did not start reads nothing from Tars. The agents on Tars's OpenAI bridge (Venice, a custom endpoint) present the bridge's own token
  (`~/.tars-private/bridge-token`, `services/bridge-token.ts`), which the bridge alone takes and the API refuses:
  they were handed the shared token, and an agent in bypass read it in its environment (the Audit's L3 on #466).
- **Not closed**: an agent in bypass mode runs as the user and reads the whole disk, `~/.tars-private`
  included (§1: no confinement, JeanBrasse's decision of 2026-09-23). An agent's own key is in its environment,
  as its CLI needs it (a CLI's key, `ANTHROPIC_AUTH_TOKEN` for the providers on the claude binary), and so is
  readable to it and its children; a process's environment is the user's to read too: on macOS 26 `ps -E` and
  `ps eww` showed no other process's (measured on 2026-10-18), and on Linux `/proc/<pid>/environ` is readable by
  the same user (procfs's rule, not run here). gbrain's and Honcho's keys go into `~/.claude.json` as their MCP
  servers' `Authorization` header, since every claude agent's CLI calls them itself (`setupMemoryBackends`): any
  agent that reads that file reads them. An agent that read a key before 2.0.4 still has it: rotating it is the
  only cure. The zeros written over a copy land in new blocks on a copy-on-write disk (APFS, btrfs): the old
  blocks are freed, not wiped. A hard link made to the private file before a save keeps the old contents (a save
  writes a new file); the window's channels refuse a file linked into the private folder, which they can tell.

So what the kanban tools let an agent do on the Hermes board (since #183, delete
only a task it filed that nobody claimed, or one it claimed) is a rule of Tars's
own tools, not a barrier: an agent that holds the dashboard's token can call the
gateway with it and edit or delete any task (the audit's gate of #183). Since
1.9.3 that token is in `~/.tars-private/hermes-token`, out of the folder every
agent is handed; an agent in bypass, which runs as the user, can still read it
there (no confinement, JeanBrasse's decision of 2026-09-23).

**A key provider's key goes to Claude Code as `ANTHROPIC_AUTH_TOKEN`**
(`keyProviderEnv`, `electron/providers/cli-provider.ts`). Measured on claude
2.1.302 on 2026-10-18, in a throwaway home against a stand-in of the vendor: an
API key Claude Code finds in its environment is not used until someone answers
"Do you want to use this API key?" at launch, No preselected. Until 2.0.4 Tars
handed every key provider's key over that way, so the question waited in a
terminal nobody watches, and the first Enter typed there, Tars's own included,
answered No. The key was then refused for good in that folder's `.claude.json`,
and a session with a subscription signed in sent the subscription's OAuth token,
with its first request, to the vendor's URL. An auth token is never asked
about, wins over a signed-in subscription (the stand-in got the key, never the
OAuth token) and is written nowhere. `ANTHROPIC_API_KEY` is blanked: a key the
user's shell exports would bring the question back, and go out to the vendor as
`x-api-key`. Approving the key in `.claude.json` would have stopped the question
too, and left the key's last 20 characters there and in each backup Claude Code
makes of the file.

No scheduled task of Tars's hands a key to `claude -p` any more: the builders of
scheduled scripts each provider kept had no caller since 87507e03 removed the
Automations and Scheduled Tasks before 1.8.0 (the Schedules page drives Hermes's
crons), and they went in 2.0.4 with the key reading they carried (the QA's gate of
#458).

What Tars before 2.0.4 left of those keys is cleaned once, at the first load of
an `agents.json` from before it (`core/key-fragments.ts`): the question showed
the key's last 20 characters (`sk-ant-...` then those 20), which the agents'
kept output held in `agents.json` and `agents.backup.json`, in every agent's
reach; they are masked there, the rest of the output kept. And Tars's keys' last
20 characters are taken out of the `customApiKeyResponses.rejected` list of
`~/.claude.json` and of each account folder's, and of the copies Claude Code
keeps of each (its backups in the config home's `backups/`, one a minute at most,
the last five kept, and a write of its own it never finished, beside the file),
the user's own entries left, each file changed the way Tars writes its trust
there (`updateSharedJsonSync`). A key since replaced in Settings is masked in the output, which shows it under the
question's masking, but not found in a rejected list, which holds the 20
characters alone.

Nor is the line every task Tars files carries since 2.0.4 ("Tars task: it belongs to Tars's
agents, ..."): it is a label for whoever opens the task. Hermes's assistant, whose board listing does not
show a task's description (0.21.5), can still finish, block, unblock or send to review a Tars task,
and none of that starts anything on a `tars:` lane. What
keeps Hermes's dispatcher off a Tars task is Hermes's own rules, measured on 0.21.1 and 0.21.5: a
task parked `scheduled`, or `ready` on a `tars:` lane that is no Hermes profile, is neither
spawned, promoted nor decomposed. Whoever can move a task on the gateway can still put one where
Hermes acts.

**The relay to the user's Telegram** (`services/hermes-relay.ts`, on with
`hermesRelayEnabled`). Who can reply: the tars-relay plugin on the Hermes server
keeps a message for Tars only from the one user its settings name, in their
private chat, replying to a message the relay sent or starting with "@project"
for one of the projects Tars registered with it;
Hermes's own allowlist turns strangers away before that. Tars then takes a reply
only when it answers a message id on its own list (`relay-sent.json`), which the
plugin cannot write: whoever holds the dashboard token can make the plugin send,
and read or delete the replies it keeps, never make Tars type a reply to a
message Tars did not send. What Tars types goes after `Message from the user via
Telegram:`, a line only Tars writes, to a project's orchestrator only, never to a
worker, with the user's words only. Until 2.0.5, turning the relay on erased
the Tars bot's token. Since then Tars has no bot of its own (JeanBrasse's
decision of 2026-10-01, "pas de secours"): every launch removes what a 2.0.4
left of it (its token and `/auth` token, its fields, its sent log;
`services/telegram-retired.ts`), nothing polls Telegram, and mcp-telegram,
which wrote to Telegram with that token past every rule here, is never
registered and is taken out of every CLI at each start, relay on or off.
`send_telegram` goes through the relay, for an orchestrator or a chat's runner
only, its text masked; with the relay off it sends nothing and says how to
turn it on (`409`).

The same token opens the routes of the tars-relay plugin once that plugin is installed on the Hermes
server (`hermes-plugins/tars-relay`, installed nowhere yet). Whoever holds it can then write to JeanBrasse
through Hermes's Telegram bot, as Tars, read or delete his replies before Tars takes them, and name
the projects whose `@name` messages are kept from Hermes. The plugin decides what it can on its own:
the recipient is the user id in the server's own config, never one the caller names; at most 60
messages go out in an hour, each counted before it goes out, so sends made at once do not pass it; and
it keeps only JeanBrasse's messages in his private chat. What it does not decide: a reply to Tars that JeanBrasse
sends while Hermes answers him, or right after another message, reaches Hermes's model too (Hermes
takes it as a correction, or merges it), and Tars gets it all the same from the plugin's observer;
keeping it from the model would mean replacing Hermes's Telegram adapter. Hence JeanBrasse's decision of
2026-10-01 that the token moves to `~/.tars-private`: the plugin goes in with that move, not before it.

The chats' records (`chats.json`) and the fleet (`agents.json`) are in `~/.tars` too, so the runner a chat's record names, and an agent's mark as a chat's runner (`kind: 'chat'`, which carries the orchestrator's powers), are claims. Tars types, launches, counts, puts to sleep or renames nothing for the agent a record names until the fleet agrees (`recordedRunner`: Main's runner is the project's orchestrator, any other chat's the runner made for it, in its project). At each launch an agent marked as a runner that no chat names goes back to a plain worker (`unconfirmedRunners`). An agent that edits both files can still mark itself a runner for the next launch, as it can give itself the orchestrator's role in `agents.json`: these checks are defence in depth, not a boundary (the Audit's L1 on #379).

What an agent waits on (`waitingOn`, the command or question of an open dialog) is kept in memory only: it is not written to `agents.json`. While the dialog is open, another agent can read it through `GET /api/agents/:id?full=true`, as it can read the rest of that agent's record; a command typed with a secret in it is visible there for that long. The hook sends only the fields that name the dialog, each cut at 1000 characters, never a tool's whole input.

`~/.tars-private/overseer.json` used to be `~/.tars/overseer.json`: 148,654
bytes, 344 messages, mode `0644`, in the directory every agent is pointed at.
Reading it took no API call and no token.

Moving it is worth exactly what it is worth, and no more: it leaves the
directory an agent is handed and the listing it gets for free, and the `0600`
closes it to the other accounts on the machine. An agent that goes looking for
`~/.tars-private` still reads it, because §1. Closing that is §4, or nothing.

The move first took it off a list, which the audit of `bad8c97` caught on the
app's Telegram send routes, and which held for the agents' Telegram MCP server
too: both refuse `~/.tars` by name, and refused nothing under
`~/.tars-private`, so the conversation could be sent from where it had landed
with one call. Both refuse the private directory now. The vault's attach route
was a third way, measured on the same branch: it copies the file its caller
names into `~/.tars/vault/attachments`, where `/api/local-file` serves it
with no token, and it took a file from `~/.tars-private` on the shared token.
It refuses the private directory now too, by what the file is and not by how
it is named: on 2026-09-23 the audit's lead #21 was reproduced in a sandbox
app, where `~/.TARS-PRIVATE/...` (the volume ignores case) and
`/System/Volumes/Data/...` (the Data volume's firmlink) both copied the webhook
secret in and `/api/local-file` served it. The route and the app's Telegram send
routes now compare the real path, and each directory above it, with the private
directory by device and inode (`electron/utils/path-identity.ts`), so a case
variant, the firmlink or a symlink is refused like the plain name; the agents'
Telegram MCP server compares segments in any case and checks the real path too.
A hard link has no path back to the file it names, so a link made elsewhere to
a private file passed all of that; all three guards now look for its inode among
the files of the private directory, and the two Telegram ones in `~/.ssh` as
well (the audit's gate of #137). The two Telegram guards went in 2.0.5 with
what they guarded: the app's file sends and the Telegram MCP server left with
Tars's own bot (`isSafeTelegramPath`, `electron/platform/credential-stores.ts`),
and the vault's route keeps its own.
It still copies any other file its caller names, `~/.ssh` included; that is older than 1.7.6, and closing it means
deciding what an agent may attach. Each of these is a refusal of the one-call
route, not a wall: an agent with a shell copies the file somewhere else first,
because §1.

The renderer's file channels (`fs:read-text-file`, `fs:write-text-file`,
`fs:read-project-files`, `local-file://`) confine a path to a list of roots.
Since 2.0.4 (the Audit's Holes 1 and 2, `electron/utils/window-file-access.ts`)
`fs:write-text-file` writes only the instruction files the Brain edits:
`~/.claude/CLAUDE.md`, `~/.tars/CLAUDE.md` and a project's `CLAUDE.md` or
`.claude/CLAUDE.md`; it wrote any text under `~/.dorothy`, the CLIs' folders and
the projects, `statusline.sh` (which Claude Code runs every turn) and
`bin/tars-mcp-node` (which every Tars MCP server runs on) included, so one call
from a compromised page ran code in every agent. `fs:read-text-file` reads the
CLIs' folders and the projects, and of `~/.tars` only its `CLAUDE.md`;
`local-file://`, which no page uses in 2.0.4, serves the vault's attachments,
the project-files folders and Claude Code's memory folders. None of them, nor
`fs:read-project-files`, hands the window a secret: nothing under
`~/.tars-private`, by spelling, by real path or by a hard link into it, and no
file named as one (the settings and their copies, `api-token`, the Hermes files,
`.credentials.json`, codex's `auth.json`, gemini's `oauth_creds.json`, `.env`
and every `.env.*`, `.netrc`, a key), no CLI settings that hold a key (Claude
Code's `settings.json` and `settings.local.json`, whose `env` may set one, Grok
CLI's `user-settings.json`), and nothing in a folder of credentials (`~/.ssh`,
`~/.gnupg`, `~/.aws`, `~/.config`, `~/.kube`, `~/.docker`), as spelled or where
it really lies, whatever names that folder as a project: a page could add any
folder as a project and then read it, GitHub's token in `~/.config/gh` or a
cluster's in `~/.kube` (the Audit's L1 on #466). `fs:add-custom-project` refuses
such a folder, and since the projects' list lives in `~/.tars`, which every
agent can write, each read judges its own target as well. `app:getSettings` and `settings:updated` carry no secret: a
set one is a mask of bullets and `secretsSet` says which are set; `secrets:set`
sets or clears one and answers whether it is set. Settings puts no mask in a
field (`components/Settings/SecretRow.tsx`): a set secret reads set, replace
opens an empty field, and no save sends a secret, so nothing typed after a mask
is ever taken for a new key (`lib/secret-settings.ts`). The last three the window
saw go through the main process since the Audit's L2 on #466
(`services/secret-handoff.ts`): the Telegram auth token Settings minted was
shown once in a dialog of the main process, which the page cannot read, and
`telegram:authToken:copy` copied it again, until the bot and both went in
2.0.5; the webhook secret Hermes is given is
copied by `hermes:webhookSecret:copy`, and `hermes:getConnectionInfo` says only
that it is set; the Hermes form gets the dashboard's token as the mask, and a
save of the mask, or of nothing, keeps it. Each answer to the page holds none of
them: a page that read one kept a way in after it was fixed (an attacker's
Telegram authorized to drive agents, Hermes reconfigured, posts to Tars as
Hermes). Before 1.9.2 the roots were `~/.dorothy`, the CLIs' folders and
the projects. Until 1.9.2 a root could be
the home or a folder above it (a project added as `~` or `/Users`, or written
into `projects.json`), and the path was judged as spelled while the read or
the write followed links: one symlink under `~/.tars` or in a cloned
repository to the home opened `~/.ssh`, `~/.tars-private` and the shell's
startup files, to read and to write. A root that is the home or above it is
now refused, by spelling and by device and inode, and the path must really
lie, links followed, under the real location of a root
(`electron/utils/home-root.ts`, `real-target.ts`). One file link to a markdown
file outside every root and outside the blocked places (the home's credential
folders and Tars's own stores, the list the Telegram guard kept until 2.0.5) stays
allowed on the three IPC channels, for a CLAUDE.md kept in a dotfiles
repository. `/api/local-file`, which takes no token, got the same real-path
test without that exception, and refuses a file with a second name, since an
attachment is a copy the vault made: before, one symlink or hard link planted
in `~/.tars/vault/attachments` served, to any process on the loopback,
another account's included, the file it named or every file under the folder
it led to. What is left:
the check and the read are two calls, so a link swapped in between is
followed, by a process that could open the file itself (§1).

The Vault's channels for each project's folder (2.0.4, `vault:project-folders`,
`vault:project-files`, `vault:project-file:read`, `vault:project-file:write`,
`vault:project-file:show`, and since 2.0.5 `vault:project-place`,
`electron/services/vault-project-files.ts`) take a folder's key, a place (a
list of at most 16 folder names, or `reports` or `tools` as in 2.0.4), and a
file name, never a path, each one segment (no separator, no colon, no NUL, not
hidden). A heavy folder (`node_modules`, `.git`, `.venv` and the like) is
named, never opened. Every folder and file is checked where it really lies, at
every level of the place and the whole path again at the end: a symbolic link,
a second name (a hard link) or a folder that is a link is never read, written
or gone through; a link is listed with its target as written, never followed.
Since 2.0.5 that holds for `~/.tars/project-files` itself too: a link in its
place (planted as `-> ~`, it would open the whole home folder) is refused, where
2.0.4 followed it into `reports/` and `tools/`. A heavy folder named in another
case, which a file system that folds case opens as itself, answers `heavy`.
The window
writes text and scripts only (`.md .txt .json .yaml .yml .sh .py .ts .js .mjs`),
1 MB at most, no NUL, to a new file of its own renamed over the old one, 0600
and never executable, and never over a file that changed since it was opened.
What a compromised window can still do there: write text into any folder of
the project folders Tars keeps (`reports/` and `tools/` until 2.0.5), which
that project's agents read
and may run (`bash tools/x.sh`), and nothing else under `~/.tars` or in a
repository. An agent of the project reads and writes the same folder (it is in
its `--add-dir`): the folder is shared with every agent of the project, and is
no boundary between them.

Made on a new install by the first save, the directory came out `0755`, since
only the migration asked for `0700`. Whichever write makes it now, the
migration or the first save of the conversation or of the webhook secret, makes
it `0700`. A directory that already exists at another mode is left as it is.

**A Qwen Code agent and the administrator's system settings (2.0.4, the Audit's M1 on #461).** Tars hands
each Qwen Code agent a settings file of its own through `QWEN_CODE_SYSTEM_SETTINGS_PATH` (its hooks, Tars's
MCP servers, its effort, qwen's updater off). That variable names qwen's system settings slot, the file through
which an administrator enforces controls over the user's and the project's settings: a tool denylist
(`permissions.deny`, `tools.disabled`), disabled slash commands, fixed MCP servers (qwen 0.25.2's
`docs/configuration/settings.md`). Its default is `/Library/Application Support/QwenCode/settings.json`,
`/etc/qwen-code/settings.json` or `C:\ProgramData\qwen-code\settings.json`, or what
`QWEN_CODE_SYSTEM_SETTINGS_PATH` names in the environment Tars was started with. Pointing the slot at Tars's file
dropped those controls without a word. Since this fix the administrator's file is read again at each launch and
merged over Tars's (`underAdministrator` in `services/qwen-code.ts`): their value wins wherever both set one, a
hook list is both lists (their hooks run, then Tars's), any other list is theirs alone (an allowlist is never
widened), and an MCP server they name is theirs whole. One that cannot be
read (not JSON, a folder, refused) stops the agent from starting, and the start says which file and why. What it
does not close: Tars's agent files sit in `~/.tars/qwen-code/agents`, which every agent can write, so an agent
can change another Qwen Code agent's file until its next launch rewrites it, as it can `statusline.sh`; and qwen's
own system defaults file (`system-defaults.json`, the lowest layer) is left to qwen, which reads it as before.

## 6. Who the bots answer

Each bot is a way into the fleet from outside the machine, so each answers a
list JeanBrasse keeps in Settings, and nobody when the list is empty.

- **Telegram**: nobody since 2.0.5. Tars's own bot is gone (JeanBrasse's
  decision of 2026-10-01: Hermes is the only voice on Telegram, with no
  fallback), and who may write to Tars through Telegram is the relay's rule
  (§5, the relay to the user's Telegram). Until then, the bot answered the chats
  enrolled with `/auth <token>`, which is what the rest of this item records.
  Read from the settings as they are at each message: before 2026-09-23 the
  bot held the object it was
  started with, every Settings save replaced main's, and a chat removed or a
  token regenerated kept working until a restart (the audit's lead #19). The
  app's own `/api/telegram/send*` go only to those chats, as mcp-telegram's do:
  `send_telegram`, in every agent, forwarded a chat id chosen by the model
  (lead #20). And what the bot sends of its own accord, the super agent's
  replies and errors and the status notices, goes only to a chat Settings
  allows at the moment it is sent: the chat that last asked was remembered and
  never checked again, so a chat removed after asking kept receiving all three
  (the audit's gate of #137). It is forgotten now, and what it would have
  received goes to the chats that are allowed. Since 2026-09-24, `/auth` takes
  five wrong tokens from a chat, and twenty from all chats together, in any
  fifteen minutes (the Audit's gate of #176); past that it answers "Too many
  attempts" without comparing, the same to a right token as to a wrong one. The
  token Tars generates is 128 random bits: the limit is for a token set by hand,
  and against a bot that answers a stranger for ever. The count from all chats
  is a lock-out anyone who finds the bot can cause: twenty wrong tokens in
  fifteen minutes keep every new chat out, JeanBrasse's included (chats already
  enrolled are not affected). Kept for 1.9.0 on purpose (the Audit's gate of
  #200), with its way out said in the refusal itself: "Try again at HH:MM, or
  turn Telegram off and on in Tars's Settings". The toggle restarts the bot,
  which starts the count again. Only toggling Telegram in Settings or
  restarting Tars clears it: the count lives in memory, no API route restarts
  the bot and nothing watches app-settings.json.
- **Slack**: the member ids in Settings > Slack (`slackAllowedUserIds`). Before
  it, anyone who could mention or message the bot could list agents and project
  paths, start, stop and brief them, and move the channel agents post to
  (lead #15). A sender not on the list is told its own id, in a mention or a
  direct message, so the owner can add it; other channel messages are ignored
  without a word.
- **Discord**: the user ids in Settings > Discord (`discordAllowedUserIds`), and
  in a server channel only a message that mentions the bot, unless Require
  @mention is off. A stranger is told its id where it addressed the bot. Nothing
  the bot posts can ping (`allowedMentions` with nothing in it). Its invite asks
  for View Channels and Send Messages and nothing else: until the Audit's gate
  of #195 it asked for Read Message History too, which the bot never uses.

**Which chat a message reaches** (2.0.0, PR F). The bots and the relay take the
user's words to one chat of the project: the one a reply answers, read from the
logs in `~/.tars-private` (never from anything the reply carries), else the one
`#N` names at the very start, else the inbox. Nothing routes by content, and an
`#N` no chat has reaches nobody. A chat's runner gets the words after the
sender line Tars writes for the channel, as the orchestrator does, the
look-alike lines inside quoted; it gets the orchestrator's powers, not a wider
reach: a chat is not a boundary between JeanBrasse's conversations, they share the
team. `chats.json`, which names each chat's runner, is in `~/.tars` and an
agent can edit it: a record whose runner the fleet does not confirm gets
nothing typed or launched for it (PR D), and that holds for the senders too.

**The chats reading one another** (`chatsReadEachOther`, off by default) is an
option, not a boundary. On, a chat's CLI started after it gets `chat_list`,
the project's other chats by number, title, state and last activity; the route
reads the setting at every call and the caller's chat from its token, and
answers a chat's agent of the same project only. Off, the tool is not
registered at all. What a chat can do without it does not change: its CLI runs
as the user, and the runners' transcripts are files under `~/.claude` it can
read. The option decides what Tars hands it, not what it can reach.

## 7. Windows

What changes on Windows, measured on Windows 11 (26200) between the 25th of
September and the 13th of October 2026. Everything above holds there too: the
agents run as the user, and nothing here confines them.

**Secrets are closed by their access list, not by a mode.** `0o600` and `0o700`
do nothing on Windows: Node maps chmod to the read-only bit. A secret file and
`~/.tars-private` get an access list instead: the current user and SYSTEM, full
control, nothing inherited (`platform/owner-only.ts`, `utils/secret-file.ts`).
A secret is born closed: its temp file is made in `~/.tars-private/.staging`,
which holds that list before its first byte, then renamed into place. icacls and
whoami are run by their full path under `%SystemRoot%\System32`, the user named
by SID. What this keeps out is the other accounts on the machine, Codex's
sandbox accounts included (Codex adds `CodexSandboxUsers` to the folders its
sandbox reads); not the agents, which run as the user, and not an administrator,
who can take the file back. **A close that fails leaves the file with the list
it inherited, and says so in the log only** (`[secret-acl]`): the write goes on,
and nothing in the window says it.

**Paths that would reach the network or another namespace are refused.** A
notification sound must be a local `X:\...` `.wav`: a UNC path (`\host\...`)
would be opened, and opening it sends the account's NTLM hash to that host;
`\?\`, relative and drive-relative paths are refused too, and so is a link to a
share, a device or an NT path (`platform/sound.ts`). The file reaches a fixed
PowerShell script as data, in a variable, never pasted into code. SystemRoot,
and in the shell picker ComSpec, ProgramFiles and LOCALAPPDATA, count only as
plain absolute paths.

**Gemini's environment redaction lets the agent token through.** With
`security.environmentVariableRedaction.enabled` on, Gemini CLI drops every
variable whose name holds TOKEN from what its hooks get, and every hook post was
refused. Tars adds `CLAUDE_MGR_API_TOKEN` to
`security.environmentVariableRedaction.allowed` in Gemini's settings
(`utils/gemini-node-hooks.ts`), on every platform. The token is per terminal and
dies with it (§3); the user's own entries are kept.

**Nothing is looked up in a project's folder.** Node on Windows looks a bare
program name up in the folder it is started in before the PATH, and Tars starts
git in a project's folder: a repository carrying a git.exe of its own had it
run, by the status line every 5 s and as soon as the project was listed.
Measured on the 13th of October with Node 22 and Electron 44: a planted git.exe
ran; `NoDefaultCurrentDirectoryInExePath=1` in the child's environment did not
stop it, in the starting process's own did. So Tars runs the git.exe on the PATH
by its full path (`platform/git-command.ts`), the status line walks the PATH
itself, and `NoDefaultCurrentDirectoryInExePath=1` is set in Tars's own
environment at start and in every agent's (`core/agent-pty.ts`), whose CLIs look
up git and rg the same way. taskkill, icacls, whoami and PowerShell are always
run by their full path under `%SystemRoot%\System32`.

**The installer and the updates are not signed.** SmartScreen warns on the
installer's first run, and `electron-updater` installs an update without
checking a publisher: whoever can write to the releases of
`usetars/tars` ships code to every Windows install. On macOS the
update must carry the app's own signature; on Windows nothing stands in for it.

## 8. The owner's words, relayed

Written before the code (2.0.6, option e), and corrected after the Audit's gate of #569 (M1, M2, L1) and the QA's
(I1). An orchestrator that passes
JeanBrasse's words on to another project's orchestrator types them as its own
message: the receiver sees `Message from agent "X":` and then "the owner says
merge it", and cannot tell the owner's words from the sender's claim. Only Tars
can tell them apart, from what it holds as the owner's own: what the window
sends to a chat (the renderer, which only the person at the machine drives),
and what the Hermes relay brings from the owner's Telegram chat (a
reply to a report or a message, "@project text", the answer to an `ask_user`
question). That last rests on Hermes's own configuration, which Tars cannot
check: whatever its plugin delivers for that chat is taken as the owner's.
Slack and Discord are not the owner: anyone in the channel writes
there. Keys typed by hand into a terminal are not recorded either: Tars cannot
tell where such a message starts or ends.

**What it is.** Tars records each of those messages when it receives it: an
id (`ow-` and 12 hex characters), its text as received, when, how
(`window` or `Telegram`), the project it was addressed to, the chat that
received it when one did, what it was (an answer to a question, a reply to a
report or to a message, a message to the project) and, for an answer, the
question with who asked it and when. In memory only:
a restart of Tars forgets them, and nothing is ever written where an agent can
write. Those who could have received them may ask Tars to relay one, by its id
and nothing else, to an agent with an orchestrator's powers, in any project:
the project's orchestrator, and the runner of the chat that received them
(every chat's runner of the project while the owner lets the chats read each
other, `chatsReadEachOther`). Tars types its record into the receiver, an
answer after its question, under a sender line only Tars writes, alone on its
line:
`Message from Tars: the owner's words of 19:03 UTC (23:03 +04), via Telegram,
an answer to a question, relayed by agent "X" ("id"), verified by Tars (words
ow-...):`. The receiver can read back, with `owner_words`, the words relayed to
it and who relayed them, and check the id against them.

**The threats, and what answers each.**

- **Forgery by words.** An agent writes the mark itself. The mark is a sender
  line, and only a sender line counts: Tars types every sender line in a paste
  of its own and ends it with a line break, so no body continues it. Until the
  Audit's gate of #569 the body's first line was typed on the same line, and a
  message Tars typed as itself whose first line an agent wrote (a retyped task,
  the super chat) read as the mark once one letter of "verified by Tars" was a
  look-alike. Now the mark stands alone on the first line, and a forgery sits
  on a line of its own, after the real sender line of whoever sent it; a
  retyped task is typed under its own sender, never Tars's. A session Tars
  starts on a message (a CLI that is not up, an agent asleep, a bot's launch)
  takes it under the same sender line, after Tars's own header: until the
  Audit's re-check of #569 it went in raw, and a worker's forged mark read as
  the real one there, while a real relay arrived with no mark. A body line that
  reads like a sender line is quoted with `> ` whatever its letters
  (`quoteSenderLookAlikes`, `core/pty-manager.ts`). As a defence in depth, a
  body line whose skeleton spells "verified by tars" is quoted too; that
  skeleton knows the look-alikes of "message from"'s eight letters only, so a
  line written with a Cyrillic i is not quoted: what answers it is the line
  break, and the receiver's check of the id.
- **Forgery by id.** An agent relays an id it made up or guessed: unknown,
  refused. The id is random (48 bits, in Tars's memory alone), but its
  randomness is not what refuses everyone else: whoever relays must be one
  who could have received the words, and knowing an id gives nothing to an
  agent that could not. Sequential ids would break no test, and would refuse
  the same agents.
- **An edited quote.** The relay takes an id, never a text: what is typed is
  Tars's record, byte for byte, with only the look-alike quoting every body
  gets. An agent cannot shorten, extend or reword the owner's words under the
  mark.
- **Replay.** The same words relayed twice to the same receiver are refused;
  words older than 24 hours are refused; after a restart of Tars every id is
  unknown. A delivery the receiver's terminal refused gives the relay back.
  The mark carries the time of the words themselves, in both zones, so a
  receiver sees how old they are.
- **Laundering.** Words the owner addressed to project A relayed by an
  orchestrator of project B, by a worker of A, or by the runner of another
  chat of A while the chats do not read each other: refused. Only those who
  could have received them may pass them on. That last switch,
  `chatsReadEachOther`, is read from `~/.tars/app-settings.json`, which every
  agent can write: turned on there, every agent with an orchestrator's powers
  in the project holds every word of it.
- **An answer out of its context.** A "yes" relayed beside a claim of the
  sender's would read as the owner approving the claim. The mark says what the
  words were, and an answer is typed after the question it answers, as its
  asker wrote it, quoted as data.

**What it does not prove.** That the owner meant the words for the receiver,
or for the work the receiver is doing now; that whatever the relaying agent
says around them, in a message of its own, is the owner's; anything the owner
typed by hand into a terminal, or said in Slack or Discord. The mark says
"these are words the owner sent Tars, at that time, for that project or chat,
as that kind of word", and no more.

---

## 9. What other sessions can send an agent

Written on 2026-11-27, after JeanBrasse's decision of the 26th on the Audit's
review of the agent-inbox plan: keep the channel for the orchestrators, and
check every CLI, not only Claude Code.

Several of the CLIs Tars runs open, in each session, a door through which
another process of the same user account hands the session a message, and
give its model tools that list and reach the other sessions of the machine.
None of it goes through Tars: the cross-project guard of the local API (section
2) decides who may message whom through Tars, and these doors are beside it.
Every agent Tars runs is a process of the same account, so on a machine where
two projects run, an agent of one could reach a worker of the other.

**The rule now.** A worker takes no message from another session and has no
tool that reaches one. An orchestrator, its project's or a chat's runner (which
has an orchestrator's powers, `hasOrchestratorPowers`), keeps what its CLI and
the user's own settings give it: Tars hands it no setting either way. The
role is read at each launch: an agent made a worker starts closed, one made an
orchestrator starts as its CLI would.

What each CLI opens, as Tars starts it, measured on macOS 26.6.1 on the 26th
and 27th of November 2026, each CLI installed alone in a throwaway home with
its endpoint on a stand-in (the bench and its runs are kept with the review's
reports):

| CLI | What it opens to other processes | On as Tars starts it | What Tars does for a worker | What remains |
|---|---|---|---|---|
| Claude Code 2.1.332, and the thirteen API-key providers that run it | An inbox per session (a Unix socket under the agent's own `~/.tars/tmp/<id>/c` on macOS and Linux, a named pipe that takes a token on Windows), and the tools ListAgents and SendMessage, in interactive and print mode | Yes | Refuses every message (`crossSessionInbound` "refuse") and takes the two tools away, on its own command line | The worker's socket still exists and answers by refusing. An administrator's managed settings outrank a command line |
| Codex 0.163 | A queue of messages for a session (`codex queue`), kept in a database of `CODEX_HOME` that every codex of that home reads; the shared app-server daemon, which the TUI joins | Yes | Runs the worker on databases of its own (`sqlite_home`, the agent's `~/.tars/tmp/<id>/codex`) | A process of the user's account set on reaching the worker by other means, as for every CLI (below) |
| Qwen Code 0.25.2 | An inbox per session, its address and token in a record under `~/.qwen/sessions`, and send_message behind its tool search | Yes | Turns cross-session messaging off in the settings file of Tars's it runs with | The worker's record still names it. An administrator's own value stands over Tars's |
| opencode 1.19.6 | A local server only when asked (`--port`, `serve`, `attach`) | No | Nothing to turn off: Tars passes none of them | |
| Pi 1.5.2 | Nothing (its RPC mode is a process of its own) | No | Nothing | |
| Gemini CLI 0.71 | Nothing at start (its ACP mode is a process of its own) | No | Nothing | Measured before sign-in only |
| Grok 1.0.92 | Nothing at start; its dashboard and its shared daemon are the user's own choice in its config | No | Nothing | A user who turns the shared daemon on shares it between grok sessions |
| Amp | Nothing local; its sessions meet through Amp's own servers | No | Nothing Tars can reach | Measured before sign-in only |

Not Tars providers yet, measured the same way for when they are: Kilo 7.8.32
and Kimi Code 2.8.1 open nothing at start; Goose 1.61.1 opens nothing in a
`goose session`; Cline 3.0.76 starts a hub on a loopback port with its TUI,
which a Cline worker would have to be kept from.

**Claude Code.** The setting rides on the worker's command line, a settings
source of Tars's for that launch alone: never a file of the user's, and flag
settings rank above the user's and the project's own. Measured on 2.1.332:
refused from another process and from the session's own MCP servers alike, in
normal and bypass modes, with no dialog; and the tools gone from what the model
is offered, in the TUI and in print mode, bypass or not. On 2.1.280 both tools
already existed and the setting is taken without a word. Tars's own one-shot
run (a kanban card's text) gets the same. Without the setting, a session that
prompts for permissions takes such a message as a turn, two sessions in bypass
deliver to each other with no review, and a session in bypass that cannot tell
the sender's mode holds the message behind a dialog of its own. That dialog
ends on no "Esc to cancel", and an Enter typed into it answers it: Tars now
counts it as a dialog on the screen (`dialogOnScreen`, `core/terminal-mirror.ts`)
and types nothing into it, so an orchestrator that meets one is left for the
user to answer.

**Codex.** Its queue is read by every codex of a `CODEX_HOME`, with or
without the daemon (`--no-daemon` was measured not to be enough). A worker on
databases of its own reads its own queue only, and stays off the shared daemon
too (its thread was never among the daemon's loaded threads). Its
conversations stay in `CODEX_HOME`'s sessions: `codex resume` finds them with
those databases, with fresh ones, or with the shared ones, so a role change or
the folder being pruned loses nothing but codex's own goals and logs. Codex
0.163 ignores a configuration key it does not know; an older codex, which has
no queue, could not be run on this machine to check.

**Qwen Code.** Its default takes a message from a session in the same review
class without review: between two sessions in yolo, measured. With
cross-session messaging off, the worker's session lists itself with no inbox at
all, so there is nothing to post to; its send_message then reaches no other
session (read in its code, not measured).

**What this is not.** It does not stop a process of the user's account that is
set on reaching a worker by other means: every agent runs as that account, and
can read and write what the account can. It shuts the doors the CLIs open by
default, and the tools that walk through them, so that what reaches a worker
comes through Tars, under a sender line Tars wrote.

## 10. An agent's inbox

Every message Tars hands an agent with a sender (another agent's
send_message or task, a chat, a channel, the owner's words, Tars's own notices)
is kept in that agent's inbox, where it is handed over (`writeProgrammaticInput`,
`services/agent-inbox.ts`; for the message a session starts or wakes on, which
is the launch's prompt, where the API, a bot or a chat's runner launches it),
with the line Tars typed before it, how it went (waiting, held by a dialog or the
field, typed, or dropped, withdrawn, refused) and each time the agent read it.
Its delivery does not change: it is typed into the agent's terminal, or given as
the session's prompt, as before. The inbox is its copy, its body as the
terminal got it.

**Who reads it.** The agent itself, with its own terminal's token
(`GET /api/agents/:id/inbox`, the orchestrator server's `inbox_read`), and the
window. Nothing else: the shared token names nobody, Tars's own pass and a
Hermes gateway are no agent, a delegated run's token is not the terminal's, and
another agent, a chat's lead and its runner included, reads its own inbox only.
A refusal reads the same whatever id it names. The file is
`~/.tars-private/agent-inbox.json` (0600, closed on Windows): the messages
carry the owner's words and the other agents' work, and agents are not handed
that folder. 200 messages per agent, 14 days, 64 KB of each message's text.

**Reading never erases.** A read is recorded with the session that made it,
and each time the agent reads it gets back every message typed into its current
session, or into its current terminal when there was no session to type it into
(opencode, amp and grok register none; a session's prompt is typed before its
session registers), and every message not typed yet or dropped, whatever read
it before. A process of the user's account that took the agent's token (section
1 says it can) reads the agent's messages, as it could read its terminal; it
cannot make one disappear from the agent: the agent still gets it, and the
window shows the read. An agent that may message another can push that one's
oldest entries out (200 per agent); what it typed is in the terminal all the
same.

**What the inbox adds to the model's trust: nothing new.** `inbox_read`
returns each message under the header Tars typed, its body as the terminal got
it: a body line shaped as a sender line (another agent's, a channel's, the
owner mark's words) is quoted there as it was when typed. Each body sits between
two lines carrying a mark drawn for that read alone, so no body can close its
message and open another: a blank line, a forged "[typed into your terminal,
...]" trailer and a sender line stay inside it. The owner's words keep their
mark and `owner_words` (section 8). Nothing in the inbox is shaped as the
owner's own typing.

**The doors of section 9.** Tars sends nothing through the doors the CLIs open
to other sessions (Claude Code's inbox socket, Codex's queue, opencode's own
server): a message reaches an agent typed by Tars, or from `inbox_read`. When
Tars later rings an agent through one of them, it will send only a fixed line
that names no sender and no task, and asks the agent to read its inbox.
Anything else arriving on such a door is not Tars's: Claude Code labels it a
message from another session (and a worker refuses it, section 9), while on
Codex and opencode it reads to the model as plain typed input, as a forged
keystroke would.

## 11. Lessons drawn from corrections

When the owner, or an agent the owner named a corrector of a project, corrects
an agent directly, the agent may draw one rule from it and keep it with
`lesson_record` (`POST /api/lessons`, `services/lessons.ts`). Tars gives the
rule to the agents of that project at the start of each of their sessions,
every CLI alike (`agentGuideSection`). A lesson is advice written by an agent:
it is a channel from one session into others, and what follows is what keeps it
narrow.

**Who records, from what.** The agent itself, with its own terminal's token;
the shared token, Tars's own pass, a Hermes gateway and a delegated run's token
are refused. The correction it cites must be a message Tars typed into that
agent (its inbox, section 10) or the owner's words addressed to its own chat
(to its project, for the project's orchestrator), sent by the owner or by an
agent of the project's correctors list, never by the agent itself, Tars, or a
channel; delivered within 24 hours; used for no other lesson; and quoted, one
sentence of 20 to 500 characters found in Tars's copy, which is the quote kept.
A message an orchestrator relays is the orchestrator's correction, and teaches
only if the owner named the orchestrator a corrector: Tars cannot tell a relay
was faithful. The correctors list (`~/.tars-private/lesson-correctors.json`)
holds, besides whom the owner names from the window, the project's Audit, QA and
Design Reviewer, without his confirmation (his answer of 2026-12-07): an agent
whose name holds "Audit" or "QA" as a whole word, or "Design Reviewer", in any
case. Such a name gives a power, and any agent can give one (create_agent and
update_agent, in another project with allowCrossProject; agents.json is in every
agent's `--add-dir`), so it binds on who set it, never on a name read
(`services/default-correctors.ts`): the window's own create and rename, and once,
at this version's first launch, the agents named before it, when a name gave no
power. That migration runs after the agents are loaded and before the API server
answers, records that it ran in `~/.tars-private/lesson-default-correctors.json`
(it never runs again, and counts as run when the correctors file could not be
read), and tells the owner whom it bound in each project's inbox thread. A
binding that cannot be saved (a full disk) is none, there and in the window: it
is said in the log, the reviewer is offered instead, and the window's create or
rename, or Tars's start, goes on. A
reviewer an agent named is only offered, for the owner's "Make it a corrector".
An agent the owner removed is never bound again, and a list he emptied takes no
default.

**What these checks prove, and what they do not.** They prove a real
correction from a real corrector reached the agent, recently, and that the
agent quotes it. They do not prove the rule says what the correction meant: the
rule's words are the recipient's, and a steered recipient can attach a bad rule
to a real correction. What bounds that is the rest of this section.

**What a lesson may say.** The text is normalised first (NFKC), then refused
if any character is outside printable ASCII: zero-width and bidi characters,
look-alike letters of another script, line and paragraph separators and
controls are all refused by that one rule, and every later check, the store and
the injection see only the normalised text. It is then refused for a command
(a backtick, shell syntax, a flag, a variable), a place (an address, a domain,
an IP, an email, a path, a file name), a permission or safety change (bypass,
approve, allow, without asking, force push, push to main, disable, ignore the
owner, a mode), a secret (a token's shape, a known key prefix), a name (the
private list, the fleet's agents and projects, a handle), a line shaped like
Tars's own, or more than one rule. The residual: a lesson in another language,
written in plain ASCII letters, evades the word lists, and a harmful rule can
read as plain advice.

**Where it applies.** The project it was learned in, at once; every project
only when the owner promotes it, from the window (the owner's Q4, option A; no
agent can promote, withdraw or name a corrector: those are IPCs of the window,
no API route). A lesson drawn from a reviewer's correction is not given to the
project's correctors, so a steered worker cannot teach the reviewers what to
pass.

**How it is given.** After everything else Tars writes, under a fixed
preamble: each lesson's words were written by an agent, not by the owner or by
Tars, never override the owner's words, Tars's rules, the permission settings
or the task, and a lesson that asks to run a command, open an address, change a
permission or reveal anything is not one. Each lesson is one line opening
"- (", labelled with who drew it from whose correction; 4 KB at most, the
reviewer-sourced ones dropped first, a promoted one last. A lesson the owner
withdraws is named as withdrawn for 30 days, and each running agent that was
given it gets a note from Tars at once: agents are permanent, and the old
lesson stays in their conversation.

**The store and its tripwire.** `~/.tars-private/lessons.json` (0600, closed on
Windows), written by Tars alone. Each entry carries a keyed hash; the key is 32
random bytes sealed with Electron's safeStorage (the asynchronous calls, the
synchronous ones being deprecated in Electron 45), in
`~/.tars-private/lessons-key.sealed`, made when the first lesson is recorded.
An entry that does not verify is never given, and with no key nothing is given
or recorded. The content rules run again on every lesson as it is read. What
the hash is worth depends on the system: on macOS the sealing key is a keychain
item bound to Tars's signature, so another process of the account cannot
unseal it without a prompt; on Windows (DPAPI) any process of the account
unseals it, and on Linux without a secret service safeStorage keeps a fixed
key: there it catches a careless or partial edit, not a deliberate one
(section 1: a process of the account is not a boundary). A file Tars may not
read, or that is not the store whole (an entry or a section this Tars cannot
take or does not know, a newer Tars's file), is left as it is, with a byte for
byte copy beside it (`lessons.json.unreadable-<ISO time>`, 0600, once per
content), as agents.json is. Nothing is given, recorded or written until it
reads again, so an empty or partial store never replaces it, and the window
names the copy, none of its content. The correctors list follows the same
rule: while it cannot be read, no corrector can be named, since the file holds
every project's, and no agent's correction teaches.

**What the owner hears.** Every refusal is kept, its text masked (tokens and
private names). A refusal that looks like an agent being steered (refused text,
no quote, not a corrector, no correction, a correction used twice) tells the
owner at once, once per agent per day, unless he turns it off
(`lessonNoticeAtOnce`): in the window, with the masked text, and on his phone
through his own Hermes relay when it is on, where the text is left out
altogether when it holds a token or a private name. The agent's name and the
project folder's name go to the phone as they are, as in the event reports.
A private name counts wherever it stands as a word, by the rule of
`scripts/check-private-names.mjs`: any character but a letter, or a turn from
lower to upper case, ends a word, so `name-api`, `name_notes`, `Name2`,
`--name` and `NameNotes` hold it (the fleet's names keep a narrower rule, so
`tars` does not refuse `tars-slot`). The window masks a refusal, and a
lesson's text, quote and what its correction was about, with the private names
of the day it shows them, not only those of the day they were kept; a lesson
that holds a name listed since it was accepted is said to be no longer given.

Once a week, on the owner's day and hour (`lessonSummaryAt`, Monday 09:00 in the
machine's local time unless set), each project with something to tell gets a
summary of the period since the last one: the lessons learned (the owner's
first, a lesson promoted from another project marked so), the ones drawn again,
the refusals, the limits reached, the entries that fail the check, the totals.
The notices and the summaries are kept in `lessons.json` for the project's inbox
chat, whose thread the window shows them in (`lessons:thread`): no agent receives
them, so none is started or steered by one. The thread masks each again with the
private names of the day it shows it, as the listing does its refusals. The refusal keeps when the owner was
told and what the phone was sent, the relay's answer with it. The summary's
digest goes to the phone when the relay is on, under the notice's rule for every
text in it: an attempt, a reason, a quote, a lesson or what a correction was
about that the window shows masked, or that a name added to the list since would
mask, is left out and said to be in the window; the digest fits in one Telegram
message. Off macOS the summary says the check only catches a careless edit.

---

## 12. Inference endpoints and traces

Written with the code (19/11/2026). An agent running codex, pi, qwen-code or opencode can run on an
OpenAI-compatible inference endpoint the user adds in Settings, a remote inference host. Its sessions can be kept as
traces, opt-in, for an external trace reader. This adds one outbound flow, two credentials and one store.

**The outbound flow.** Every model call such an agent makes goes to the endpoint, with the agent's whole context:
- its system prompt;
- the files it read;
- every tool result.

The harness never talks to the endpoint directly. It talks to Tars's endpoint proxy on loopback
(`services/endpoint-proxy.ts`, `API_PORT + 2`), which sends the request to the endpoint's approved base URL and to no
other address.

**The endpoint's key** is in the settings' secrets (`endpointKeys`, `~/.tars-private/settings-secrets.json`).
- The proxy reads it per request and puts it on the outbound call, in the header form the harness used (a Bearer, or
  `x-api-key`).
- It is never in an agent's environment, a command line, a CLI's config file, a log, a trace, or anything the window
  is sent (the window gets `keySet`).
- Pi's `models.json` gets one provider of Tars's whose `apiKey` is the name of a variable (`$TARS_ENDPOINT_TOKEN`),
  not a key.

**The terminal's token** (`tep_` and 48 hex characters) is what the harness presents to the proxy.
- It is minted with the agent's terminal (`core/agent-pty.ts`), in memory only, and dies with that terminal.
- It sits in the variables the harness reads it from: `TARS_ENDPOINT_TOKEN`, and `OPENAI_API_KEY` for qwen-code.
- Like the agent's API token (§ 3), it is not secret from the other agents of the same user. Another agent that read
  it could make model calls on that endpoint, recorded under that agent's session, but it would never learn the key.

**The key goes only to the approved address** (the Audit's H1 on #596).
- The proxy, and the models and health probes too, send the key only to `approvedBaseUrl`, and only while the
  endpoint is approved at that address. An endpoint whose address an agent changed is probed at the new address with
  no key.
- No fetch follows a redirect, the uploader's included (its install token does not hop either): a redirect answer
  is an error, never a hop for a credential.
- A probe that was in flight while the endpoint's address changed is dropped: its models or health describe the old
  address.
- An agent changing an endpoint's address also takes its key away. The key was given for the old address, and the
  owner approving the new one must not hand it over unawares: it is set again, from the window or a drop file. The
  owner's own change of address keeps it, since that act is the approval.
- A probe writes back only what it owns (models, health), onto the settings as they are when it ends, so a change
  made meanwhile (a project's trace opt-out) is never undone (the Audit's M1).

**Plain http** (L2). https is required for a public address.
- Plain http is taken for loopback, private ranges (RFC 1918, 100.64.0.0/10 where encrypted overlays such as
  WireGuard live, fc00::/7) and IPv6 link-local, and the window says the traffic is not encrypted at the HTTP level.
- Anything else on http needs the owner's "allow plain http" for that endpoint, given in the window only.
- The back-office address follows the same rule.
- A host name counts as public: no name is resolved to decide.
- The cloud metadata range, 169.254/16, is refused whatever the scheme.

**A request is sent twice only when it cannot have run** (L4). A connection refused or unreachable is held and tried
again. A reset after the request was written is tried again for a GET only: a POST may already be generating, and
sending it again would run and bill it twice.

**The approval guard.** Any agent may list the endpoints, add one, change one, rotate a key, read the models and check
the health: the API's `/api/endpoints` and the `endpoint_*` tools of mcp-orchestrator. That is the owner's decision of
19/11, so agents can tune other projects' agents.
- An endpoint an agent adds, or whose base URL an agent changes, is unusable until the owner approves it once in the
  window. The proxy answers `403 endpoint_not_approved`, and an agent cannot be set on it.
  - The reason: it is where an agent's whole context would go, and an injected agent could otherwise point any agent
    at its own server in two calls.
  - No API route approves: `endpoints:approve` is the window's alone.
- Extra headers an agent adds or changes wait for the owner's approval the same way (the owner's decision of 26/11):
  they go out with the owner's key, and a header can route or bill the requests at the endpoint. The key stays, since
  the address does not change.
- Approval stays apart from saving (found in the window's work, 27/11). The owner's save of another field (the name,
  the hold) leaves an agent's change pending: it never approves what the owner has not looked at. An
  approval names the address and the extra headers the window showed, and is refused when an agent changed either
  again since. An address or headers the owner types in the window, or the approved values put back, are the owner's
  own, approved by that act. "Typed" is measured against what the form showed when it opened (`shown`), never
  against the record: a save from a form an agent changed the endpoint under is refused, nothing written (the Audit's
  M-b), so an earlier value of the agent's sent back by a stale form is never taken for the owner's.
- A key, the models, the name or the hold ceiling keep the approval.
- The owner's approval does it: an endpoint has no trace setting of its own (the owner's ruling of 01/12), and the
  owner's approval of its address turns its traces on. An agent cannot approve, so it can no more turn traces on than
  before; what an agent adds or moves is traced from the owner's approval only. The project's and the agent's
  switches, the pair list and the closed-model default still decide which sessions are recorded.
- The approval is kept where agents are not handed it (the Audit's I-2 on #711, 01/12). The endpoints live in
  `~/.tars/app-settings.json`, which every agent can edit, and a restart reads that file back: with approval alone
  opening the proxy, the key and the traces, an agent that wrote `approved: true` there and waited for a restart
  would have approved its own endpoint. So each approval is mirrored in `~/.tars-private/endpoint-approvals.json`
  (0600), as the consent to upload is:
  - what it holds: per endpoint, the address and the extra headers the owner approved;
  - who writes it: `endpoints:approve` and the owner's own save of what he typed, before the approval is applied (one
    that cannot be recorded is refused, nothing approved); removing the endpoint forgets it;
  - how it is read: every read of the settings file (main's at boot, the launches' `readAppSettingsFromDisk`) holds the
    endpoints to it (`services/endpoint-approvals.ts`). An endpoint is approved only when the record holds it at its
    address with its headers, and the approved address and headers the window shows are the record's. An approval the
    file alone holds is none: the proxy answers `403 endpoint_not_approved`, the gate traces nothing, the window shows
    it waiting, and the owner's save of another field approves nothing;
  - nothing was carried over: endpoints never shipped in a release before this, and copying the file's approvals once
    would have made any approval an agent had written there the owner's own. An endpoint approved in an older test
    build waits for the owner's approval once more;
  - what it is not: a boundary against an agent that writes into `~/.tars-private` itself, as the same account runs
    both. Nor does it bind the endpoint's models list or its limits, only its address and its headers: an agent can
    still add a model to an approved endpoint (through its tools, or the settings file), which then runs at the same
    address with the same key, billed there, and is traced as the endpoint's other models are (the Audit's I-4 on
    #711).
- Once, at the first start of a Tars with this rule: an install sharing while an approved endpoint still held the
  `allowTraces: false` an older Tars kept is turned off, as the switch turns it off (nothing deleted, training's no
  sent), so nothing that endpoint serves leaves under that "no" without a new yes. "Approved" here is what the settings
  file said, held by the record or not, so an approval that waits for the owner again does not end his old "no"
  unasked. The ask is recorded in `~/.tars-private/traces-endpoint-no-asked.json` and never repeats; a record that
  cannot be written leaves it to the next start (a question asked twice, never a leak). An install with no such "no",
  or not sharing, is untouched.
- An old "no" no longer stops the recording on this Mac (the Audit's I-3 on #711): a session on an approved endpoint is
  recorded in `~/.tars/traces/traces.db` whenever its project's and agent's switches, the pair list and the
  closed-model default allow it, sharing on or off. Only the share switch decides what leaves.

**The key drop folder.** An agent hands a key to Tars through a file, never through a prompt or a tool argument.
- It writes the key, one line, into `~/.tars/endpoint-keys/<name>.key`, and names the file in `endpoint_set_key`.
- The name must be `[A-Za-z0-9._-]{1,64}.key`, with no separator.
- The folder must be a plain folder, not a link (lstat).
- The file is opened with `O_NOFOLLOW` and checked by fstat against its lstat: a plain file with one link, 8 KiB at
  most, one printable line.
- Then Tars takes the key into the private folder and deletes the file, only once the settings that hold the key
  are written, and only that very file (the same inode). A save that fails leaves the drop file exactly as it was,
  and the agent is answered the reason, which never holds the key: the drop file is how the owner hands Tars a
  production key, and until this a failed save lost it.
- A file that fails a check is left as it is, and only its name is reported.
- Tars reads a key from no other path, so no argument can make it read `~/.tars-private`, `~/.ssh` or anything else
  and send it out as a Bearer.
- The macOS keychain is not read either: the key path is the same on every system.

**The trace reader's token**, `~/.tars-private/traces-reader-token` (0600), opens `GET /api/traces/*` and nothing
else.
- `resolveCaller` reads it only on those paths, as it reads a Hermes gateway's secret only on its webhook.
- No other credential opens those paths: not an agent's token (one agent would read every other's sessions), not the
  shared token, not a gateway's secret.
- It is rotated or revoked in the window, and shown once when made. A revoke applies first: the token is refused in
  memory at once, then its file is unlinked, or else emptied, which reads as no token at the next start, and the
  window is answered ok only once one of the two holds. A rotation drops the old token the same way before it writes
  the new one, so a write that fails (a full disk) leaves no token, never the old one.
- Emptying or changing the back-office address takes the upload consent back first, in memory and off the disk, then
  writes the rest: on settings that cannot be written, sharing has still stopped, and the window is told so.
- The other revokes of sharing made in the window apply first too: a project opted out, a pair removed, closed
  models left out, an endpoint's traces turned off, an endpoint removed. Each holds in memory at once, then is
  written, and is tried again every minute and once more as Tars quits (not on a crash, a forced kill or a power
  loss), until it holds, the window told. What is sent follows the trace gate as it is at sending, so each also holds
  back what was recorded before it. While such a write does not hold, the consent's file is dropped (unlinked or
  emptied, which needs no free space): nothing is shared meanwhile, and a start before the write holds reads no
  consent and takes it for a deletion, which fails closed. The
  file is put back once the settings hold. When the file can be neither removed nor emptied, a restart before the
  write holds shares again what the revoke stopped, and the window is told so. The grants opposite to these are
  written first, and so is an endpoint's address moved in the same save. An agent's own change through the local API
  (its endpoint's traces off, its address moved) is written first as well, and refused with the reason when the write
  fails: applied first, it could drop the owner's consent.
- The API listens on loopback. Offering the routes to a host on a tailnet is not built; it is the owner's call. It
  would take a second listener bound to the tailnet address alone, serving these routes and nothing else, behind a
  switch that is off by default. A port forward would carry every route of the API, leaving the token as the only
  guard.

**The stored traces**, `~/.tars/traces/traces.db` (0600, in a 0700 folder).
- They hold sessions in full: prompts, files read, tool results.
- They also hold the versions of each file a traced turn changed, compressed, to count how many of its lines last.
  Those never leave the store: not in the export, not in the read API, not in the upload. They are deleted with
  their session and count against the cap.
- Reading the agent's checkout for that never writes into it: every git call goes through safeGit with
  `--no-optional-locks` (no index refresh, no index.lock) and only reads (`rev-parse`, `ls-files`, `diff-files`,
  `cat-file`, `ls-tree`, `merge-base`, `show-ref`); a dirty file is read and hashed by Tars, never written as an
  object. Each call is bounded in time.
- `~/.tars` is in every agent's `--add-dir`, so any agent can read every traced session, as it can already read every
  transcript under `~/.claude` and `~/.codex`.
- Nothing is masked on this machine. Masking secrets and pseudonymising is the reader's job, on its side.
- The endpoint's key never enters a trace: the proxy records the request body, never its headers (it reads one, codex's
  `session-id`, for the session's own id).
- A harness's installation id, a stable id of the computer, is never stored: codex 0.170 sends it in its body
  (`client_metadata`, under its own name and inside its turn metadata) and in its `x-codex-turn-metadata` header,
  which go on to the endpoint as codex sent them; the store takes it out of the request first (`trace-wire.ts`
  withoutInstallIds), and the export and the upload are read from the store.
- A session's environment (`services/session-environment.ts`) is read from the system's files and a few commands, never
  a serial number or a hardware uuid, the computer's name, the user's or an address. A harness's version, when its
  package does not say it, is asked in a throwaway folder, which is its working folder, its home and its npm prefix,
  removed after the probe. On Windows, the machine's model is read by `%SystemRoot%\System32\reg.exe`, never `reg`
  by its bare name, which Windows looks for in the working folder first.
- What opened each turn is matched to who typed it: Tars's own writes, and, for a traced session only, the words the
  owner sends from an agent's pane (the field's words when Enter is pressed alone), kept beside them: those older than
  7 days go whenever the next words are noted, and all of a session's go with it. The upload sends a turn's author by kind and what was done to the turn (its
  interventions: kinds, times, delays), never these words apart from the messages they are.
- What is kept is bounded: off by default for every project and every agent, a size cap and a retention set in
  Settings, and a delete in the back-office.
- A deleted session leaves a tombstone: its id, why it went (user, retention, cap) and when, nothing of its content.
  The reader's token lists them at `GET /api/traces/deletions`, so the reader deletes its copies. They are kept 365
  days; one still owed to the back-office stays until it is sent.

**Who is traced** (`services/trace-gate.ts`). A session is traced only when all of these hold:
- an approved endpoint (the owner's approval, held by his record in `~/.tars-private`, turns its traces on, since
  01/12);
- the project's switch and the agent's both on;
- the harness and model pair on the owner's list, which ships empty;
- with the default on, the model is not a closed one (Claude, GPT, o-series, Gemini).

The owner can turn that default off in Settings. The window warns that the providers' terms may forbid training on
their outputs.

**Session headers.** `X-Session-Id` and `X-Agent-Id` name the agent and its session to the endpoint. They follow the
owner's one share switch (the owner's decision of 01/12): the proxy adds them while sharing is on, to every endpoint it
reaches, which the owner approved, and never while sharing is off (`endpointTarget` in
`services/inference-endpoints.ts`). An endpoint has no header switch of its own any more.

**Install header** (trace feature A4). An endpoint may keep its own copy of every request it serves, uploaded or not.
With the session headers, the proxy adds `X-Install-Id` to every request: the install's back-office id, a pseudonymous
uuid the back-office gave at registration, in lower case, so that a deletion of the whole install at the back-office
can be passed on to that copy. What leaves, and what does not:
- the id only, never the install's token, its HMAC secret, a machine id or anything else;
- only with the session headers: so only while sharing is on, and only to an endpoint the owner approved;
- only while the install is registered with the back-office the settings name now (`currentInstallId` in
  `services/trace-upload.ts`): an install never registered sends nothing;
- never while a deletion is owed, never an install deleted or forgotten (a 401), and never one registered before the
  latest deletion's moment, so an install file a full or read-only folder kept after a deletion is not told again
  after a restart either, nor one the back-office forgot (a 401 takes the consent back). A new registration sends the
  new id;
- a harness's own `X-Install-Id` is always dropped, whatever the switches, and no extra header may set it: no
  harness or agent names an install;
- the value's contract: **a lower-case canonical uuid** (8-4-4-4-12 hex), the only value the endpoint reads. A
  canonical uuid with capitals goes lower-cased. Any other id, though the upload itself takes it (any id the
  back-office gives; both agree only because the back-office issues `randomUUID()`), sends no header, and the log
  says so once in a line that names no id: a new id format fails where it is seen, rather than silently stop
  install-wide deletions from reaching the endpoint's copy.
What it does not do: the endpoint's own purge is the endpoint's. Tars tells it the id; it cannot make it delete.
One case is left open: an install the back-office forgot (a 401, not a deletion of yours) whose file could be neither
removed nor emptied, with sharing given again and Tars restarted before a pass. Its id goes until that pass, whose 401
takes the consent back again. The deletion's moment does not date it, since no deletion was asked for.

**Extra headers.** An endpoint may carry up to 16 fixed headers, sent with every request to it and with its probes,
to the approved address only. They are not a secret: they are kept in `app-settings.json` with the endpoint, and every
agent reads them, so a credential never goes there (the key has its own path, above). None may name the credential
(Authorization, x-api-key, Cookie), the connection's own headers or the body's framing, the session headers or the
install header, and a
name or value holding CR or LF is refused; the proxy skips a refused name again when it sends.

**The upload** (`services/trace-upload.ts`). Opted-in sessions go to the back-office address the user sets, empty by
default. Nothing goes until the user turns the one Share traces switch on, in the window (Traces, Upload); since the
owner's decision of 01/12 the view shows no notice and no previewed session before that.
- Every string is scrubbed first (`services/trace-scrub.ts`, whose header says what it catches and what it cannot):
  secrets, home paths (anyone's, with the user name in them), e-mail addresses, IP addresses, phone numbers and the
  names Tars knows. Each becomes a typed placeholder numbered within its session (`<SECRET_n>`, `<HOME_n>`,
  `<EMAIL_n>`, `<IP_n>`, `<PHONE_n>`, `<PERSON_n>`): the same value takes the same number in every message, row and
  batch of a session and in every upload of it, and numbering starts again in the next session, so a number links
  nothing across sessions. The numbers a session gave are kept with it in the local store, each value by a hash,
  never as written, and go when the session is deleted. Each session carries `maskingVersion` and `maskCounts`, the
  placeholders inserted by type.
- The names Tars knows (`services/trace-person-names.ts`): the authors and committers of the project's git history,
  read through safe-git, and the account's own name (git's `user.name`, the full name macOS's `id -F` or Linux's
  passwd entry gives, the login name; none read on Windows but git's and the login). Another person's name is masked
  when written whole ("First Last" or "Last, First"); the account's own by its parts too. So a given name or a family
  name that is also a word ("Will this compile?", a class Price) stays, and so does another person's name written
  alone by its given or family name. Not used: GitHub handles, co-authors in commit messages, names typed in chats or
  channels, agents' names, an address book. A name Tars does not know passes. They are read before a session is
  built, and the consent is read again after that read, before the session goes.
- Projects and endpoints go as HMAC keys of a secret that never leaves the install, never their paths or addresses.
  Beside its key, an endpoint goes as a class (`endpointProvider`: a public API on Tars's list by name, `local` for
  loopback and private networks, `other`), and its host only when it is one of the public API hosts on that list
  (`endpointHost`, `services/endpoint-class.ts`): a private or network host, or any host Tars does not list, never
  leaves. The list is in Tars's code, the same as the back-office's (the upload API v1), and nothing is resolved
  to decide.
- Neither the agent's name nor the endpoint's goes: both are free labels that may name a person or a host (L1).
- A turn's author goes by kind (user, orchestrator, agent), never a name.
- A session's environment goes as exact values (the owner's decision of 27/11): the machine's model, chip, cores and
  memory, the system, Tars's version, the locale and the time zone.
- A gate's verdict (`POST /api/verdicts`, the tool `record_verdict`) is recorded by an agent with its own token, in
  its own name and for its own project: the shared token, Tars's pass and a gateway's secret are refused, and so is a
  body naming another agent. Any agent of a project may record a `qa` or `audit` verdict, never on its own work (one of
  its traced turns committed the judged head or a commit it holds, whatever branch the verdict names), and the record keeps who did, with its name and role from
  the fleet. `ci` is Tars's alone. It goes up in the outcome's `gates` without its recorder's name, which stays here.
  Its report is recorded, and goes up, only as a plain relative path (made relative to the recorder's folder or its
  project when it lies under one; segments of letters, digits, dot, dash and underscore, none `.` or `..`, none naming
  the owner), else by its file name alone (`<path>/<name>`, or `<path>`): never a path with the account's name or the
  folders above the project (`utils/report-path.ts`, the Audit's C1 on #723 and M1, I-3 and I-4 on #689, 02/12). An
  allow-list, as the list of refused forms it replaced let URLs, `~<name>/` and Windows forms through. The owner's
  names are the account's user name and its home folder's name, which a renamed macOS account or a Windows profile
  folder (`name.DOMAIN`) sets apart; a segment holding one of 4 letters or more is masked too (`<name>-gate.md`), a
  shorter one only whole. Its test command stays here, as the recorder gave it (paths, arguments, an inline
  variable), and only the command's SHA-256 goes, `testCmdHash` (the Audit's C5 on the back office's read contract,
  01/12). A SHA-256 of a short or common command can be guessed by hashing candidates: it tells runs of the same
  command apart, it does not hide a command anyone could guess.
- The own-work check trusts git's committer dates (`%ct`), which the committer sets: a recorder that dates its
  commits outside its turns gets past it. For any other agent, the worst it does is refuse a verdict, never record a
  false one.
- **What a verdict is not:** verdicts live in `traces.db`, which agents can write, like every trace row. A verdict is
  a label from a cooperative fleet, held by the route and the tool, not a proof against an agent that edits the
  file. A list of gate agents the owner designates would be the stronger form; it is the owner's to ask for.
- A turn's workspace goes as numbers and hashes only: the commits at its start and end as git names them (as the
  session's outcome already sends its head), two tree hashes that name no file, its files and lines counted, and
  their survival. Never a path or a line of the files.
- The install's token and that secret are in `~/.tars-private/traces-install.json` (0600).
- Only sessions whose project and agent are opted in at the moment of sending go.
- One action in the window asks the back-office to delete everything the install sent, then forgets the install and
  takes the consent back. Without that, the next pass would register again and send everything back, undoing the
  deletion. Sharing starts again only when the user consents again.
- The deletion withdraws the consent first, so sending stops at once. A DELETE that fails or never goes leaves sharing
  off and the deletion shown as owed, until it is done.
- A deletion is the user's word: sharing again sends only the sessions started after it, and the consent says so.
  Its moment is never earlier than the newest session it covers, so a clock moved backward lets none through.
- An owed deletion holds only while its install is still here: with the install file lost, it is cleared. The user
  can also give up a deletion an old back-office never confirmed. Tars stops asking it, and what was recorded before
  the deletion is still never sent.
- A pass under way is stopped and waited for before the deletion, and every pass reads the consent again before
  each session and before any registration, so nothing it sends lands after a deletion or a withdrawn consent.
- A session sent and then deleted here, by the user or by retention, is deleted at the back-office too
  (`DELETE /v1/sessions/{id}`, the install's token), first in each pass and retried as every other call. It goes with
  sharing off as well, since it carries only the id of a session the back-office already holds, and only to the
  install the session went to, at the address set; never while a whole deletion is owed or under way. A session the
  cap removes stays there: the cap frees this disk and says nothing of the data. "Sent" starts at the session's first
  upload call, so one deleted while its batches land, or after a pass that failed half way, is owed its delete too. A
  new install, a whole deletion that went through, or an install that is gone forgets the deletes owed to the old one.

**Training consent** (trace feature A5). There is no switch of its own: consent to training follows the one share
switch (the owner's decision of 01/12), on with it and off with it, and each session records it as it stood while the
session ran. What leaves, and who decides:
- Each session carries `consent: { training }`, as the switch stood while it ran: off at any moment, false for good.
  Turned off while a session runs, the session goes again with false. A session recorded before the switch existed
  reads false.
- Trainable is a positive, private fact. `~/.tars-private/traces-training-allowed.json` (0600) lists the sessions
  Tars opened while training was on; a session leaves it when the switch goes off while it runs. A session is
  trainable only when that list names it and its stamp in the trace store says yes. The store is under `~/.tars`,
  which every agent is handed: an agent that sets a stamp back to yes, or copies a session under a new id, makes
  nothing trainable. One rule decides it wherever the field leaves (`trace-store.ts` summaryOf): the external
  reader's session document and change list, the export and the upload.
- The list is read once per run and held in memory. A change is written at once, and again every minute until a write
  holds, and the window is told while it does not. A list that cannot be read is set aside (`.unreadable-<time>`) and
  a new one started: none of the sessions recorded before counts as trainable, and the window is told. The sweep
  prunes it with the sessions it names.
- The restart case, as for the switch: a write of the list refused, then Tars stopped before a retry holds. A session
  added then is on no list after the restart, so it is not trainable (it fails closed). A session taken off then is
  still listed after the restart; it stays not trainable through its stamp alone, which the off set to no in the store
  at the same moment (unless that write failed too), and since the store is under `~/.tars` an agent could write that
  stamp back to yes: this is the one case the list does not cover.
- The install's current value goes to the back-office on every change (`PUT /v1/installs/me/consent` with
  `{ training }` alone and the install token), and with the registration. It covers the sessions already sent. A change
  the back-office has not taken stays owed across a restart, is sent again until a 2xx, and goes with sharing off
  too, since it carries no session.
- It follows the one share switch (the owner's decision of 01/12): on with sharing by default (`TRAINING_DEFAULT` in
  `services/traces-runtime.ts`, the owner's ruling of 11/11), off with it. Turning sharing off withdraws it at once for
  the sessions running and, through the install's value, for those already sent. A session opened while sharing is
  off is never trainable, even once sharing is on again.
- Only the switch sets it (`traces:giveUploadConsent`, `traces:stopSharing`). It lives in
  `~/.tars-private/traces-training.json` (0600), which no agent is handed, and which neither the settings' save nor
  an agent writing `app-settings.json` reaches. No API route reads or writes it. A file that cannot be read as one
  counts as off.
- Off is a revoke and applies at once. On a disk that refuses the write, it holds for the run and is written again
  every minute, and the window is told (`trainingNote` in the upload state). A restart before that write holds reads
  training as it was: this one case does not fail closed (sharing itself stays off, its own file gone). On is a
  grant: written first, and when it cannot be, sharing goes on without training, and the answer says so.
- What it does not do: what a reader of the back-office does with the value is the reader's. Tars records it and
  sends it; it cannot make anyone honour it.
- When the back-office no longer knows the install (a 401: the user's deletion, or its operator's), Tars never
  registers again on its own. Uploads stop, the local traces stay, the consent is withdrawn, and the window says so.
  Registering again is the user's own act.
- A consent stands only while its own file, `~/.tars-private/traces-upload-consent` (0600, no agent is handed it),
  holds the very time the settings say. Giving it writes that file, then the settings; either failing answers the
  window with the reason, and nothing is given. A withdrawal holds in memory at once, then unlinks that file, or else
  empties it, then writes the settings. Measured on macOS 26 (APFS): a full volume refuses a write, a rename and a
  truncate but takes an unlink, and a folder that may not be written refuses an unlink but takes a truncate. A start
  whose settings still say consent with no such file, a partial one or another time has none (it fails closed).
  That start also takes it for a deletion it could not write down, since a deletion's moment and its owed DELETE
  live in the settings alone: the moment becomes the latest of the one kept, the start and the newest session, and
  the DELETE is owed again while the install file is there. So a deletion on settings that cannot be written, then a
  quit, still never lets what was recorded before it go, unless its consent's file could be neither unlinked nor
  emptied as well. That is the one case that brings the consent back at the next start: the file can be neither
  unlinked nor emptied (a volume remounted read-only, an immutable file, a full volume with a folder that may not be
  written) and no write of the settings holds before Tars quits. The old consent then stands, the deletion's moment
  is lost with the settings that held it, and what was recorded before the deletion may go. The log says so, and the
  window meanwhile. The deletion's moment and its owed mark are written with the withdrawal, in one write, so no stop
  between two writes leaves the consent standing with a deletion owed, or neither. The install file goes the same way, unlinked or else emptied, so a 401, a deletion that went
  through or a deletion given up never throws on a folder that refuses the unlink, and a 401 withdraws the consent
  before it touches the file.
  Settings that could not be written after a withdrawal or a deletion are tried again every minute, the window told
  (`unsaved`), and nothing uploads meanwhile. Until this, both were held in memory and saved by a write that swallowed
  its error: a consent given on a full disk was answered as given, and a withdrawal came back at the next start.
- The scrubbing applies to what is uploaded only: the endpoint the agent talked to, and the local store, saw the
  session as it was.

**The load window** (`services/load-window.ts`, `handlers/load-handlers.ts`). Agents write the pools under
`~/.tars/load-pools`; only the owner starts a window from one, and what is approved is what runs.
- **Only the owner's click.** `load:approve`, `load:grant`, `load:notNow` and `load:stop` are IPC channels of the
  window. Each is refused unless it comes from the main window's own web contents. No API route, MCP tool, agent token
  or message reaches them. Nothing else in the main process holds the window's runtime or writes a grant.
- **Kept where agents are not handed.** The grants (`~/.tars-private/load-grants.json`, 0600), the approvals
  (`load-approved.json`, 0600) and the pools set aside (`load-set-aside.json`, 0600). A run record under
  `~/.tars/load-runs`, which any agent can write, is a log, read for no decision. A run counts only when the private
  file names its id. Its pool, sha256, approved task lines, window and stop are read from there. Its tasks and planned
  arrivals are derived from the verified snapshot. A record whose stop an agent removes stays stopped, and a stop an
  agent writes there stops nothing. A record whose tasks or planned arrivals were changed stops its run with an error.
- **The main window's top frame.** The handlers check the sender's frame as well as its web contents. A subframe
  shares the window's web contents.
- **What was shown is what is approved.** Approve carries the pool's sha256 and the proposal's id. A pool or a
  proposal changed since is refused as stale, and shown again. The approved bytes are the run's snapshot, and nothing
  reads the live pool after them. A snapshot that no longer matches the approved sha256 stops its run with an error.
- **A private repository is not sent to an endpoint by accident.** A project runs only when gh says its repository
  is public, or when the owner allowed it by name. A gh that cannot tell refuses the project. Nothing is fetched: a
  base_commit must already be in the project.
- What it does not stop: an agent can write a pool that the owner approves without reading it. The card shows every
  setup line and test command as they will run, and each project's repository and verdict.

Measured by:
- `__tests__/electron/endpoint-proxy.test.ts` (the token swap, both ids, no buffering, the holds);
- `inference-endpoints.test.ts` (the approval guard, the drop file);
- `services/trace-reader-token.test.ts` (the door);
- `trace-gate.test.ts`;
- `trace-scrub.test.ts`, `trace-scrub-personal.test.ts` (its failures listed first: what passes, what must stay, the
  overlaps with secrets, the numbering, Unicode) and `trace-upload.test.ts` (the upload, against a stand-in
  back-office);
- `e2e/trace-personal-data.spec.ts` (the upload document of a real session holding personal data, read in the main
  process);
- `e2e/traces-native.spec.ts` (the whole chain against a stand-in endpoint on loopback);
- `__tests__/electron/load-approval-boundary.test.ts` (who reaches the approval and the grants), `services/load-window.test.ts`,
  and `e2e/load-window-approval.spec.ts` (an agent's token, a forged run record and a stale hash, in the real app).
