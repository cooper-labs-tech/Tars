import * as fs from 'fs';
import * as path from 'path';
import { codexRolloutOf } from '../providers/codex-cli';
import type { AgentPermissionMode } from '../types';
import type { ConversationProvider, RecentConversation } from './recent-conversations';

/**
 * Conversations of the last 30 days taken up as agents (3.0.0's first run, the owner's "Celles des 30 jours"): one
 * permanent worker per conversation, on the conversation itself, made asleep. The plan and the Audit's two reads:
 * reports/resume-30-days/PLAN.md and AUDIT.md; conversation-takeup.test.ts says each way this goes wrong.
 *
 * The window sends keys and nothing else is trusted from it: the service lists again itself and acts only on what that
 * listing finds (its folder, id and account). The agent is named "<folder> <date>", never after the title, which is a
 * summary of the user's words and only its description; it takes the mode the window gives a new agent, never the
 * transcript's; it is pinned to the account its conversation was begun on. Claude Code's take-up and codex's are wired
 * here; codex's waits for the Audit's D.1 and D.2 in the window (handlers/conversations-handlers.ts), Pi's for its
 * measure.
 */

export interface TakeUpConfig {
  projectPath: string;
  name: string;
  provider: ConversationProvider;
  permissionMode: AgentPermissionMode;
  model?: string;
  role: 'worker';
  /** Claude Code: the account its conversation was begun on. */
  claudeAccountPin?: string;
  /** The conversation's title, masked: the card's description, never the name. */
  description: string | null;
  /** What its first start resumes. */
  resume: { sessionId: string; codexHome?: string };
}

export interface TakeUpDeps {
  list(): Promise<{ conversations: RecentConversation[] }>;
  /** Asked again now, never the listing's answer. */
  openElsewhere(c: RecentConversation): Promise<boolean | null>;
  /** The names of the agents of that project. */
  takenNames(folder: string): Set<string>;
  /** The folder made a project (projects.json), once its first agent is made. */
  addProject(folder: string): void;
  /** agent:create's own creation, then what it resumes and its account set. */
  create(config: TakeUpConfig): Promise<{ id: string }>;
  /** The mode the window gives a new agent. */
  newAgentMode(): AgentPermissionMode;
  /** Whether the provider still offers the model; null when Tars cannot tell (its catalogue unread). */
  offersModel(provider: ConversationProvider, model: string): boolean | null;
  /** The CODEX_HOME Tars runs codex with: the one its conversations are read from. */
  codexHome: string;
  platform: NodeJS.Platform;
  now(): number;
  cap?: number;
}

export type TakeUpCode = 'not-found' | 'held' | 'folder-gone' | 'folder-unsafe' | 'cli-missing' | 'open-elsewhere' | 'account-unknown' | 'over-cap' | 'failed';

export type TakeUpResult =
  | { key: string; success: true; agentId: string; name: string; note?: string }
  | { key: string; success: false; code: TakeUpCode; error: string };

export const TAKE_UP_CAP = 50;
/** On Windows, where nobody can tell whether a file is open: a conversation this recent may still be in use. */
const RECENT_MS = 10 * 60_000;

const CLI_NAME: Record<ConversationProvider, string> = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi' };

