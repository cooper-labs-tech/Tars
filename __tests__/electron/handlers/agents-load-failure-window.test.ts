import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * What the window meets while Tars could not read agents.json (agents-file-unreadable.test.ts has the store).
 *
 * How it fails, written before the fix:
 * F10. An agent created while the load has failed is shown, then gone at the next launch: no save may write it.
 *      agent:create must refuse with the reason before it makes anything. (POST /api/agents: role-routes.test.ts.
 *      A chat's runner needs its orchestrator in the fleet, which is empty while the load has failed.)
 * F11. agent:list answers [] and the window says "no agent yet". It must reject with the reason, which the pages
 *      show with Retry (#795), and read agents.json again first: put right, it answers the fleet.
 * F12. Nothing tells the owner. On each load of the main window while the load has failed: one dialog with the
 *      reason and where the copy is, Retry and Close. Retry reads agents.json again and, read, reloads the window;
 *      still broken, it asks again. Close does nothing more. No dialog when the load did not fail.
 * F14. The disk janitor and the folders no agent owns read the fleet to tell what is an agent's (the Audit's S2 on
 *      #813): with the empty fleet of a load that failed, the janitor offers each agent's temporary folder as one no
 *      agent has, its worktree guard protects no agent's worktree, and the orphan folders own nothing. While the load
 *      has failed, the scan, the listing and the removal answer the reason instead, and nothing is offered or removed.
 * F15. A load of the window while its dialog is open (a reload after a crash, a dev reload) queues a second dialog
 *      behind it (the Audit's N3): one at a time, and a load after it is answered asks again.
 * F16. What F14 answers is wrong (the Audit's S3 and N5 on #813). The listing rejects, and a rejection reaches the
 *      window as "Error invoking remote method ...", so the row drops it and says "None", which nothing was looked at
 *      to say: it must resolve as an empty listing that carries the reason as `refusal`. And the janitor and the
 *      orphan folders say agent:create's sentence ("no agent can be created"), not theirs: "Tars could not read your
 *      agents (<reason>), so it cannot tell an agent's folder from nobody's: nothing is offered until it can." Or,
 *      fixed, a listing carries `refusal` once the agents are read again.
 */

// Hoisted: the mocks below read them, and run before this file's own lines.
const { tmp, AGENTS_FILE } = await vi.hoisted(async () => {
  const fsH = await import('node:fs');
  const osH = await import('node:os');
  const pathH = await import('node:path');
  const dir = fsH.mkdtempSync(pathH.join(osH.tmpdir(), 'tars-agents-window-'));
  return { tmp: dir, AGENTS_FILE: pathH.join(dir, 'agents.json') };
});
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
const box = vi.hoisted(() => ({
  answers: [] as number[],
  shown: [] as Array<{ message?: string; detail?: string; buttons?: string[] }>,
  /** Set: the next dialog stays open until it settles, with its answer. */
  held: null as Promise<number> | null,
}));

vi.mock('../../../electron/constants', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, DATA_DIR: tmp, AGENTS_FILE };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron-updater', () => ({
  autoUpdater: { autoDownload: false, autoInstallOnAppQuit: true, on: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn() },
}));
vi.mock('electron', () => ({
  app: {
    getPath: () => process.env.HOME, getAppPath: () => process.cwd(), isPackaged: false,
    getVersion: () => '2.0.6', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn(),
  },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [], getFocusedWindow: () => null }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => { handlers.set(channel, fn); }, on: vi.fn() },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: {
    showOpenDialog: vi.fn(),
    showMessageBox: vi.fn(async (...args: unknown[]) => {
      box.shown.push(args[args.length - 1] as { message?: string; detail?: string; buttons?: string[] });
      // Asked again past ten, it stays open, as one nobody answers: a dialog that comes back after Close would
      // otherwise loop until the worker runs out of memory, and fail no case.
      if (box.shown.length > 10) return new Promise<never>(() => undefined);
      if (box.held) {
        const held = box.held;
        box.held = null;
        return { response: await held };
      }
      return { response: box.answers.shift() ?? 1 };
    }),
  },
  clipboard: { writeText: vi.fn() },
}));

