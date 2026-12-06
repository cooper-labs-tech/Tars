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
 * E3. A list with one entry the loader cannot take (null): the agents read before it stay in the map, and the boot
 *     save writes that partial fleet back, losing every agent after it.
 * E4. A backup restored over an unparseable agents.json: the boot save writes the backup's fleet over the file, and
 *     whatever it held since the backup is lost with no copy.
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
