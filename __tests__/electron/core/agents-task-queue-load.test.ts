import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * An agent whose taskQueue is not a list is read as empty, and said, where agents.json is read (core/agent-manager.ts
 * loadAgents), not thrown on by whoever walks the queue (#734's S1: registerChatHandlers threw at boot on it).
 *
 * How the load can fail, written before the fix:
 * 1. a taskQueue that is an object, a string, a number or null reaches the fleet as it is: registerChatHandlers throws
 *    at boot ("queue.filter is not a function", services/chat-history.ts queueOf), and every later reader of the queue;
 * 2. it is read as empty without a word: nothing in the log names the agent whose queue went;
 * 3. a queue that is a list is changed, or an agent without one is given one;
 * 4. the other agents of the file are touched;
 * 5. a list holding entries that are not tasks (null, a number, a string): queueOf throws on a null at boot, and the
 *    others are walked as tasks; the entries that are tasks must stay, and the agent be named once, not once per entry.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0', on: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
}));

import { DATA_DIR } from '../../../electron/constants';
import { loadAgents, agents } from '../../../electron/core/agent-manager';
import { registerChatHandlers } from '../../../electron/handlers/chat-handlers';

const queued = { ref: 't-1a2b3c4d', requesterAgentId: 'good', state: 'queued', queuedAt: '2026-12-02T08:00:00.000Z' };

function seed(project: string): void {
  const agent = (id: string, extra: Record<string, unknown>) => ({ id, name: `Agent ${id}`, projectPath: project, status: 'idle', skills: [], ...extra });
  fs.writeFileSync(path.join(DATA_DIR, 'agents.json'), JSON.stringify({
    version: 4,
    agents: [
      agent('object', { taskQueue: {} }),
      agent('string', { taskQueue: 'x' }),
      agent('number', { taskQueue: 5 }),
      agent('null', { taskQueue: null }),
      agent('good', { taskQueue: [queued] }),
      agent('none', {}),
      agent('mixed', { taskQueue: [null, queued, 5, 'x'] }),
    ],
  }));
}

let project = '';

beforeEach(() => {
  vi.restoreAllMocks();
  agents.clear();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  project = fs.mkdtempSync(path.join(DATA_DIR, 'project-'));
  seed(project);
});

describe('loadAgents, on a taskQueue that is not a list', () => {
  it('1: reads it as empty, so the chats register at boot', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadAgents();
    for (const id of ['object', 'string', 'number', 'null']) expect(agents.get(id)?.taskQueue, id).toEqual([]);
    expect(() => registerChatHandlers({ agents, file: path.join(project, 'chats.json') })).not.toThrow();
  });

  it('2: names each agent whose queue was read as empty', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadAgents();
    const said = warn.mock.calls.map(args => args.join(' ')).filter(line => /task queue/.test(line) && /not a list/.test(line));
    expect(said).toHaveLength(4);
    for (const id of ['object', 'string', 'number', 'null']) expect(said.some(line => line.includes(`Agent ${id}`)), id).toBe(true);
  });

  it('3, 4: a list is kept as it is, and an agent without a queue gets none', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadAgents();
    expect(agents.get('good')?.taskQueue).toEqual([queued]);
    expect(agents.get('none')?.taskQueue).toBeUndefined();
    expect(agents.size).toBe(7);
  });

  it('5: a list keeps its tasks and drops what is not one, naming the agent once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    loadAgents();
    expect(agents.get('mixed')?.taskQueue).toEqual([queued]);
    const said = warn.mock.calls.map(args => args.join(' ')).filter(line => line.includes('Agent mixed'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/task queue/);
  });
});
