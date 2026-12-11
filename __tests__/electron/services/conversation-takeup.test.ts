/**
 * Conversations of the last 30 days taken up as agents (electron/services/conversation-takeup.ts; 3.0.0's first run,
 * "Celles des 30 jours"). The plan, version 2, and the Audit's read of version 1: reports/resume-30-days/PLAN.md and
 * AUDIT.md in the project folder. The service is tested through its dependencies, as team-deploy.ts is; the real
 * creation path, agent:create's, is driven by e2e/resume-30-days.spec.ts.
 *
 * How it fails, written before the code:
 * 1. The window's word is taken for a conversation: a key it sends is acted on with the folder, id or account it
 *    claims. The service lists again itself and acts only on what it finds; a key it does not find is `not-found`.
 * 2. A conversation an agent holds is made a second time, or the same key twice in one call: `held`, naming the agent.
 * 3. (B.4) A folder that fails a project's guards (a planted `cwd`: `/`, the home folder, ~/.tars-private...) becomes a
 *    project and an agent: `folder-unsafe`, nothing made, nothing added to projects.json.
 * 4. A folder that is gone: `folder-gone`. A CLI that is not installed: `cli-missing`.
 * 5. (B.6) A conversation open in another terminal gets a second writer: `open-elsewhere`; on Windows, where nobody can
 *    tell, one active in the last 10 minutes is refused the same.
 * 6. (B.2) A conversation begun on account 2 continues on whatever account Tars picks: the agent is pinned to the
 *    account of its conversation; an unknown or ambiguous one is taken up only on the account the user picked, else
 *    `account-unknown`.
 * 7. (B.1) The title becomes the agent's name, in every team list and "Message from agent" line: the name is
 *    "<folder> <date>", unique on the project; the masked title is only its description.
 * 8. (B.3) The mode comes back from the transcript, bypass included: the agent takes the mode the window gives a new
 *    agent, whatever the conversation ran in.
 * 9. (B.3) The model: the conversation's last one when the provider still offers it, else the default, and the answer
 *    says so.
 * 10. The agent does not start on its conversation: a Claude Code agent carries the id it resumes, a codex agent the id
 *     and the CODEX_HOME it was read from.
 * 11. (B.7) Hundreds at once: 50 per call at most, the rest `over-cap`.
 * 12. One creation that throws stops the others, or is lost: `failed` with its sentence, the others made.
 * 13. (B.6) The first start trusts the listing: at the first start the conversation is checked again (open elsewhere, the
 *     folder's guards), and refused with why (freeToResume).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { takeUpConversations, freeToResume, type TakeUpDeps, type TakeUpConfig } from '../../../electron/services/conversation-takeup';
import type { RecentConversation } from '../../../electron/services/recent-conversations';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const ID = (n: number) => `0000000${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`.slice(-36);

function conv(n: number, over: Partial<RecentConversation> = {}): RecentConversation {
  return {
    key: `claude:${ID(n)}`, provider: 'claude', id: ID(n), folder: '/work/my-app', folderExists: true, folderIssue: null,
    title: `Fix bug ${n}`, lastActiveAt: new Date(NOW - 86_400_000).toISOString(), model: 'claude-opus-5-5',
    account: { id: 'default', label: 'Account 1' }, held: null, openElsewhere: false, cliInstalled: true, ...over,
  };
}

let listed: RecentConversation[];
let made: TakeUpConfig[];
let projects: string[];
let deps: TakeUpDeps;
let failOn: string | null;

beforeEach(() => {
  listed = [];
  made = [];
  projects = [];
  failOn = null;
  deps = {
    list: async () => ({ conversations: listed }),
    openElsewhere: async c => c.openElsewhere,
    takenNames: () => new Set(made.map(m => m.name)),
    addProject: folder => { projects.push(folder); },
    create: async config => {
      if (failOn && config.resume.sessionId === failOn) throw new Error('No terminal is left on this machine');
      made.push(config);
      return { id: `agent-${made.length}` };
    },
    newAgentMode: () => 'auto',
    offersModel: (_provider, model) => model !== 'claude-retired-1',
    codexHome: '/home/u/.codex',
    platform: 'darwin',
    now: () => NOW,
  };
});

const take = (keys: string[], accounts?: Record<string, string>) => takeUpConversations({ keys, accounts }, deps);
const codeOf = (r: Awaited<ReturnType<typeof take>>, key: string) => r.results.find(x => x.key === key);

describe('taking up a conversation', () => {
  it('1. acts only on its own listing: a key it does not find is not-found, nothing made', async () => {
    listed = [conv(1)];
    const r = await take(['claude:not-a-listed-id', `codex:${ID(1)}`]);
    expect(r.results.map(x => x.success ? 'ok' : x.code)).toEqual(['not-found', 'not-found']);
    expect(made).toEqual([]);
  });

  it('2. held, or the same key twice: held, naming the agent; made once', async () => {
    listed = [conv(1, { held: { agentId: 'ag-1', name: 'Backend - my-app' } }), conv(2)];
    const r = await take([`claude:${ID(1)}`, `claude:${ID(2)}`, `claude:${ID(2)}`]);
    expect(codeOf(r, `claude:${ID(1)}`)).toMatchObject({ success: false, code: 'held', error: expect.stringContaining('Backend - my-app') });
    expect(r.results.filter(x => x.key === `claude:${ID(2)}`).map(x => x.success ? 'ok' : x.code)).toEqual(['ok', 'held']);
    expect(made).toHaveLength(1);
  });

  it('3. a folder that fails the guards: folder-unsafe, nothing made, no project added', async () => {
    listed = [conv(1, { folder: '/', folderIssue: 'the root of the disk' })];
    const r = await take([`claude:${ID(1)}`]);
    expect(codeOf(r, `claude:${ID(1)}`)).toMatchObject({ success: false, code: 'folder-unsafe', error: expect.stringContaining('root') });
    expect(made).toEqual([]);
    expect(projects).toEqual([]);
  });

  it('4. a folder gone, a CLI not installed', async () => {
    listed = [conv(1, { folderExists: false }), conv(2, { key: `codex:${ID(2)}`, provider: 'codex', cliInstalled: false, account: null })];
    const r = await take([`claude:${ID(1)}`, `codex:${ID(2)}`]);
    expect(r.results.map(x => x.success ? 'ok' : x.code)).toEqual(['folder-gone', 'cli-missing']);
    expect(made).toEqual([]);
  });

  it('5. open in another terminal; on Windows, active in the last 10 minutes', async () => {
    listed = [conv(1, { openElsewhere: true })];
    expect(codeOf(await take([`claude:${ID(1)}`]), `claude:${ID(1)}`)).toMatchObject({ code: 'open-elsewhere' });
    deps.platform = 'win32';
    listed = [
      conv(2, { openElsewhere: null, lastActiveAt: new Date(NOW - 5 * 60_000).toISOString() }),
      conv(3, { openElsewhere: null, lastActiveAt: new Date(NOW - 60 * 60_000).toISOString() }),
    ];
    const r = await take([`claude:${ID(2)}`, `claude:${ID(3)}`]);
    expect(r.results.map(x => x.success ? 'ok' : x.code)).toEqual(['open-elsewhere', 'ok']);
  });

  it('6. pinned to the account of its conversation; unknown or ambiguous only on the account the user picked', async () => {
    listed = [
      conv(1, { account: { id: 'acct-0a1b2c', label: 'Work' } }),
      conv(2, { account: 'unknown' }),
      conv(3, { account: 'ambiguous' }),
      conv(4, { account: 'unknown' }),
    ];
    const r = await take([`claude:${ID(1)}`, `claude:${ID(2)}`, `claude:${ID(3)}`, `claude:${ID(4)}`], { [`claude:${ID(3)}`]: 'default', [`claude:${ID(4)}`]: 'acct-0a1b2c' });
    expect(r.results.map(x => x.success ? 'ok' : x.code)).toEqual(['ok', 'account-unknown', 'ok', 'ok']);
    expect(made.map(m => [m.resume.sessionId, m.claudeAccountPin])).toEqual([[ID(1), 'acct-0a1b2c'], [ID(3), 'default'], [ID(4), 'acct-0a1b2c']]);
  });

  it('7. named "<folder> <date>", unique on the project, never after the title; the title is its description', async () => {
    listed = [conv(1, { title: 'Rotate the key sk-•••' }), conv(2)];
    const r = await take([`claude:${ID(1)}`, `claude:${ID(2)}`]);
    expect(r.results.every(x => x.success)).toBe(true);
    expect(made.map(m => m.name)).toEqual(['my-app 2026-12-10', 'my-app 2026-12-10 2']);
    for (const m of made) expect(m.name).not.toMatch(/Rotate|Fix bug/);
    expect(made[0].description).toBe('Rotate the key sk-•••');
    expect(made.every(m => m.role === 'worker' && m.projectPath === '/work/my-app')).toBe(true);
    expect(projects).toEqual(['/work/my-app']);
  });

  it('8. the mode the window gives a new agent, whatever the conversation ran in', async () => {
    listed = [conv(1)];
    deps.newAgentMode = () => 'normal';
    await take([`claude:${ID(1)}`]);
    expect(made[0].permissionMode).toBe('normal');
  });

  it('9. its last model when still offered, else the default, said', async () => {
    listed = [conv(1, { model: 'claude-sonnet-5-5' }), conv(2, { model: 'claude-retired-1' })];
    const r = await take([`claude:${ID(1)}`, `claude:${ID(2)}`]);
    expect(made.map(m => m.model)).toEqual(['claude-sonnet-5-5', undefined]);
    expect(codeOf(r, `claude:${ID(2)}`)).toMatchObject({ success: true, note: expect.stringContaining('claude-retired-1') });
  });

  it('10. a Claude Code agent resumes its id; a codex agent its id in the CODEX_HOME it was read from', async () => {
    listed = [conv(1), conv(2, { key: `codex:${ID(2)}`, provider: 'codex', account: null, model: 'gpt-5.5-codex' })];
    await take([`claude:${ID(1)}`, `codex:${ID(2)}`]);
    expect(made.map(m => [m.provider, m.resume])).toEqual([
      ['claude', { sessionId: ID(1) }],
      ['codex', { sessionId: ID(2), codexHome: '/home/u/.codex' }],
    ]);
    expect(made[1].claudeAccountPin).toBeUndefined();
  });

  it('11. 50 per call at most, the rest over-cap', async () => {
    listed = Array.from({ length: 52 }, (_, i) => conv(i + 1, { id: `${String(i + 1).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, key: `claude:${String(i + 1).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa` }));
    const r = await take(listed.map(c => c.key));
    expect(made).toHaveLength(50);
    expect(r.results.filter(x => !x.success).map(x => !x.success && x.code)).toEqual(['over-cap', 'over-cap']);
  });

  it('12. one creation that throws: failed with its sentence, the others made', async () => {
    listed = [conv(1), conv(2), conv(3)];
    failOn = ID(2);
    const r = await take([`claude:${ID(1)}`, `claude:${ID(2)}`, `claude:${ID(3)}`]);
    expect(r.results.map(x => x.success ? 'ok' : x.code)).toEqual(['ok', 'failed', 'ok']);
    expect(codeOf(r, `claude:${ID(2)}`)).toMatchObject({ error: expect.stringContaining('No terminal is left') });
  });
});

describe('at the first start', () => {
  it('13. checked again: open elsewhere, or a folder that fails the guards now, refuses with why', async () => {
    const agent = { provider: 'claude' as const, sessionId: ID(1), projectPath: '/work/my-app' };
    expect(await freeToResume(agent, { openElsewhere: async () => false, folderProblem: () => null, platform: 'darwin' })).toEqual({ ok: true });
    expect(await freeToResume(agent, { openElsewhere: async () => true, folderProblem: () => null, platform: 'darwin' }))
      .toMatchObject({ ok: false, reason: expect.stringMatching(/open in another terminal/) });
    expect(await freeToResume(agent, { openElsewhere: async () => false, folderProblem: () => 'it is now a link to the home folder', platform: 'darwin' }))
      .toMatchObject({ ok: false, reason: expect.stringContaining('link to the home folder') });
  });
});
