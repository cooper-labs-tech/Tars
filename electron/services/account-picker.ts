import type * as pty from 'node-pty';
import type { AgentStatus } from '../types';
import { agents, appendAgentOutput, saveAgents } from '../core/agent-manager';
import { ptyProcesses, endTerminalTree } from '../core/pty-manager';
import { screenRows } from '../core/terminal-mirror';
import { setClaudeScreenWatch } from '../core/agent-pty';
import { launchAgent } from '../core/agent-launch';
import { sessionTail } from '../core/delivery-proof';
import { copyKey, lastAnswerIn, lastOwnerIn, newConversationNote, readAccountPicker, type PickerScreen } from '../core/account-picker';
import { signedInAccounts } from './claude-accounts/registry';
import { keptSender } from './agent-queues';
import { emitAgentStatus } from './agent-events';
import { scheduleTick } from '../utils/agents-tick';
import { broadcastToAllWindows } from '../utils/broadcast';
import { safeGit } from '../utils/safe-git';

/**
 * An agent's CLI stopped on Claude Code's account picker, and what Tars does about it (the six tasks of 2026-12-08
 * that never ran; core/account-picker.ts reads the screen).
 *
 * Tars resumes an agent's conversation when it wakes it, on the first start of a run, and on a restart or an account
 * move (`claude --resume`). Claude Code 2.1.339 stops such a start on its picker when the conversation's last owner is
 * another account than the one signed in: the owner signed account 1 in to another account on 08/12, and every agent
 * woken on a conversation of the old one stopped there, its task on the command line never run, and its requester
 * told 15 minutes later that the CLI never took the message. The picker sends no hook: only the screen says so.
 *
 * Agents are permanent and their conversation is their memory (the owner's principle), so:
 * - the conversation was started on one of Tars's own accounts (account 1 or one added in Settings, the account
 *   moves' case and the 08/12 one): Tars answers with Claude Code's own "Copy to ... and continue", then the consent
 *   screen's Continue, checking on the screen before every Enter that the line selected is that one. Claude Code
 *   copies the conversation (its last compaction summary and every message since) to a new session the signed-in
 *   account owns, the original staying with the account that started it, and runs the task in the copy. Tars accepts
 *   that copy's consent ("shares its history, including the files that Claude read, with that account") only between
 *   two accounts the user signed in to in Tars;
 * - started on an account Tars does not have, or offered no copy: Tars never answers for it. It ends that CLI (the
 *   picker ignores SIGTERM: the tree's SIGKILL) and starts the agent on a new conversation that opens with a note
 *   from Tars (who it is, where it works, its last answer there), then its task.
 * Either way nothing is typed into the picker (the writer holds every message on its footer: terminal-mirror.ts
 * dialogOnScreen), Enter is never pressed on a line Tars did not choose, and the window is told: the agent reads
 * `waiting` on a question, its record says what happened (AgentStatus.accountPicker), and a line in its terminal.
 */

/** What a picker in progress is at, per agent; in memory only: a restart of Tars sees it again on the screen. */
interface InProgress {
  phase: 'copying' | 'starting-over';
  /** The conversation the picker is about. */
  session: string;
  /** What it read when it last pressed a key, and when: a screen not yet redrawn is never answered twice. */
  pressed?: { what: string; at: number };
  keys: number;
  /** When it confirmed the consent's Continue: a session registered after it is the copy. */
  confirmedAt?: number;
  /** Reads with no line seen selected, in a row. */
  blind: number;
  statusBefore: AgentStatus['status'];
}

const inProgress = new Map<string, InProgress>();
const debounce = new Map<string, NodeJS.Timeout>();

/** How long after the last chunk the screen is read: the CLI draws a screen in several. */
const SETTLE_MS = 150;
/** Keys at most to reach the copy and confirm both screens: three arrows and two Enters, with room to spare. */
const MAX_KEYS = 12;
/** How often, and how many times, a screen with no line seen selected is read again before Tars gives up on it. */
const BLIND_EVERY_MS = 500;
const BLIND_MAX = 10;
/** How long the copy's session has to register after the consent's Continue. */
const COPY_REGISTERS_MS = 60_000;