import type { IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';
import * as manager from '../../../electron/core/agent-manager';

const watchAgentsLoad = async (win: unknown) =>
  (await import('../../../electron/core/agents-load-notice')).watchAgentsLoad(win as never);

const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
const fleet = (...ids: string[]) => JSON.stringify({
  version: 4,
  agents: ids.map((id) => ({ id, name: id, status: 'idle', projectPath: tmp, output: [], skills: [], provider: 'claude', lastActivity: '2026-12-06T00:00:00.000Z' })),
});
const BROKEN = '{"version": 4, "agents": [';

/** A main window as the notice sees it: its page's loads, and a reload. */
function window() {
  const webContents = Object.assign(new EventEmitter(), { reload: vi.fn() });
  return { win: { webContents, isDestroyed: () => false }, webContents };
}
/** Every dialog the notice shows has been answered. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeAll(async () => {
  const deps = new Proxy({ agents: manager.agents, getClaudeSkills: async () => [] } as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
  (await import('../../../electron/handlers/ipc-handlers')).registerIpcHandlers(deps);
}, 60_000);

beforeEach(() => {
  for (const f of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, f), { recursive: true, force: true });
  manager.agents.clear();
  box.answers.length = 0;
  box.shown.length = 0;
  box.held = null;
  fs.writeFileSync(AGENTS_FILE, BROKEN);
  manager.loadAgents();
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('while Tars could not read agents.json', () => {
  it('F10. agent:create refuses with the reason, and makes nothing', async () => {
    await expect(call('agent:create', { projectPath: tmp, skills: [] })).rejects.toThrow(/could not read your agents/);
    expect(manager.agents.size).toBe(0);
    expect(fs.readFileSync(AGENTS_FILE, 'utf-8')).toBe(BROKEN);
  });

  it('F11. agent:list rejects with the reason, and answers the fleet once agents.json is put right', async () => {
    await expect(call('agent:list')).rejects.toThrow(/could not read your agents/);
    fs.writeFileSync(AGENTS_FILE, fleet('a', 'b'));
    const listed = await call('agent:list') as Array<{ id: string }>;
    expect(listed.map((a) => a.id)).toEqual(['a', 'b']);
  });
});

describe('the dialog on the main window', () => {
  it('F12. one dialog per load, with the reason and the copy; Close does nothing more', async () => {
    const { win, webContents } = window();
    await watchAgentsLoad(win);
    webContents.emit('did-finish-load');
    await settled();

    expect(box.shown).toHaveLength(1);
    expect(box.shown[0].message).toBe('Tars could not read your agents');
    expect(box.shown[0].detail).toContain(manager.agentsLoadFailure()!.copy!);
    expect(box.shown[0].buttons).toEqual(['Retry', 'Close']);
    expect(webContents.reload).not.toHaveBeenCalled();
    expect(fs.readFileSync(AGENTS_FILE, 'utf-8')).toBe(BROKEN);
  });

  it('F12. Retry, still broken, asks again; put right, reads the fleet and reloads the window', async () => {
    const { win, webContents } = window();
    await watchAgentsLoad(win);
    box.answers.push(0, 1);
    webContents.emit('did-finish-load');
    await settled();
    expect(box.shown).toHaveLength(2);
    expect(webContents.reload).not.toHaveBeenCalled();

    fs.writeFileSync(AGENTS_FILE, fleet('a'));
    box.answers.push(0);
    webContents.emit('did-finish-load');
    await settled();
    expect(box.shown).toHaveLength(3);
    expect([...manager.agents.keys()]).toEqual(['a']);
    expect(webContents.reload).toHaveBeenCalledTimes(1);
  });

  it('F12. no dialog when the load did not fail', async () => {
    fs.writeFileSync(AGENTS_FILE, fleet('a'));
    expect(manager.retryAgentsLoad()).toBeNull();
    const { win, webContents } = window();
    await watchAgentsLoad(win);
    webContents.emit('did-finish-load');
    await settled();
    expect(box.shown).toEqual([]);
  });

  it('F15. a load while its dialog is open asks nothing more; a load after it is answered asks again', async () => {
    const { win, webContents } = window();
    await watchAgentsLoad(win);
    let close!: (response: number) => void;
    box.held = new Promise<number>((resolve) => { close = resolve; });
    webContents.emit('did-finish-load');
    await settled();
    webContents.emit('did-finish-load');
    await settled();
    expect(box.shown, 'one dialog open, none behind it').toHaveLength(1);

    close(1);
    await settled();
    expect(box.shown, 'nothing asked once it is closed').toHaveLength(1);

    webContents.emit('did-finish-load');
    await settled();
    expect(box.shown, 'the next load asks again').toHaveLength(2);
  });
});

describe('what reads the fleet to tell what is an agent\'s (the Audit\'s S2 on #813)', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  /** The folders' own sentence (F16), for the reason this load failed with. */
  const foldersRefusal = () =>
    `Tars could not read your agents (${manager.agentsLoadFailure()!.reason}), so it cannot tell an agent's folder from nobody's: nothing is offered until it can.`;

  it('F14, F16. the folders no agent owns: an empty listing that says why, and a removal that says it and removes nothing', async () => {
    const folder = path.join(tmp, 'project', '.worktrees', 'left');
    fs.mkdirSync(folder, { recursive: true });
    // A project of Tars's own (projects.json in DATA_DIR): a listing that looked would name it or its folder.
    fs.writeFileSync(path.join(tmp, 'projects.json'), JSON.stringify([path.join(tmp, 'project')]));
    expect(await call('system:orphanFolders')).toEqual({ folders: [], count: 0, totalBytes: 0, unreadProjects: [], refusal: foldersRefusal() });
    const removal = await call('system:removeOrphanFolders', [folder]) as { error?: string };
    expect(removal.error).toBe(foldersRefusal());
    expect(fs.existsSync(folder)).toBe(true);
  });

  it('F16. once the agents are read, the listing carries no refusal', async () => {
    fs.writeFileSync(AGENTS_FILE, fleet('a'));
    expect(manager.retryAgentsLoad()).toBeNull();
    const listing = await call('system:orphanFolders') as Record<string, unknown>;
    expect(listing).not.toHaveProperty('refusal');
    expect(listing).toMatchObject({ folders: [], count: 0 });
  });

  it('F14. the disk janitor\'s scan says the reason and offers nothing', async () => {
    // Never the machine's own Docker or colima (services/disk-janitor.ts bin): a stand-in that is not there.
    vi.stubEnv('DOROTHY_E2E', '1');
    vi.stubEnv('DOROTHY_DOCKER_BIN', path.join(tmp, 'no-docker'));
    vi.stubEnv('DOROTHY_COLIMA_BIN', path.join(tmp, 'no-colima'));
    fs.mkdirSync(path.join(tmp, 'tmp', 'agent-a'), { recursive: true });
    await call('diskJanitor:scan');
    const state = await vi.waitFor(async () => {
      const s = await call('diskJanitor:state') as { scan: { running: boolean; items: unknown[] } | null; error: string | null };
      if (!s.scan || s.scan.running) throw new Error('the scan is running');
      return s;
    }, { timeout: 30_000, interval: 50 });
    expect(state.error).toEqual(expect.stringContaining(foldersRefusal()));
    expect(state.scan!.items).toEqual([]);
  });
});
