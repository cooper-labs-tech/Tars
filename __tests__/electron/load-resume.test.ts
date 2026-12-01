import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Waking from a sleep reads the load windows at once (the Audit's I-1 on #705 at 36a914db5): the engine's timers run
 * on a clock that stops during a sleep, so they fire late by its length, and a window past its bound would run on
 * until the watch's next tick. powerMonitor's `resume` must read the windows (where one past its bound is stopped)
 * and the feed after it.
 *
 * How it fails:
 *  R1. A resume reads nothing: the window is not told, and a window past its bound runs on.
 *  R2. The case passes on a read it did not cause. In load-approval-boundary.test.ts, where this case was B9, every
 *      case shares one window double, and a send an earlier case left pending landed after the clear: a resume that
 *      read nothing passed there (QA's gate at b854cada5, measured), and failed when the case ran alone. A file of its
 *      own holds nothing an earlier case left.
 */

const powerListeners: Record<string, Array<() => void>> = {};
const power = {
  on: (event: string, fn: () => void) => { (powerListeners[event] ??= []).push(fn); },
  removeListener: (event: string, fn: () => void) => { powerListeners[event] = (powerListeners[event] ?? []).filter(f => f !== fn); },
  emit: (event: string) => { for (const fn of powerListeners[event] ?? []) fn(); },
  count: (event: string) => (powerListeners[event] ?? []).length,
};
vi.mock('electron', () => ({
  app: { isPackaged: false },
  powerMonitor: power,
  ipcMain: { handle: () => undefined, removeHandler: () => undefined },
}));

describe('waking from a sleep', () => {
  let dir: string;
  let dispose: () => void;
  const W = { send: vi.fn(), mainFrame: { url: 'app://-/index.html' } };
  const project = '/work/atlas';
  const endpoint = { id: 'ep-00b001', name: 'Host', baseUrl: 'http://127.0.0.1:9/v1', approved: true, approvedBaseUrl: 'http://127.0.0.1:9/v1', models: ['m'] };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-resume-'));
    const { registerLoadHandlers } = await import('../../electron/handlers/load-handlers');
    dispose = registerLoadHandlers({
      getAppSettings: () => ({ inferenceEndpoints: [endpoint], traces: { projects: [project] } }) as never,
      agents: new Map(),
      getMainWindow: () => ({ webContents: W, isDestroyed: () => false }) as never,
      projects: () => [project],
      dirs: {
        pools: path.join(dir, 'pools'), runs: path.join(dir, 'runs'), grants: path.join(dir, 'private', 'load-grants.json'),
        approved: path.join(dir, 'private', 'load-approved.json'), standing: path.join(dir, 'private', 'load-standing.json'),
        refused: path.join(dir, 'private', 'load-refused.json'),
      },
    }).dispose;
  });
  afterEach(() => { dispose(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('R1 and R2: the windows are read at once, not at the watch\'s next tick, and only the resume reads them', async () => {
    const { startLoadWatch } = await import('../../electron/handlers/load-handlers');
    const stopWatch = startLoadWatch();
    try {
      expect(power.count('resume')).toBe(1);
      W.send.mockClear();
      power.emit('resume');
      // Well within the watch's 5 s: only the resume can have read them.
      await vi.waitFor(() => expect(W.send).toHaveBeenCalledWith('load:changed', expect.objectContaining({ windows: expect.anything() })), { timeout: 2000 });
    } finally {
      stopWatch();
    }
    expect(power.count('resume')).toBe(0);
  });
});
