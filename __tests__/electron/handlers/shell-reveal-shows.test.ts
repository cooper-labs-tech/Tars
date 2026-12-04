import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * What the window's "reveal" (shell:reveal: Projects' Reveal in Finder, Review's show folder, Settings' config file,
 * the data folder notice, an agent's git panel) asks of the system, through the handler as main registers it: a file
 * is shown in its folder, a folder is opened, as vault:project-file:show does.
 *
 * How it fails, written before the code:
 * R1  a file is opened with its default application (openPath) rather than shown in its folder.
 * R2  a file is not shown at all, so the button does nothing (Settings' config file among them).
 * R3  a folder is no longer opened: Reveal in Finder on a project stops working.
 * R4  a path that does not exist, an empty one or no string reaches the system.
 * R5  a link to a file is followed and the file opened.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron-updater', () => ({
  autoUpdater: {
    autoDownload: false, autoInstallOnAppQuit: true,
    on: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn(),
  },
}));
vi.mock('electron', () => ({
  app: {
    getPath: () => os.homedir(), getAppPath: () => process.cwd(), isPackaged: false,
    getVersion: () => '2.0.6', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn(),
  },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, handler: unknown) => { handlers.set(channel, handler as Handler); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  // Stood in for: nothing is shown or opened on the machine the suite runs on.
  shell: { openExternal: vi.fn(async () => undefined), showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') },
  dialog: { showOpenDialog: vi.fn() },
}));

type Handler = (event: unknown, ...args: unknown[]) => Promise<{ success: boolean; error?: string }>;
const handlers = new Map<string, Handler>();

import { shell } from 'electron';
import { registerIpcHandlers, type IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';

function deps(): IpcHandlerDependencies {
  const fixed: Record<string, unknown> = { agents: new Map(), getClaudeSkills: async () => [] };
  return new Proxy(fixed, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
}

const showItemInFolder = vi.mocked(shell.showItemInFolder);
const openPath = vi.mocked(shell.openPath);
const reveal = (p: unknown) => handlers.get('shell:reveal')!({}, { path: p });
/** What reached the system, in order. */
const asked = () => [
  ...showItemInFolder.mock.calls.map(c => ({ fn: 'showItemInFolder', path: c[0] })),
  ...openPath.mock.calls.map(c => ({ fn: 'openPath', path: c[0] })),
];

// The suite's throwaway home (__tests__/setup/home-isolation.ts).
const place = path.join(os.homedir(), 'reveal-bench');

beforeEach(() => {
  handlers.clear();
  showItemInFolder.mockClear();
  openPath.mockClear();
  fs.rmSync(place, { recursive: true, force: true });
  fs.mkdirSync(path.join(place, 'project'), { recursive: true });
  fs.writeFileSync(path.join(place, 'config.toml'), 'model = "x"\n');
  fs.writeFileSync(path.join(place, 'run.command'), '#!/bin/sh\necho ran\n', { mode: 0o755 });
  registerIpcHandlers(deps());
});

describe('shell:reveal', () => {
  it('R1, R2: a file is shown in its folder, never opened', async () => {
    for (const name of ['config.toml', 'run.command']) {
      expect(await reveal(path.join(place, name)), name).toEqual({ success: true });
    }
    expect(asked()).toEqual([
      { fn: 'showItemInFolder', path: path.join(place, 'config.toml') },
      { fn: 'showItemInFolder', path: path.join(place, 'run.command') },
    ]);
  });

  it('R3: a folder is opened', async () => {
    expect(await reveal(path.join(place, 'project'))).toEqual({ success: true });
    expect(asked()).toEqual([{ fn: 'openPath', path: path.join(place, 'project') }]);
  });

  it('R3: a project reached through a link is a folder, and opened', async () => {
    const link = path.join(place, 'link-to-project');
    fs.symlinkSync(path.join(place, 'project'), link);
    expect(await reveal(link)).toEqual({ success: true });
    expect(asked()).toEqual([{ fn: 'openPath', path: link }]);
  });

  it('R4: nothing that does not exist, nor anything that is no path, reaches the system', async () => {
    for (const p of [path.join(place, 'gone.txt'), '', undefined, null, 42, { path: place }]) {
      expect(await reveal(p), String(p)).toMatchObject({ success: false });
    }
    expect(asked()).toEqual([]);
  });

  it('R5: a link to a file shows the link, never opens what it leads to', async () => {
    const link = path.join(place, 'link-to-script');
    fs.symlinkSync(path.join(place, 'run.command'), link);
    expect(await reveal(link)).toEqual({ success: true });
    expect(asked()).toEqual([{ fn: 'showItemInFolder', path: link }]);
  });
});
