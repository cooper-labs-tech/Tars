import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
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
const box = vi.hoisted(() => ({ answers: [] as number[], shown: [] as Array<{ message?: string; detail?: string; buttons?: string[] }> }));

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
});
