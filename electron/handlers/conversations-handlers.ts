import { ipcMain } from 'electron';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DATA_DIR } from '../constants';
import type { AgentStatus, AppSettings } from '../types';
import { broadcastToAllWindows } from '../utils/broadcast';
import { buildFullPath } from '../utils/path-builder';
import { resolveCliBinary } from '../platform';
import { getProvider } from '../providers';
import { codexHome, readCodexModels } from '../providers/codex-cli';
import { modelsForProvider } from '../services/model-catalog';
import { readSecrets } from '../services/settings-secrets';
import { readAccountsSettings } from '../services/claude-accounts/registry';
import { claudeAuthStatus } from '../services/claude-accounts/auth';
import { projectsProblem } from '../services/claude-accounts/provision';
import { setStartGate } from '../core/agent-launch';
import { folderIssueOf, listRecentConversations, type ConversationProvider, type RecentConversationsResult } from '../services/recent-conversations';
import { conversationFileOf, freeToResume, takeUpConversations, type TakeUpConfig } from '../services/conversation-takeup';

/**
 * The window's channels for the last 30 days of conversations (3.0.0's first run, "Celles des 30 jours"):
 * conversations:listRecent, conversations:takeUp, and the progress of a listing ('conversations:progress'). IPC only:
 * no route of the local API and no MCP tool reaches them (conversations-ipc-only.test.ts), so no agent reads the
 * user's other conversations. The plan and the Audit's reads: reports/resume-30-days/PLAN.md and AUDIT.md.
 *
 * Taken up: Claude Code's conversations, and codex's (normal and no mode pass explicit approval flags since this
 * change, auto is --approve-for-me alone, measured: the Audit's D.1 and D.2). Pi's are listed as a source that is not
 * read yet, until its format is measured.
 */

export const CONVERSATIONS_CHANNELS = ['conversations:listRecent', 'conversations:takeUp'] as const;

export interface ConversationsDeps {
  agents: Map<string, AgentStatus>;
  saveAgents(): void;
  getAppSettings(): AppSettings;
  /** agent:create's own creation (ipc-handlers.ts createAgentFromConfig). */
  createAgent(config: {
    projectPath: string; name: string; skills: string[]; provider: ConversationProvider; permissionMode: AgentStatus['permissionMode'];
    model?: string; role: 'worker';
  }): Promise<{ id: string }>;
  readProjects(): string[];
  writeProjects(list: string[]): void;
}

/** The sessions Tars's agents and chats hold: never taken up twice. */
function heldSessions(agents: Iterable<AgentStatus>): Array<{ agentId: string; name: string; sessionIds: string[] }> {
  const held: Array<{ agentId: string; name: string; sessionIds: string[] }> = [];
  for (const a of agents) {
    held.push({ agentId: a.id, name: a.name || a.id, sessionIds: [a.resumableSessionId, a.currentSessionId, a.takenUpFrom?.sessionId].filter((s): s is string => !!s) });
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'chats.json'), 'utf8'));
    const chats: unknown[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.chats) ? parsed.chats : [];
    for (const c of chats) {
      const chat = c as { id?: unknown; title?: unknown; runnerId?: unknown; sessionIds?: unknown };
      if (!Array.isArray(chat.sessionIds)) continue;
      held.push({ agentId: typeof chat.runnerId === 'string' ? chat.runnerId : String(chat.id ?? ''), name: `the chat ${typeof chat.title === 'string' ? chat.title : ''}`.trim(), sessionIds: chat.sessionIds.filter((s): s is string => typeof s === 'string') });
    }
  } catch { /* no chats */ }
  return held;
}

/** Every string Tars keeps secret, for the titles' masking. */
function secretValues(): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string' && v.length >= 8) out.push(v);
    else if (v && typeof v === 'object') for (const x of Object.values(v as Record<string, unknown>)) walk(x);
  };
  try { walk(readSecrets()); } catch { /* none readable */ }
  return out;
}

