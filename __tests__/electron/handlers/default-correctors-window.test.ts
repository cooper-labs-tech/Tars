import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The window names the default correctors (reports/self-learning/PLAN.md §12 Q2, the Audit's binding of 07/12).
 *
 * The handlers are the real ones: agent:create and agent:update (ipc-handlers.ts), what the Agents page, New chat,
 * Projects, the terminals view and the team dialog call, and the lessons IPCs (lessons-handlers.ts); only node-pty is
 * replaced. The store is the real one, in the sandbox HOME's ~/.tars-private.
 *
 * How it fails, written before the code:
 * W1. The window creating an agent named "Tars-QA" does not make it a corrector of its project at once, without a
 *     confirmation; or one named otherwise is made one; or it lands in another project's list.
 * W2. The window renaming a worker to "Design Reviewer" does not bind it; or a window edit that keeps a name an agent
 *     gave ("QA", its effort changed, or the same name sent again) binds it.
 * W3. A window rename of an agent the owner removed binds it again.
 * W4. lessons:correctors does not suggest the project's agent-named reviewers, or suggests another project's; Make it a
 *     corrector (lessons:correctors:set) does not take one.
 * W5. lessons:thread does not show the project the migration's record of the agents it bound, or shows it another
 *     project's.
 * W6. A correctors write that fails (a full disk, a private folder that refuses writes) makes agent:create or
 *     agent:update fail for an agent the window did create or rename, skipping what follows the binding; or binds it
 *     anyway; or the agent is not offered instead. Make it a corrector there must fail aloud: the window says what
 *     failed.
 */

const { tmpHome } = vi.hoisted(() => ({
  tmpHome: process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:os').tmpdir(), `tars-default-correctors-window-${process.pid}-${Date.now()}`),
}));

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => tmpHome, default: { ...actual, homedir: () => tmpHome } };
});
vi.mock('node-pty', () => ({
  spawn: vi.fn(() => ({ pid: 5242, process: 'bash', write: vi.fn(), kill: vi.fn(), resize: vi.fn(), onData: vi.fn(), onExit: vi.fn() })),
}));
vi.mock('electron-updater', () => ({
  autoUpdater: {
    autoDownload: false, autoInstallOnAppQuit: true,
    on: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn(),
  },
}));
vi.mock('electron', () => ({
  app: {
    getPath: () => tmpHome, getAppPath: () => process.cwd(), isPackaged: false,
    getVersion: () => '1.7.9', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn(),
  },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, handler: unknown) => { handlers.set(channel, handler as Handler); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();

import { registerIpcHandlers, type IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';
import { registerLessonsHandlers } from '../../../electron/handlers/lessons-handlers';
import { agents, initAgentPty } from '../../../electron/core/agent-manager';
import { ptyProcesses } from '../../../electron/core/pty-manager';
import { resetResumeTracking } from '../../../electron/utils/resume-session';
import { resetAgentRestarts } from '../../../electron/core/agent-restart';
import { resetAgentWatch } from '../../../electron/services/agent-watch';
import { lessonsStore, resetLessonsStore } from '../../../electron/services/lessons-runtime';
import { migrateDefaultCorrectors } from '../../../electron/services/default-correctors';
import { isSuperAgent } from '../../../electron/utils';
import { privatePath } from '../../../electron/constants';
import type { AgentStatus, AppSettings } from '../../../electron/types';

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
  if (process.platform === 'win32') Object.defineProperty(process, 'platform', { ...hostPlatform, value: 'linux' });
});
afterAll(() => { Object.defineProperty(process, 'platform', hostPlatform); });

const project = path.join(tmpHome, 'tars');
const otherProject = path.join(tmpHome, 'sakartvelo');

function deps(): IpcHandlerDependencies {
  const fixed: Record<string, unknown> = {
    agents,
    ptyProcesses,
    saveAgents: vi.fn(),
    getAppSettings: () => ({} as AppSettings),
    initAgentPty: (agent: AgentStatus) => initAgentPty(agent, null, vi.fn(), vi.fn()),
    isSuperAgent,
  };
  return new Proxy(fixed, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
}

/** An agent as create_agent or update_agent would have left it: its name was given over the API. */
function record(id: string, fields: Partial<AgentStatus>): AgentStatus {
  const agent = {
    id, name: id, status: 'idle', provider: 'claude', projectPath: project,
    skills: [], output: [], lastActivity: new Date().toISOString(),
    permissionMode: 'bypass', model: 'claude-opus-5-5', effort: 'max',
    role: 'worker', orchestratorMode: false,
    ...fields,
  } as AgentStatus;
  agents.set(id, agent);
  return agent;
}

const create = (config: Record<string, unknown>) =>
  handlers.get('agent:create')!({}, { projectPath: project, skills: [], ...config }) as Promise<AgentStatus>;
const update = (params: Record<string, unknown>) =>
  handlers.get('agent:update')!({}, params) as Promise<{ success: boolean; error?: string; agent?: AgentStatus }>;
// Async as Electron's ipcMain.handle is: a handler that throws rejects the window's invoke.
const invoke = async (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
const correctorsOf = (p = project) => lessonsStore().correctorsOf(p);

beforeEach(() => {
  fs.rmSync(tmpHome, { recursive: true, force: true });
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(otherProject, { recursive: true });
  handlers.clear();
  agents.clear();
  ptyProcesses.clear();
  resetResumeTracking();
  resetAgentRestarts();
  resetAgentWatch();
  resetLessonsStore(undefined);
  registerIpcHandlers(deps());
  registerLessonsHandlers({ typeNote: () => true });
});

afterEach(() => {
  resetLessonsStore(undefined);
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe('W1. the window creates a reviewer', () => {
  it('binds it in its own project at once; another name binds nothing', async () => {
    const qa = await create({ name: 'Tars-QA' });
    const worker = await create({ name: 'Tars-Backend' });
    const far = await create({ name: 'QA', projectPath: otherProject });
    expect(correctorsOf()).toEqual([qa.id]);
    expect(correctorsOf(otherProject)).toEqual([far.id]);
    expect(correctorsOf()).not.toContain(worker.id);
  });
});

describe('W2. the window renames', () => {
  it('a worker renamed Design Reviewer is bound', async () => {
    record('w', { name: 'Tars-Frontend' });
    expect((await update({ id: 'w', name: 'Tars - Design Reviewer' })).success).toBe(true);
    expect(correctorsOf()).toEqual(['w']);
  });

  it('an edit that keeps a name an agent gave binds nothing, and a rename the window makes does', async () => {
    record('agent-named', { name: 'QA' });
    expect((await update({ id: 'agent-named', effort: 'high' })).success).toBe(true);
    expect((await update({ id: 'agent-named', name: 'QA' })).success).toBe(true);
    expect(correctorsOf()).toEqual([]);
    expect((await update({ id: 'agent-named', name: 'QA Lead' })).success).toBe(true);
    expect(correctorsOf()).toEqual(['agent-named']);
  });
});

describe('W3. the owner removed it', () => {
  it('a later window rename does not bind it again', async () => {
    const qa = await create({ name: 'Tars-QA' });
    expect(await invoke('lessons:correctors:set', project, [])).toBe(true);
    expect((await update({ id: qa.id, name: 'QA Lead' })).success).toBe(true);
    expect(correctorsOf()).toEqual([]);
  });
});

describe('W4. the suggestions', () => {
  it("lists the project's agent-named reviewers only, and Make it a corrector takes one", async () => {
    record('agent-named', { name: 'QA' });
    record('far-named', { name: 'Audit', projectPath: otherProject });
    record('plain', { name: 'Builder' });
    const qa = await create({ name: 'Tars-QA' });
    expect(await invoke('lessons:correctors', project)).toEqual({ correctors: [qa.id], suggested: ['agent-named'] });
    expect(await invoke('lessons:correctors', otherProject)).toEqual({ correctors: [], suggested: ['far-named'] });
    expect(await invoke('lessons:correctors:set', project, [qa.id, 'agent-named'])).toBe(true);
    expect(await invoke('lessons:correctors', project)).toEqual({ correctors: [qa.id, 'agent-named'], suggested: [] });
  });
});

describe("W5. the migration's notice", () => {
  it("is in its project's thread, and in no other", async () => {
    record('qa', { name: 'Tars-QA' });
    record('au', { name: 'Tars - Audit Engineer' });
    record('far', { name: 'Builder', projectPath: otherProject });
    const r = migrateDefaultCorrectors(agents.values(), { now: Date.UTC(2026, 11, 7, 9) });
    expect(r.ran).toBe(true);
    const thread = await invoke('lessons:thread', project) as { defaultsBound?: unknown };
    expect(thread.defaultsBound).toEqual({
      at: '2026-12-07T09:00:00.000Z',
      agents: [{ id: 'qa', name: 'Tars-QA' }, { id: 'au', name: 'Tars - Audit Engineer' }],
    });
    expect((await invoke('lessons:thread', otherProject) as { defaultsBound?: unknown }).defaultsBound).toBeUndefined();
  });
});

describe('W6. a correctors write that fails', () => {
  it('the window still creates and renames, binds no one, offers them, and its own naming fails aloud', async () => {
    // A folder where the write puts its temporary file: every write of the list fails, as on a full disk.
    fs.mkdirSync(`${privatePath('lesson-correctors.json')}.tmp`, { recursive: true });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      record('w', { name: 'Tars-Frontend' });
      const qa = await create({ name: 'Tars-QA' });
      expect(qa.name).toBe('Tars-QA');
      expect(agents.get(qa.id)?.name).toBe('Tars-QA');
      const renamed = await update({ id: 'w', name: 'QA Lead' });
      expect(renamed).toMatchObject({ success: true });
      expect(agents.get('w')!.name).toBe('QA Lead');
      expect(await invoke('lessons:correctors', project)).toEqual({ correctors: [], suggested: ['w', qa.id] });
      await expect(invoke('lessons:correctors:set', project, [qa.id])).rejects.toThrow();
      expect(correctorsOf()).toEqual([]);
    } finally {
      quiet.mockRestore();
    }
  });
});