/** Called by main.ts at startup, beside the dialog probe. */
export function wireAccountPicker(): void {
  setClaudeScreenWatch((agentId, terminal) => {
    clearTimeout(debounce.get(agentId));
    const timer = setTimeout(() => { debounce.delete(agentId); check(agentId, terminal); }, SETTLE_MS);
    timer.unref();
    debounce.set(agentId, timer);
  });
}

function check(agentId: string, terminal: pty.IPty): void {
  const agent = agents.get(agentId);
  if (!agent || !agent.ptyId || ptyProcesses.get(agent.ptyId) !== terminal) return;
  const state = inProgress.get(agentId);
  if (state?.phase === 'starting-over') return;
  const rows = screenRows(terminal);
  const screen = rows ? readAccountPicker(rows) : null;
  if (!screen) return;
  if (!state) { firstSight(agent, terminal, screen); return; }
  answer(agent, terminal, state, screen);
}

/** The conversation the picker is about, and the account its transcript says started it. */
function conversationOf(agent: AgentStatus): { session: string; owner?: string; tail: string } | undefined {
  for (const session of [agent.currentSessionId, agent.resumableSessionId, agent.forkedFromSessionId]) {
    if (!session) continue;
    const tail = sessionTail({ ...agent, currentSessionId: session });
    const owner = lastOwnerIn(tail);
    if (owner) return { session, owner, tail };
  }
  const session = agent.currentSessionId ?? agent.resumableSessionId;
  return session ? { session, tail: '' } : undefined;
}

function tell(agent: AgentStatus, line: string): void {
  appendAgentOutput(agent, `\r\n[Tars] ${line}\r\n`);
}

function shown(agent: AgentStatus): void {
  agent.lastActivity = new Date().toISOString();
  saveAgents();
  scheduleTick();
  emitAgentStatus(agent.id);
  broadcastToAllWindows('agent:status', {
    type: 'status', agentId: agent.id, status: agent.status, timestamp: agent.lastActivity, waitingReason: agent.waitingReason,
  });
}

function firstSight(agent: AgentStatus, terminal: pty.IPty, screen: PickerScreen): void {
  const conversation = conversationOf(agent);
  const session = conversation?.session ?? 'unknown';
  const account = conversation?.owner ? signedInAccounts().find((a) => a.accountUuid === conversation.owner) : undefined;
  const from = account?.label ?? null;
  const canCopy = !!account && (screen.kind === 'consent' || screen.options.includes('copy'));
  const state: InProgress = { phase: canCopy ? 'copying' : 'starting-over', session, keys: 0, blind: 0, statusBefore: agent.status };
  inProgress.set(agent.id, state);
  agent.accountPicker = { since: new Date().toISOString(), session, from, outcome: canCopy ? 'copying' : 'new-conversation' };
  agent.status = 'waiting';
  agent.waitingReason = 'account';
  agent.waitingOn = {
    kind: 'question',
    text: canCopy
      ? `Claude Code asks which account continues its conversation, started on ${from}: Tars is copying it to the account it runs on`
      : 'Claude Code asks which account continues its conversation, started on an account Tars does not have: Tars starts it on a new conversation',
  };
  console.log(`[account-picker] ${agent.name || agent.id}: Claude Code's account picker on session ${session}, started on ${from ?? 'an account Tars does not have'}: ${canCopy ? 'answering with its copy' : 'starting over'}`);
  if (canCopy) {
    tell(agent, `This conversation was started on another Claude account (${from} in Tars). Tars continues it with Claude Code's own copy to the account this agent runs on: its last summary and every message since go to that account, and the original stays with ${from}.`);
    shown(agent);
    answer(agent, terminal, state, screen);
    return;
  }
  tell(agent, from
    ? `This conversation was started on another Claude account (${from} in Tars), and Claude Code offers no copy of it. Tars ends this CLI and starts the agent on a new conversation that opens with a note: who it is, where it works, its last answer.`
    : 'This conversation was started on another Claude account, one that is not signed in in Tars: Tars does not copy it there. It ends this CLI and starts the agent on a new conversation that opens with a note: who it is, where it works, its last answer.');
  shown(agent);
  void startOver(agent, terminal, state, from, conversation?.tail ?? '');
}

