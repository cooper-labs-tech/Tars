import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { makeUnreadable } from '../../setup/file-access';

/**
 * Tars never writes over an agents.json it could not read.
 *
 * main.ts saves the agents at every launch, right after loading them, and again at quit; a status change, a create
 * and the autosave save too. A load that failed left the map empty, or partly filled, and said it was loaded, so the
 * first of those saves erased the owner's fleet. How it fails, written before the fix:
 *
 * E1. An agents.json that is not JSON, with no backup: the boot save writes an empty list over it. The only copy was
 *     agents.json.corrupt, best effort, and the next failure wrote over that one too.
 * E2. An agents.json Tars may not read: no copy at all, and the boot save renames the empty list over it.
 * E3. A list with one entry the loader cannot take: the load stops there and says it is done. A null stops it before
 *     any agent is kept, and the boot save writes an empty list over the good ones; an entry that stops it later (an
 *     id JSON writes as an object with no usable text) leaves the agents read before it, and the boot save writes that
 *     partial fleet back, losing every agent after it.
 * E4. A backup restored over an unparseable agents.json: the boot save writes the backup's fleet over the file, and
 *     whatever it held since the backup is lost with no copy.
 *
 * And what the fix must not get wrong:
 * F5. The copy: beside agents.json, 0600 (POSIX), named for the time only, never a word of the file in its name, and
 *     never written over. A second failure with other bytes gets a copy of its own; a retry on the same unchanged file
 *     makes no second one, and neither does a launch after on the same bytes: a Tars started again and again on a
 *     broken file keeps one copy of it, not one per launch.
 * F6. A save while the load has failed writes nothing, whatever the map holds: the boot save, the quit's, a status
 *     change's and the autosave all go through saveAgents.
 * F7. It says why: the reason, and where the copy is; a file it may not read has no copy, and says so.
 * F8. Over-correction: no agents.json is a fresh fleet, saved; an empty list is no agent and no failure (deleting every
 *     agent stays possible); a good file loads and sets nothing aside.
 * F9. Retry: once agents.json is put right, the fleet loads, what the launch does for the agents it reads runs once,
 *     and saves work again; still broken, the failure stays.
 * F13. The agents' kept queues (the Audit's S1 on #813): the launch restores them on the empty fleet of a load that
 *     failed, so each item is cancelled as its agent removed, and the keeper writes the file without them; after a
 *     Retry the fleet is back and its queues are gone. A step that needs the agents runs at once when they were read,
 *     and while the load has failed only at the Retry that reads them, once, before the launch's late step; a Retry
 *     still unread runs none.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-agents-unreadable-'));
const AGENTS_FILE = path.join(tmp, 'agents.json');
const BACKUP_FILE = path.join(tmp, 'agents.backup.json');

vi.mock('../../../electron/constants', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, DATA_DIR: tmp, AGENTS_FILE };
});

vi.mock('electron', () => ({
  app: { getPath: () => tmp, getAppPath: () => tmp, getVersion: () => '2.0.6' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => undefined, on: () => undefined },
}));

let manager: typeof import('../../../electron/core/agent-manager');

function agent(id: string) {
  return {
    id,
    name: `Agent ${id}`,
    status: 'idle',
    projectPath: tmp,
    output: [],
    lastActivity: '2026-12-06T00:00:00.000Z',
    provider: 'claude',
    skills: [],
  };
}

const fleetOf = (...ids: string[]) => JSON.stringify({ version: 4, savedAt: '2026-12-06T00:00:00.000Z', agents: ids.map(agent) }, null, 2);
/** The copies set aside beside agents.json, by name. */
const copies = () => fs.readdirSync(tmp).filter((name) => name.startsWith('agents.json.unreadable-')).sort();

beforeEach(async () => {
  for (const f of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, f), { recursive: true, force: true });
  vi.resetModules();
  manager = await import('../../../electron/core/agent-manager');
});