/** Whether a process holds the file open (lsof, macOS and Linux); null where that cannot be told. */
function openByAnyProcess(file: string): Promise<boolean | null> {
  if (process.platform === 'win32') return Promise.resolve(null);
  return new Promise(resolve => {
    execFile('lsof', ['-t', '--', file], { timeout: 5_000, windowsHide: true, env: { ...process.env, PATH: buildFullPath() } }, (err, stdout) => {
      if (!err) return resolve(String(stdout).trim().length > 0);
      // lsof exits 1 when nothing holds the file; anything else (no lsof, a timeout) cannot tell.
      resolve((err as { code?: unknown }).code === 1 ? false : null);
    });
  });
}

export function registerConversationsHandlers(deps: ConversationsDeps): {
  /** At a taken-up agent's first start: null when it may start, else why not (the Audit's B.6). */
  firstStartRefusal(agent: AgentStatus): Promise<string | null>;
} {
  const home = os.homedir();
  const guards = { home, codexHome: codexHome(), piDir: path.join(home, '.pi', 'agent', 'sessions') };

  const installed = (provider: ConversationProvider): boolean => {
    const settings = deps.getAppSettings();
    const binary = getProvider(provider).resolveBinaryPath(settings);
    const env = { ...process.env, PATH: buildFullPath() };
    if (process.platform === 'win32') return resolveCliBinary(binary, env, 'win32').ok;
    if (path.isAbsolute(binary)) return fs.existsSync(binary);
    return (env.PATH ?? '').split(path.delimiter).some(d => d && fs.existsSync(path.join(d, binary)));
  };

  /** The accounts whose projects folder is their own (provision.ts projectsProblem): read as sources of their own. */
  const ownRoots = () => readAccountsSettings().accounts
    .filter(a => a.id !== 'default' && a.configDir && projectsProblem(a.configDir))
    .map(a => ({ accountId: a.id, label: a.label, dir: path.join(a.configDir as string, 'projects') }));
  const claudeRoots = () => [path.join(home, '.claude', 'projects'), ...ownRoots().map(r => r.dir)];
  const fileOf = (a: { provider: ConversationProvider; sessionId: string; projectPath: string }) =>
    conversationFileOf(a, { codexHome: guards.codexHome, claudeRoots: claudeRoots() });

  /** `claude auth status`'s organisation per account, kept for the window's session (10 minutes): a list reopened asks once. */
  const orgs = new Map<string, { organization: string | null; at: number }>();
  /** Each Tars account's organisation, from Claude Code's own status output (never accounts 2+'s .claude.json). */
  const accounts = async () => {
    const settings = readAccountsSettings();
    const binary = deps.getAppSettings().cliPaths?.claude || 'claude';
    const list = settings.accounts.filter(a => a.id === 'default' || (settings.enabled && a.enabled));
    if (!list.some(a => a.id === 'default')) list.unshift({ id: 'default', label: 'Account 1', configDir: null, enabled: true });
    return Promise.all(list.map(async a => {
      const kept = orgs.get(a.id);
      if (kept && Date.now() - kept.at < 10 * 60_000) return { id: a.id, label: a.label, organization: kept.organization };
      let organization: string | null = null;
      try {
        organization = (await claudeAuthStatus(binary, a.configDir ?? null)).orgId;
        orgs.set(a.id, { organization, at: Date.now() });
      } catch { /* not asked: unknown, and asked again next time */ }
      return { id: a.id, label: a.label, organization };
    }));
  };

  const list = async (days = 30, progress = false): Promise<RecentConversationsResult> => listRecentConversations({
    home, codexHome: guards.codexHome, piDir: guards.piDir, days,
    held: heldSessions(deps.agents.values()),
    accounts: await accounts(),
    claudeRoots: ownRoots(),
    secrets: secretValues(),
    openElsewhere: openByAnyProcess,
    cliInstalled: installed,
    ...(progress ? { onProgress: e => broadcastToAllWindows('conversations:progress', e) } : {}),
  });

  ipcMain.handle('conversations:listRecent', async (_event, params: unknown) => {
    const days = typeof (params as { days?: unknown })?.days === 'number' ? Math.min(Math.max(1, (params as { days: number }).days), 30) : 30;
    return list(days, true);
  });

  ipcMain.handle('conversations:takeUp', async (_event, params: unknown) => {
    const p = (params ?? {}) as { keys?: unknown; accounts?: unknown };
    const keys = Array.isArray(p.keys) ? p.keys.filter((k): k is string => typeof k === 'string') : [];
    const picked: Record<string, string> = {};
    if (p.accounts && typeof p.accounts === 'object') {
      const known = new Set(readAccountsSettings().accounts.map(a => a.id).concat('default'));
      for (const [k, v] of Object.entries(p.accounts as Record<string, unknown>)) if (typeof v === 'string' && known.has(v)) picked[k] = v;
    }
    return takeUpConversations({ keys, accounts: picked }, {
      list: () => list(30),
      openElsewhere: async c => {
        const file = fileOf({ provider: c.provider, sessionId: c.id, projectPath: c.folder });
        return file ? openByAnyProcess(file) : c.openElsewhere;
      },
      takenNames: folder => new Set([...deps.agents.values()].filter(a => a.projectPath === folder).map(a => a.name ?? '')),
      addProject: folder => {
        const projects = deps.readProjects();
        if (!projects.some(x => path.resolve(x) === path.resolve(folder))) deps.writeProjects([...projects, folder]);
      },
      create: async (config: TakeUpConfig) => {
        const { id } = await deps.createAgent({
          projectPath: config.projectPath, name: config.name, skills: [], provider: config.provider,
          permissionMode: config.permissionMode, role: 'worker', ...(config.model ? { model: config.model } : {}),
        });
        const agent = deps.agents.get(id);
        if (agent) {
          agent.resumableSessionId = config.resume.sessionId;
          if (config.claudeAccountPin) agent.claudeAccountPin = config.claudeAccountPin;
          agent.takenUpFrom = { provider: config.provider, sessionId: config.resume.sessionId, title: config.description, at: new Date().toISOString() };
          deps.saveAgents();
        }
        return { id };
      },
      newAgentMode: () => 'auto',
      offersModel: (provider, model) => {
        const known = provider === 'codex' ? readCodexModels(guards.codexHome).map(m => m.id) : modelsForProvider(provider).map(m => m.id);
        // An empty catalogue tells nothing: passed, and the answer says it could not be checked.
        return known.length === 0 ? null : known.includes(model);
      },
      codexHome: guards.codexHome,
      platform: process.platform,
      now: () => Date.now(),
    });
  });

  const firstStartRefusal = async (agent: AgentStatus): Promise<string | null> => {
    const from = agent.takenUpFrom;
    if (!from || from.started) return null;
    const conv = { provider: from.provider, sessionId: from.sessionId, projectPath: agent.projectPath };
    const verdict = await freeToResume(conv, {
      openElsewhere: async a => { const f = fileOf(a); return f ? openByAnyProcess(f) : null; },
      folderProblem: folder => folderIssueOf(folder, guards),
      platform: process.platform,
      lastActiveAt: async () => { const f = fileOf(conv); try { return f ? fs.statSync(f).mtimeMs : null; } catch { return null; } },
      now: () => Date.now(),
    });
    if (!verdict.ok) return verdict.reason;
    from.started = new Date().toISOString();
    deps.saveAgents();
    return null;
  };
  // Every start consults it, the window's and a task's (core/agent-launch.ts; the Audit's E.1 on #903).
  setStartGate(async agentId => {
    const agent = deps.agents.get(agentId);
    return agent ? firstStartRefusal(agent) : null;
  });

  return { firstStartRefusal };
}