function answer(agent: AgentStatus, terminal: pty.IPty, state: InProgress, screen: PickerScreen): void {
  if (state.phase !== 'copying') return;
  if (screen.kind === 'picker' && !screen.options.includes('copy')) {
    // Claude Code took the copy back (a session it says cannot be copied): never a key more.
    state.phase = 'starting-over';
    tell(agent, 'Claude Code offers no copy of this conversation: Tars ends this CLI and starts the agent on a new conversation that opens with a note.');
    void startOver(agent, terminal, state, agent.accountPicker?.from ?? null, conversationOf(agent)?.tail ?? '');
    return;
  }
  const key = copyKey(screen);
  if (key === null) {
    // No line seen selected: read again, a few times, then leave it to the person at the terminal.
    if (++state.blind > BLIND_MAX) { giveUp(agent, 'no line of it could be seen selected'); return; }
    const timer = setTimeout(() => check(agent.id, terminal), BLIND_EVERY_MS);
    timer.unref();
    return;
  }
  state.blind = 0;
  const what = `${screen.kind}:${screen.selected}`;
  // The screen this key answers is the one it was pressed on, not redrawn yet: wait for its redraw.
  if (state.pressed?.what === what && Date.now() - state.pressed.at < 2_000) return;
  if (++state.keys > MAX_KEYS) { giveUp(agent, `${MAX_KEYS} keys did not reach the copy`); return; }
  state.pressed = { what, at: Date.now() };
  terminal.write(key);
  if (screen.kind === 'consent' && key === '\r') {
    state.confirmedAt = Date.now();
    awaitCopy(agent.id, state);
  }
}

/** The copy's session registers through SessionStart, with no chunk of output owed to Tars: watched by the clock. */
function awaitCopy(agentId: string, state: InProgress): void {
  const deadline = Date.now() + COPY_REGISTERS_MS;
  const look = () => {
    const agent = agents.get(agentId);
    if (!agent || inProgress.get(agentId) !== state) return;
    const registered = agent.sessionRegisteredAt ? Date.parse(agent.sessionRegisteredAt) : 0;
    if (registered >= (state.confirmedAt ?? Infinity) && agent.currentSessionId && agent.currentSessionId !== state.session) {
      copied(agent, state);
      return;
    }
    if (Date.now() > deadline) { giveUp(agent, 'the copy\'s session never came up'); return; }
    setTimeout(look, 250).unref();
  };
  setTimeout(look, 250).unref();
}

function copied(agent: AgentStatus, state: InProgress): void {
  inProgress.delete(agent.id);
  const copy = agent.currentSessionId!;
  agent.accountPicker = { ...agent.accountPicker!, outcome: 'copied', copy, at: new Date().toISOString() };
  // Its next resume is the copy, which the account it runs on owns (registerSession set it already).
  agent.resumableSessionId = copy;
  agent.forkedFromSessionId = undefined;
  if (agent.status === 'waiting' && agent.waitingReason === 'account') {
    agent.status = state.statusBefore === 'waiting' ? 'idle' : state.statusBefore;
    agent.waitingReason = undefined;
  }
  agent.waitingOn = undefined;
  console.log(`[account-picker] ${agent.name || agent.id}: continues in Claude Code's copy, session ${copy}`);
  tell(agent, `Copied: this agent continues in session ${copy.slice(0, 8)}, on the account it runs on.`);
  shown(agent);
}

/** Tars stops answering, and says so: the person at the terminal decides, and nothing is typed there meanwhile. */
function giveUp(agent: AgentStatus, why: string): void {
  inProgress.delete(agent.id);
  agent.accountPicker = { ...agent.accountPicker!, outcome: 'failed', at: new Date().toISOString() };
  agent.waitingOn = { kind: 'question', text: 'Claude Code asks which account continues its conversation, and Tars could not answer it: choose in its terminal' };
  console.warn(`[account-picker] ${agent.name || agent.id}: stopped answering the account picker: ${why}`);
  tell(agent, `Tars could not answer Claude Code's account question (${why}): choose in this terminal. Nothing is typed into it meanwhile.`);
  shown(agent);
}