afterEach(() => {
  manager.stopAgentAutosave();
  manager.agents.clear();
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('the boot save after a load that failed', () => {
  it('E1. leaves an agents.json that is not JSON as it was, with no backup', () => {
    const broken = `${fleetOf('a', 'b').slice(0, 200)}`;
    fs.writeFileSync(AGENTS_FILE, broken);

    manager.loadAgents();
    manager.saveAgents();

    expect(fs.readFileSync(AGENTS_FILE, 'utf-8')).toBe(broken);
  });

  // Mode 0000 or an ACL: root reads it anyway.
  it.skipIf(process.getuid?.() === 0)('E2. leaves an agents.json it may not read as it was', () => {
    const fleet = fleetOf('a', 'b');
    fs.writeFileSync(AGENTS_FILE, fleet);
    const restore = makeUnreadable(AGENTS_FILE);
    try {
      manager.loadAgents();
      manager.saveAgents();
    } finally {
      restore();
    }

    expect(fs.readFileSync(AGENTS_FILE, 'utf-8')).toBe(fleet);
  });

  it('E3. never writes back the agents read before an entry it could not take', () => {
    const withNull = JSON.stringify({ version: 4, agents: [agent('a'), null, agent('b')] }, null, 2);
    fs.writeFileSync(AGENTS_FILE, withNull);

    manager.loadAgents();
    manager.saveAgents();

    expect(fs.readFileSync(AGENTS_FILE, 'utf-8')).toBe(withNull);
    expect([...manager.agents.keys()], 'a partial fleet').toEqual([]);
  });

  it('E3b. never keeps, nor writes back, the agents read before an entry that stops the load later', () => {
    // Through the roles, then stopped where the loader writes the id into a line: no text to write.
    const odd = { id: { toString: 1 }, projectPath: path.join(tmp, 'gone') };
    const withOdd = JSON.stringify({ version: 4, agents: [agent('a'), odd, agent('b')] }, null, 2);
    fs.writeFileSync(AGENTS_FILE, withOdd);

    manager.loadAgents();
    manager.saveAgents();

    expect(fs.readFileSync(AGENTS_FILE, 'utf-8')).toBe(withOdd);
    expect([...manager.agents.keys()], 'a partial fleet').toEqual([]);
    expect(manager.agentsLoadFailure()?.reason).toMatch(/holds an agent Tars could not read/);
  });

  it('E4. keeps a copy of the unparseable agents.json before the backup\'s fleet is written over it', () => {
    const broken = `${fleetOf('a', 'b', 'c').slice(0, 300)}`;
    fs.writeFileSync(AGENTS_FILE, broken);
    fs.writeFileSync(BACKUP_FILE, fleetOf('a'));

    manager.loadAgents();
    manager.saveAgents();

    expect([...manager.agents.keys()], 'the backup is still used').toEqual(['a']);
    expect(copies().map((name) => fs.readFileSync(path.join(tmp, name), 'utf-8'))).toEqual([broken]);
  });
});

describe('the copy set aside', () => {
  it('F5. beside agents.json, 0600, named for the time only, and never written over', () => {
    const first = '{"version": 4, "agents": [{"id": "secret-name"';
    fs.writeFileSync(AGENTS_FILE, first);
    manager.loadAgents();
    expect(copies()).toHaveLength(1);
    const [name] = copies();
    expect(name).toMatch(/^agents\.json\.unreadable-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-\d+)?$/);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(tmp, name)).mode & 0o777).toBe(0o600);

    // The same file read again: no second copy.
    expect(manager.retryAgentsLoad()).not.toBeNull();
    expect(copies()).toEqual([name]);

    // Other bytes: a copy of their own, the first one as it was.
    const second = 'not json either';
    fs.writeFileSync(AGENTS_FILE, second);
    expect(manager.retryAgentsLoad()).not.toBeNull();
    expect(copies()).toHaveLength(2);
    expect(copies().map((n) => fs.readFileSync(path.join(tmp, n), 'utf-8')).sort()).toEqual([first, second].sort());
  });

  it('F5. a launch after, on the same bytes, makes no second copy', async () => {
    fs.writeFileSync(AGENTS_FILE, 'not json at all');
    manager.loadAgents();
    const [name] = copies();

    // Tars started again: the module, and all it remembered, loaded afresh.
    vi.resetModules();
    manager = await import('../../../electron/core/agent-manager');
    manager.loadAgents();

    expect(copies()).toEqual([name]);
    expect(manager.agentsLoadFailure()?.copy).toBe(path.join(tmp, name));
  });
});

