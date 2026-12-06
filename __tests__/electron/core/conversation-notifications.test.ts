import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The desktop notifications and the reply sent back to Telegram, for the
 * chats' runners (ORCHESTRATOR-PER-CHAT.md v2.2, 4.2, PR D), as
 * handleStatusChangeNotification decides them.
 *
 * A runner converses with the user in its chat as the project's orchestrator
 * does in its own: its turns are read where they happen, and the
 * orchestrator's never raised a desktop notification. The reply sent back to
 * Telegram is another matter: the bots write to the project's orchestrator,
 * and its answer is the one that goes back.
 *
 * How it fails, written before the code (2026-10-12):
 * 1. Each turn a runner ends raises a desktop notification ("needs your
 *    attention", "completed", an error) where the orchestrator's never did.
 * 2. A worker's notifications go with them.
 * 3. A runner's turn ending while Telegram waits on the orchestrator sends the
 *    runner's screen to Telegram as the orchestrator's answer, and the
 *    orchestrator's own answer then never goes.
 * (Item 3 went with Tars's own Telegram bot in 2.0.5.)
 *
 * A worker's notices, in the words of the notification route (gap 12, written
 * before the code, 2026-12-06; services/waiting-notification.ts):
 * 4. The agent's raw name reaches the desktop: a line break, a control or a
 *    bidi mark in it is shown as it is.
 * 5. A nameless agent is "Agent <id>" here while the route calls it by its
 *    provider: two names for one agent, and a blank name gives a blank title.
 * 6. The waiting notice says "The agent is waiting for your input", Claude
 *    Code's words, where the route names who waits and on what provider.
 * 7. (The Audit's N1 on #790) A notice's sound is read off its title, so a
 *    name holding "error" or "waiting" picks it: each notice says its kind
 *    (utils/index.ts, notification-sound.test.ts).
 * 8. (The Audit's N2 on #790) The completed and error notices pass on the
 *    task and the error as they come, a line break or a bidi mark included,
 *    where their titles are put on one line.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
}));

import { agents, handleStatusChangeNotification } from '../../../electron/core/agent-manager';
import type { AgentStatus, AppSettings } from '../../../electron/types';

const settings = { notificationsEnabled: true, notifyOnWaiting: true, notifyOnComplete: true, notifyOnError: true } as AppSettings;
const notify = vi.fn();

function put(id: string, fields: Partial<AgentStatus>): AgentStatus {
  const agent = {
    id, name: id, status: 'running', projectPath: '/projects/atlas', skills: [], output: [], lastActivity: '2026-10-12T09:00:00.000Z', ...fields,
  } as AgentStatus;
  agents.set(id, agent);
  return agent;
}

const lead = () => put('lead', { name: 'Atlas-Lead', role: 'orchestrator', orchestratorMode: true });
const runner = () => put('runner', { name: 'Atlas-Lead · Release 1.9.4', role: 'worker', kind: 'chat', chatId: 'c-2', teamOrchestratorId: 'lead' });
const worker = () => put('backend', { name: 'Backend', role: 'worker' });

/** The agent leaves a turn for `status`, and the five seconds a notification waits go by. */
async function ends(agent: AgentStatus, status: 'waiting' | 'completed' | 'error'): Promise<void> {
  handleStatusChangeNotification(agent, 'running', settings, notify);
  agent.status = status;
  handleStatusChangeNotification(agent, status, settings, notify);
  await vi.advanceTimersByTimeAsync(5_000);
}

beforeEach(() => {
  vi.useFakeTimers();
  agents.clear();
  notify.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a chat's runner, as the notifications see it", () => {
  it.each(['waiting', 'completed', 'error'] as const)('1, 2. raises no desktop notification when %s, as the orchestrator does not, and a worker still does', async status => {
    await ends(lead(), status);
    await ends(runner(), status);
    expect(notify, 'the orchestrator or a runner raised a desktop notification').not.toHaveBeenCalled();

    await ends(worker(), status);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][2]).toBe('backend');
  });
});

describe("a worker's notices, in the route's words", () => {
  it('4, 5, 6. name it on one line, by its provider when it has no name, as the route does', async () => {
    const RLO = String.fromCodePoint(0x202e);
    await ends(put('rex', { name: `Rex${RLO}\n\tthe second line`, role: 'worker', provider: 'deepseek' }), 'waiting');
    await ends(put('kimi', { name: '', role: 'worker', provider: 'moonshot' }), 'completed');
    await ends(put('bare', { name: ' ', role: 'worker' }), 'error');

    expect(notify.mock.calls.map(c => [c[0], c[1], c[2]])).toEqual([
      ['Rex the second line is waiting', 'Rex the second line, on DeepSeek, is waiting for you', 'rex'],
      ['MoonshotAI (Kimi) completed', 'Task completed successfully.', 'kimi'],
      ['An agent encountered an error', 'An error occurred while running.', 'bare'],
    ]);
  });

  it('8. puts the task and the error on one line in the bodies', async () => {
    const RLO = String.fromCodePoint(0x202e);
    await ends(put('c', { name: 'Rex', role: 'worker', currentTask: `ship\n\tthe fix${RLO}` }), 'completed');
    await ends(put('e', { name: 'Rex', role: 'worker', error: `boom${RLO}\n    at line 2` }), 'error');

    expect(notify.mock.calls.map(c => c[1])).toEqual(['Finished: ship the fix...', 'boom at line 2']);
  });

  it('7. says each notice\'s kind, whatever the name holds', async () => {
    await ends(put('w', { name: 'Error Hunter', role: 'worker' }), 'waiting');
    await ends(put('c', { name: 'Waiting Room', role: 'worker' }), 'completed');
    await ends(put('e', { name: 'Permission Fixer', role: 'worker' }), 'error');

    expect(notify.mock.calls.map(c => [c[0], c[4]])).toEqual([
      ['Error Hunter is waiting', 'waiting'],
      ['Waiting Room completed', 'complete'],
      ['Permission Fixer encountered an error', 'error'],
    ]);
  });
});