/** "<folder> <date>", and " 2", " 3"... when the project has that name already. */
function nameFor(c: RecentConversation, taken: Set<string>): string {
  const base = `${path.basename(c.folder.replace(/[\\/]+$/, '')) || 'project'} ${c.lastActiveAt.slice(0, 10)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

export async function takeUpConversations(
  params: { keys: string[]; accounts?: Record<string, string> },
  deps: TakeUpDeps,
): Promise<{ results: TakeUpResult[] }> {
  const cap = deps.cap ?? TAKE_UP_CAP;
  const listed = new Map((await deps.list()).conversations.map(c => [c.key, c]));
  const results: TakeUpResult[] = [];
  const madeNow = new Map<string, string>();
  const addedProjects = new Set<string>();
  let made = 0;
  const refuse = (key: string, code: TakeUpCode, error: string) => results.push({ key, success: false, code, error });

  for (const key of Array.isArray(params?.keys) ? params.keys : []) {
    const c = typeof key === 'string' ? listed.get(key) : undefined;
    if (!c) { refuse(String(key), 'not-found', 'Tars finds no such conversation of the last 30 days.'); continue; }
    if (c.held) { refuse(key, 'held', `It is already the agent ${c.held.name}.`); continue; }
    if (madeNow.has(key)) { refuse(key, 'held', `It is already the agent ${madeNow.get(key)}.`); continue; }
    if (c.unreadable) { refuse(key, 'failed', `Its lines could not be read: ${c.unreadable}.`); continue; }
    if (c.folderIssue) { refuse(key, 'folder-unsafe', `Its folder ${c.folder} cannot be a project: ${c.folderIssue}.`); continue; }
    if (!c.folderExists) { refuse(key, 'folder-gone', `Its folder ${c.folder} is not there any more.`); continue; }
    if (!c.cliInstalled) { refuse(key, 'cli-missing', `${CLI_NAME[c.provider]} is not installed: install it to take this conversation up.`); continue; }
    if (c.provider === 'pi') { refuse(key, 'failed', 'Pi\'s conversations cannot be taken up yet: their format is still to be measured.'); continue; }
    let pin: string | undefined;
    if (c.provider === 'claude' && c.account !== null) {
      if (typeof c.account === 'object') pin = c.account.id;
      else if (typeof params.accounts?.[key] === 'string' && params.accounts[key]) pin = params.accounts[key];
      else {
        refuse(key, 'account-unknown', c.account === 'ambiguous'
          ? 'Two of your Claude accounts share its organisation: pick the one it goes on.'
          : 'It was begun on a Claude account Tars does not have: pick the account it goes on, or add that one.');
        continue;
      }
    }
    const open = await deps.openElsewhere(c);
    if (open === true) { refuse(key, 'open-elsewhere', 'It is open in another terminal: close it there first.'); continue; }
    if (open === null && deps.platform === 'win32' && deps.now() - Date.parse(c.lastActiveAt) < RECENT_MS) {
      refuse(key, 'open-elsewhere', 'It was active in the last 10 minutes, and Windows cannot tell whether it is still open: close it, then try again.');
      continue;
    }
    if (made >= cap) { refuse(key, 'over-cap', `${cap} conversations are taken up per call: take this one up in the next.`); continue; }

    const name = nameFor(c, deps.takenNames(c.folder));
    const offered = c.model ? deps.offersModel(c.provider, c.model) : false;
    const unchecked = offered === null;
    const config: TakeUpConfig = {
      projectPath: c.folder, name, provider: c.provider, permissionMode: deps.newAgentMode(), role: 'worker',
      ...(offered !== false && c.model ? { model: c.model } : {}),
      ...(pin ? { claudeAccountPin: pin } : {}),
      description: c.title,
      resume: c.provider === 'codex' ? { sessionId: c.id, codexHome: deps.codexHome } : { sessionId: c.id },
    };
    try {
      const { id } = await deps.create(config);
      made++;
      madeNow.set(key, name);
      if (!addedProjects.has(c.folder)) { deps.addProject(c.folder); addedProjects.add(c.folder); }
      const note = !c.model ? undefined
        : unchecked ? `${c.model}: whether it is still offered could not be checked, so it starts on it.`
          : !offered ? `${c.model} is no longer offered: it starts on the default model.` : undefined;
      results.push({ key, success: true, agentId: id, name, ...(note ? { note } : {}) });
    } catch (err) {
      const why = (err instanceof Error ? err.message : String(err)).replace(/[.\s]+$/, '');
      refuse(key, 'failed', `The agent could not be made: ${why}.`);
    }
  }
  return { results };
}

/**
 * At a taken-up agent's first start, the conversation checked again (the Audit's B.6): the listing was made when the
 * agent was, asleep since. Open in another terminal, or a folder that no longer passes the guards: refused with why.
 */
export async function freeToResume(
  agent: { provider: ConversationProvider; sessionId: string; projectPath: string },
  deps: {
    openElsewhere(agent: { provider: ConversationProvider; sessionId: string; projectPath: string }): Promise<boolean | null>;
    folderProblem(folder: string): string | null;
    platform: NodeJS.Platform;
    /** When its conversation was last written (its file's time), for Windows's rule. */
    lastActiveAt?(): Promise<number | null>;
    now?(): number;
  },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const problem = deps.folderProblem(agent.projectPath);
  if (problem) return { ok: false, reason: `Its folder no longer passes a project's guards: ${problem.replace(/[.\s]+$/, '')}.` };
  const open = await deps.openElsewhere(agent);
  if (open === true) return { ok: false, reason: 'Its conversation is open in another terminal: close it there, then start this agent.' };
  // Windows cannot tell whether a file is open (the Audit's E.3): one written in the last 10 minutes may still be.
  if (open === null && deps.platform === 'win32' && deps.lastActiveAt) {
    const at = await deps.lastActiveAt();
    if (at !== null && (deps.now ? deps.now() : Date.now()) - at < RECENT_MS) {
      return { ok: false, reason: 'Its conversation was active in the last 10 minutes, and Windows cannot tell whether it is still open: close it, then start this agent.' };
    }
  }
  return { ok: true };
}

/**
 * The file a conversation lives in, to ask whether a process holds it open (the Audit's E.3): a codex rollout under
 * CODEX_HOME/sessions (codexRolloutOf), a Claude Code transcript in any of the projects folders the listing reads
 * (~/.claude/projects, and an account's own). Null when it is not found.
 */
export function conversationFileOf(
  agent: { provider: ConversationProvider; sessionId: string; projectPath: string },
  where: { codexHome: string; claudeRoots: string[] },
): string | null {
  if (agent.provider === 'codex') return codexRolloutOf(agent.sessionId, where.codexHome) ?? null;
  if (agent.provider !== 'claude' || !/^[0-9a-zA-Z-]{8,64}$/.test(agent.sessionId)) return null;
  for (const root of where.claudeRoots) {
    let dirs: string[];
    try { dirs = fs.readdirSync(root); } catch { continue; }
    for (const d of dirs) {
      const f = path.join(root, d, `${agent.sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  }
  return null;
}