async function branchOf(cwd: string | undefined): Promise<string | undefined> {
  if (!cwd) return undefined;
  try {
    const branch = (await safeGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 3_000 })).stdout.trim();
    return branch && branch !== 'HEAD' ? branch : undefined;
  } catch {
    return undefined;
  }
}

/**
 * End the CLI on the picker and start the agent on a new conversation that opens with Tars's note, then its task:
 * as a restart ends a terminal (core/agent-restart.ts), its session the tombstone, and never on the old conversation.
 */
async function startOver(agent: AgentStatus, terminal: pty.IPty, state: InProgress, from: string | null, tail: string): Promise<void> {
  state.phase = 'starting-over';
  const pending = agent.pendingDelivery;
  const task = pending?.task?.trim() ? pending.task : '';
  const sender = keptSender(pending?.sender);
  const cwd = agent.worktreePath ?? agent.projectPath;
  const note = newConversationNote({
    name: agent.name || agent.id, role: agent.role, project: agent.projectPath, cwd, branch: await branchOf(cwd),
    session: state.session, lastAnswer: lastAnswerIn(tail), account: from,
  });
  // The CLI on the picker first, by the pid its own SessionStart gave and the registration checked against this
  // terminal: the picker ignores SIGTERM, and the tree's SIGKILL needs a read of the process table that a loaded
  // machine can make late, which left the CLI running on its own (this PR's E2E, under a swapping machine).
  const cliPid = agent.sessionPtyId === agent.ptyId ? agent.sessionCliPid : undefined;
  if (cliPid) {
    try {
      process.kill(cliPid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  }
  // Then the terminal, as a restart ends it: out of the map first, so its exit is nobody's error.
  if (agent.ptyId && ptyProcesses.get(agent.ptyId) === terminal) ptyProcesses.delete(agent.ptyId);
  void endTerminalTree(terminal).catch((err) => console.warn(`[account-picker] ${agent.name || agent.id}: the terminal on the picker did not end cleanly:`, err));
  agent.sessionCliPid = undefined;
  if (agent.currentSessionId) agent.lastKilledSessionId = agent.currentSessionId;
  agent.currentSessionId = undefined;
  agent.ptyId = undefined;
  agent.ptyCwd = undefined;
  agent.pendingDelivery = undefined;
  // Never resumed again: the next start would stop on the same picker.
  agent.resumableSessionId = undefined;
  agent.forkedFromSessionId = undefined;
  agent.waitingReason = undefined;
  agent.waitingOn = undefined;
  agent.status = state.statusBefore === 'waiting' ? 'idle' : state.statusBefore;
  saveAgents();
  const result = await launchAgent(agent.id, task ? `${note}\n\n${task}` : note, { resumeSessionId: null, message: true, ...(sender ? { sender } : {}) })
    .catch((err: unknown) => ({ success: false as const, error: err instanceof Error ? err.message : String(err) }));
  inProgress.delete(agent.id);
  const live = agents.get(agent.id) ?? agent;
  if (result.success) {
    live.accountPicker = { ...live.accountPicker!, outcome: 'new-conversation', at: new Date().toISOString() };
    console.log(`[account-picker] ${live.name || live.id}: started on a new conversation, with Tars's note`);
  } else {
    live.accountPicker = { ...live.accountPicker!, outcome: 'failed', at: new Date().toISOString() };
    live.status = 'error';
    live.error = `Its conversation was started on another Claude account, and the new conversation Tars started for it failed: ${result.error}`;
    console.error(`[account-picker] ${live.name || live.id}: the new conversation did not start: ${result.error}`);
  }
  shown(live);
}

/** Test seam. */
export function resetAccountPicker(): void {
  inProgress.clear();
  for (const timer of debounce.values()) clearTimeout(timer);
  debounce.clear();
}
