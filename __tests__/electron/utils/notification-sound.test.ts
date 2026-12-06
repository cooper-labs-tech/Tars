import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * The sound of a desktop notification (electron/utils/index.ts, sendNotification).
 * Settings gives each sound a kind of notice: "Waiting for input" (a permission
 * or an idle prompt), "Response finished" (the Stop hook), "Task complete"
 * (TaskCompleted) and "Error alerts" (an agent's error).
 *
 * How it fails, written before the code (gap 12, the Audit's N1 on #790, 2026-12-06):
 * 1. The title picks the sound, and the agent's name is in it: "Waiting Room"
 *    completing plays the waiting sound, "Error Hunter" asking permission the
 *    error sound.
 * 2. A notice plays another kind's sound: TaskCompleted's notice, titled
 *    "<name> finished", played "Response finished", and the Stop hook's,
 *    titled by the name alone, played none.
 * 3. A notice of no kind (the start Tars could not confirm) plays a custom
 *    sound all the same, read off its title.
 * Which kind each notice is: hooks-routes.test.ts (the routes) and
 * conversation-notifications.test.ts (agent-manager's status notices).
 */

const { shown, execFile } = vi.hoisted(() => ({
  shown: [] as Array<{ title: string; silent: boolean }>,
  execFile: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn().mockImplementation(function (this: Record<string, unknown>, o: { title: string; silent: boolean }) {
    shown.push({ title: o.title, silent: o.silent });
    this.on = () => undefined;
    this.show = () => undefined;
  }),
}));
vi.mock('child_process', async (importOriginal) => ({ ...(await importOriginal<typeof import('child_process')>()), execFile }));

import { sendNotification } from '../../../electron/utils';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-sound-'));
const FILES = Object.fromEntries((['waiting', 'complete', 'stop', 'error'] as const).map((kind) => {
  const file = path.join(dir, `${kind}.wav`);
  fs.writeFileSync(file, 'RIFF');
  return [kind, file];
})) as Record<'waiting' | 'complete' | 'stop' | 'error', string>;
const settings = { notificationsEnabled: true, notificationSounds: FILES };

/** The kinds whose file a player was handed, in its arguments or, on Windows, its environment. */
function played(): string[] {
  const calls = JSON.stringify(execFile.mock.calls);
  return Object.entries(FILES).filter(([, file]) => calls.includes(JSON.stringify(file).slice(1, -1))).map(([kind]) => kind);
}

beforeEach(() => {
  execFile.mockClear();
  shown.length = 0;
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the sound of a notification is its kind, never its title', () => {
  it.each([
    ['Waiting Room completed', 'complete'],
    ['Error Hunter needs permission', 'waiting'],
    ['Permission Fixer', 'stop'],
    ['Done Deal encountered an error', 'error'],
    ['Rex finished', 'complete'],
  ] as const)('1, 2. "%s" plays the %s sound', (title, kind) => {
    sendNotification(title, 'body', 'a1', settings, kind);
    expect(played()).toEqual([kind]);
    expect(shown).toEqual([{ title, silent: true }]);
  });

  it('3. a notice of no kind keeps the system sound, whatever its title says', () => {
    const title = 'Waiting Room needs permission: an error, completed, finished';
    sendNotification(title, 'body', 'a1', settings);
    expect(played()).toEqual([]);
    expect(shown).toEqual([{ title, silent: false }]);
  });
});