describe('while the load has failed', () => {
  it('F6. a save writes nothing, whatever the map holds', () => {
    const broken = 'not json at all';
    fs.writeFileSync(AGENTS_FILE, broken);
    manager.loadAgents();
    manager.agents.set('made-since', agent('made-since') as never);

    manager.saveAgents();
    manager.markAgentsDirty();
    manager.saveAgents();

    expect(fs.readFileSync(AGENTS_FILE, 'utf-8')).toBe(broken);
    expect(fs.existsSync(`${AGENTS_FILE}.tmp`)).toBe(false);
    expect(fs.existsSync(BACKUP_FILE)).toBe(false);
  });

  it('F7. says why, and where the copy is', () => {
    fs.writeFileSync(AGENTS_FILE, 'not json at all');
    manager.loadAgents();

    const failure = manager.agentsLoadFailure();
    expect(failure?.reason).toMatch(/agents\.json/);
    expect(failure?.copy).toBe(path.join(tmp, copies()[0]));
    expect(manager.agentsRefusal()).toMatch(/could not read your agents/);
  });

  it.skipIf(process.getuid?.() === 0)('F7. a file it may not read has no copy, and says so', () => {
    fs.writeFileSync(AGENTS_FILE, fleetOf('a'));
    const restore = makeUnreadable(AGENTS_FILE);
    try {
      manager.loadAgents();
    } finally {
      restore();
    }

    expect(copies()).toEqual([]);
    expect(manager.agentsLoadFailure()?.copy).toBeUndefined();
    expect(manager.agentsLoadFailure()?.reason).toMatch(/could not be read/);
  });
});

describe('a load that did not fail', () => {
  it('F8. no agents.json is a fresh fleet, saved', () => {
    manager.loadAgents();
    manager.agents.set('a', agent('a') as never);
    manager.saveAgents();

    expect(manager.agentsLoadFailure()).toBeNull();
    expect(JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf-8')).agents.map((a: { id: string }) => a.id)).toEqual(['a']);
  });

  it('F8. an empty list is no agent and no failure, and saves', () => {
    fs.writeFileSync(AGENTS_FILE, fleetOf());
    manager.loadAgents();
    manager.agents.set('a', agent('a') as never);
    manager.saveAgents();

    expect(manager.agentsLoadFailure()).toBeNull();
    expect(JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf-8')).agents).toHaveLength(1);
  });

  it('F8. a good file loads and sets nothing aside', () => {
    fs.writeFileSync(AGENTS_FILE, fleetOf('a', 'b'));
    manager.loadAgents();

    expect([...manager.agents.keys()]).toEqual(['a', 'b']);
    expect(manager.agentsLoadFailure()).toBeNull();
    expect(copies()).toEqual([]);
  });
});

describe('Retry', () => {
  it('F9. loads the fleet once agents.json is put right, runs the launch\'s step for it once, and saves again', () => {
    fs.writeFileSync(AGENTS_FILE, 'not json at all');
    manager.loadAgents();
    const late = vi.fn();
    manager.onAgentsLoadedLate(late);

    expect(manager.retryAgentsLoad(), 'still broken').not.toBeNull();
    expect(late).not.toHaveBeenCalled();

    fs.writeFileSync(AGENTS_FILE, fleetOf('a', 'b'));
    expect(manager.retryAgentsLoad()).toBeNull();
    expect([...manager.agents.keys()]).toEqual(['a', 'b']);
    expect(late).toHaveBeenCalledTimes(1);

    manager.agents.get('a')!.name = 'Renamed';
    manager.saveAgents();
    expect(JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf-8')).agents[0].name).toBe('Renamed');
    expect(manager.retryAgentsLoad(), 'nothing to retry').toBeNull();
    expect(late).toHaveBeenCalledTimes(1);
  });
});

describe('what needs the agents read (the Audit\'s S1 on #813)', () => {
  it('F13. a step runs at once when the agents were read', () => {
    fs.writeFileSync(AGENTS_FILE, fleetOf('a'));
    manager.loadAgents();
    const step = vi.fn();
    manager.whenAgentsRead(step);
    expect(step).toHaveBeenCalledTimes(1);
    expect(manager.retryAgentsLoad()).toBeNull();
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('F13. while the load has failed, it waits for the Retry that reads them, runs once, before the launch\'s late step', () => {
    fs.writeFileSync(AGENTS_FILE, 'not json at all');
    manager.loadAgents();
    const order: string[] = [];
    manager.onAgentsLoadedLate(() => order.push('late'));
    manager.whenAgentsRead(() => order.push('step'));
    expect(order).toEqual([]);

    expect(manager.retryAgentsLoad(), 'still broken').not.toBeNull();
    expect(order).toEqual([]);

    fs.writeFileSync(AGENTS_FILE, fleetOf('a'));
    expect(manager.retryAgentsLoad()).toBeNull();
    expect(manager.retryAgentsLoad()).toBeNull();
    expect(order).toEqual(['step', 'late']);
  });

  it('F13. a kept queue item survives a launch that could not read the agents, and is back in its agent\'s line after Retry', async () => {
    const queues = await import('../../../electron/services/agent-queues');
    const { createOneTaskQueue } = await import('../../../electron/core/one-task');
    const queue = createOneTaskQueue();
    // replayQueuedItem's first step (api-routes/agent-routes.ts): an item whose agent is not in the fleet is cancelled.
    const replay = (item: { ref: string; agentId: string }) => {
      if (!manager.agents.has(item.agentId)) queue.cancel(item.ref, 'its agent was removed');
    };
    const kept = `${JSON.stringify({
      version: 1,
      items: [{ ref: 't-kept0001', agentId: 'a', title: 'Ship it', queuedAt: 1_765_000_000_000, how: 'task', replay: { kind: 'run-task', task: 'Ship it' } }],
      paused: {},
    }, null, 2)}\n`;
    fs.mkdirSync(path.dirname(queues.QUEUES_FILE()), { recursive: true });
    fs.writeFileSync(queues.QUEUES_FILE(), kept);
    try {
      fs.writeFileSync(AGENTS_FILE, 'not json at all');
      manager.loadAgents();
      // What main.ts does at launch for the agents' queues.
      manager.whenAgentsRead(() => {
        queues.restoreQueues(queue, replay);
        queues.keepQueue(queue);
      });
      expect(fs.readFileSync(queues.QUEUES_FILE(), 'utf-8'), 'the kept file after the failed launch').toBe(kept);
      expect(queue.snapshot().items).toEqual([]);

      fs.writeFileSync(AGENTS_FILE, fleetOf('a'));
      expect(manager.retryAgentsLoad()).toBeNull();
      expect(queue.snapshot().items.map((item) => [item.ref, item.agentId])).toEqual([['t-kept0001', 'a']]);
      expect(JSON.parse(fs.readFileSync(queues.QUEUES_FILE(), 'utf-8')).items.map((item: { ref: string }) => item.ref)).toEqual(['t-kept0001']);
    } finally {
      queues.stopQueueKeeping();
      fs.rmSync(queues.QUEUES_FILE(), { force: true });
    }
  });
});
