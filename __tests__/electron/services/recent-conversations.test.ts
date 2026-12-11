/**
 * The last 30 days of conversations, listed to be taken up as agents (electron/services/recent-conversations.ts; the
 * owner's decision for 3.0.0's first run, "Celles des 30 jours"). The plan, read by the Audit before this code:
 * reports/resume-30-days/PLAN.md in the project folder. Formats measured read-only on claude 2.1.345 and codex
 * (PLAN.md section 1); the fixtures below are written from them, in throwaway homes: no test reads a real home.
 *
 * How it fails, written before the code:
 * 1. The user's words leave the file: a prompt, an answer or a tool call is kept in what is listed, or sent to the
 *    window. Only the id, the folder, the times, the CLI's own title, the model and the account are.
 * 2. A subagent's transcript (`<id>/subagents/...`) or a codex subagent (`session_meta.source` other than `cli`) reads
 *    as a conversation of the user's: not listed, counted.
 * 3. Older than 30 days, counted from the last activity, is listed; or a recent conversation begun long ago is not.
 *    A file last modified before the window is not opened.
 * 4. The folder is guessed from the transcript's directory name (which loses '-' and '/' alike): it is the `cwd` the
 *    CLI wrote. A folder that is gone is listed as gone.
 * 5. The title: the first one, or the user's first prompt, instead of the CLI's own last title (`ai-title`, codex's
 *    `thread_name`); none is null, never a prompt.
 * 6. The model and the last activity are not the last ones written.
 * 7. A conversation Tars already holds (an agent's resumable or current session, a chat's) is listed as new, to be
 *    made twice: it is listed as held, by whom.
 * 8. A conversation Tars began (its folder under a project's .worktrees/, or its first message Tars's identity line)
 *    is listed as the user's: not listed, counted. Nothing of that message is kept.
 * 9. A file whose lines do not parse throws, or stops the listing: it is listed as unreadable, with why.
 * 10. Another account's conversation reads as account 1's: `session-owner`'s accountUuid, when it is not account 1's,
 *     says `other`.
 * 11. The newest is not first.
 * 12. A very large transcript is read whole: only its head and its tail are, and it is listed all the same.
 * Pi's sessions: to measure first (PLAN.md section 7), their cases come with that measure.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { listRecentConversations, type RecentConversationsOptions } from '../../../electron/services/recent-conversations';
import { encodeProjectDirName } from '../../../electron/utils/resume-session';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-11T12:00:00Z');
const SECRET = 'the user said something private here';
const ACCOUNT_ONE = '11111111-1111-4111-8111-111111111111';

let home: string;
let codexHome: string;
let opts: RecentConversationsOptions;

const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const line = (o: unknown) => JSON.stringify(o);

/** A Claude Code transcript as 2.1.345 writes one, its file's mtime set to its last line's time. */
function claudeTranscript(folder: string, id: string, o: {
  title?: string[]; model?: string; lastAgo?: number; firstAgo?: number; firstMessage?: string; owner?: string; extra?: string[];
} = {}): string {
  const dir = path.join(home, '.claude', 'projects', encodeProjectDirName(folder));
  fs.mkdirSync(dir, { recursive: true });
  const first = o.firstAgo ?? (o.lastAgo ?? DAY) + 3_600_000;
  const last = o.lastAgo ?? DAY;
  const lines = [
    line({ type: 'permission-mode', permissionMode: 'default', sessionId: id }),
    line({ type: 'user', sessionId: id, cwd: folder, timestamp: iso(first), uuid: 'u1', message: { role: 'user', content: o.firstMessage ?? SECRET } }),
    ...(o.owner ? [line({ type: 'session-owner', accountUuid: o.owner, organizationUuid: 'org', sessionId: id, via: 'oauth' })] : []),
    line({ type: 'last-prompt', lastPrompt: SECRET, sessionId: id }),
    ...(o.title ?? []).map(t => line({ type: 'ai-title', aiTitle: t, sessionId: id })),
    ...(o.extra ?? []),
    line({ type: 'assistant', sessionId: id, cwd: folder, timestamp: iso(last), uuid: 'a1', message: { role: 'assistant', model: o.model ?? 'claude-opus-5-5', content: [{ type: 'text', text: SECRET }] } }),
  ];
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const t = new Date(NOW - last);
  fs.utimesSync(file, t, t);
  return file;
}

/** A codex rollout as codex writes one, and its line in session_index.jsonl. */
function codexRollout(folder: string, id: string, o: { name?: string; model?: string; lastAgo?: number; source?: string } = {}): string {
  const last = o.lastAgo ?? DAY;
  const day = new Date(NOW - last);
  const dir = path.join(codexHome, 'sessions', String(day.getUTCFullYear()), String(day.getUTCMonth() + 1).padStart(2, '0'), String(day.getUTCDate()).padStart(2, '0'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-10T10-00-00-${id}.jsonl`);
  fs.writeFileSync(file, [
    line({ timestamp: iso(last + 600_000), type: 'session_meta', payload: { id, session_id: id, cwd: folder, source: o.source ?? 'cli', timestamp: iso(last + 600_000), originator: 'codex_cli_rs', cli_version: '0.163.0' } }),
    line({ timestamp: iso(last + 500_000), type: 'turn_context', payload: { cwd: folder, model: o.model ?? 'gpt-5.5-codex', turn_id: 't1' } }),
    line({ timestamp: iso(last + 400_000), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: SECRET }] } }),
    line({ timestamp: iso(last), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: SECRET } }),
  ].join('\n') + '\n');
  fs.utimesSync(file, day, day);
  if (o.name) fs.appendFileSync(path.join(codexHome, 'session_index.jsonl'), line({ id, thread_name: o.name, updated_at: iso(last) }) + '\n');
  return file;
}

function folder(name: string): string {
  const p = path.join(home, 'work', name);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-recent-')));
  codexHome = path.join(home, '.codex');
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(codexHome, 'sessions'), { recursive: true });
  opts = { home, codexHome, now: NOW, days: 30, held: [], accountOneUuid: ACCOUNT_ONE };
});

const ID = (n: number) => `0000000${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;

describe('Claude Code conversations of the last 30 days', () => {
  it('1, 4, 5, 6. lists the id, the folder the CLI wrote, its last title, model and activity, and nothing the user said', async () => {
    const app = folder('my-app');
    claudeTranscript(app, ID(1), { title: ['First title', 'Fix the login page'], model: 'claude-sonnet-5-5', lastAgo: 2 * DAY });
    const r = await listRecentConversations(opts);
    expect(r.conversations).toEqual([expect.objectContaining({
      key: `claude:${ID(1)}`, provider: 'claude', id: ID(1), folder: app, folderExists: true,
      title: 'Fix the login page', model: 'claude-sonnet-5-5', lastActiveAt: iso(2 * DAY), held: null, account: null,
    })]);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it('4. a folder whose name has dashes is read from cwd, and a folder that is gone says so', async () => {
    const dashed = folder('my-new-app');
    claudeTranscript(dashed, ID(1));
    claudeTranscript(path.join(home, 'work', 'gone-app'), ID(2));
    const byId = Object.fromEntries((await listRecentConversations(opts)).conversations.map(c => [c.id, c]));
    expect(byId[ID(1)]).toMatchObject({ folder: dashed, folderExists: true });
    expect(byId[ID(2)]).toMatchObject({ folder: path.join(home, 'work', 'gone-app'), folderExists: false });
  });

  it('5. no title of the CLI\'s own: null, never the prompt', async () => {
    claudeTranscript(folder('a'), ID(1));
    const [c] = (await listRecentConversations(opts)).conversations;
    expect(c.title).toBeNull();
  });

  it('2. a subagent\'s transcript is not a conversation: counted', async () => {
    const app = folder('a');
    const file = claudeTranscript(app, ID(1));
    const sub = path.join(path.dirname(file), ID(1), 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    fs.copyFileSync(file, path.join(sub, 'agent-1.jsonl'));
    const r = await listRecentConversations(opts);
    expect(r.conversations.map(c => c.id)).toEqual([ID(1)]);
    expect(r.skipped.subagents).toBe(1);
  });

  it('3. 30 days from the last activity: an old one counted and never opened, an old start with a recent end listed', async () => {
    const app = folder('a');
    const old = claudeTranscript(app, ID(1), { lastAgo: 31 * DAY });
    fs.chmodSync(old, 0o000);
    claudeTranscript(app, ID(2), { firstAgo: 60 * DAY, lastAgo: 29 * DAY });
    try {
      const r = await listRecentConversations(opts);
      expect(r.conversations.map(c => c.id)).toEqual([ID(2)]);
      expect(r.skipped.olderThan).toBe(1);
    } finally {
      fs.chmodSync(old, 0o600);
    }
  });

  it('7. a conversation an agent or a chat holds is listed as held, by whom', async () => {
    const app = folder('a');
    claudeTranscript(app, ID(1));
    claudeTranscript(app, ID(2));
    claudeTranscript(app, ID(3));
    const r = await listRecentConversations({ ...opts, held: [
      { agentId: 'ag-1', name: 'Backend - a', sessionIds: [ID(1)] },
      { agentId: 'ag-2', name: 'Lead - a', sessionIds: [ID(3)] },
    ] });
    const byId = Object.fromEntries(r.conversations.map(c => [c.id, c]));
    expect(byId[ID(1)].held).toEqual({ agentId: 'ag-1', name: 'Backend - a' });
    expect(byId[ID(2)].held).toBeNull();
    expect(byId[ID(3)].held).toEqual({ agentId: 'ag-2', name: 'Lead - a' });
  });

  it('8. a conversation Tars began is not listed: its identity line, or a worktree folder', async () => {
    const app = folder('a');
    claudeTranscript(app, ID(1), { firstMessage: '[Tars: you are agent "Backend - a" (id x), worker of project /a.] ' + SECRET });
    claudeTranscript(path.join(app, '.worktrees', 'feat', 'x'), ID(2));
    claudeTranscript(app, ID(3));
    const r = await listRecentConversations(opts);
    expect(r.conversations.map(c => c.id)).toEqual([ID(3)]);
    expect(r.skipped.begunByTars).toBe(2);
    expect(JSON.stringify(r)).not.toContain('Backend - a');
  });

  it('9. a file whose lines do not parse is listed as unreadable, and the rest still are', async () => {
    const app = folder('a');
    claudeTranscript(app, ID(1));
    const bad = path.join(home, '.claude', 'projects', encodeProjectDirName(app), `${ID(2)}.jsonl`);
    fs.writeFileSync(bad, 'not json\n{also not\n');
    const r = await listRecentConversations(opts);
    const byId = Object.fromEntries(r.conversations.map(c => [c.id, c]));
    expect(byId[ID(1)].unreadable).toBeUndefined();
    expect(byId[ID(2)]).toMatchObject({ provider: 'claude', unreadable: expect.any(String) });
  });

  it('10. another account\'s conversation says other; account 1\'s says so', async () => {
    const app = folder('a');
    claudeTranscript(app, ID(1), { owner: ACCOUNT_ONE });
    claudeTranscript(app, ID(2), { owner: '22222222-2222-4222-8222-222222222222' });
    const byId = Object.fromEntries((await listRecentConversations(opts)).conversations.map(c => [c.id, c]));
    expect(byId[ID(1)].account).toEqual({ id: 'default', label: expect.any(String) });
    expect(byId[ID(2)].account).toBe('other');
  });

  it('11. newest first, across Claude Code and codex', async () => {
    const app = folder('a');
    claudeTranscript(app, ID(1), { lastAgo: 5 * DAY });
    codexRollout(app, ID(2), { lastAgo: 1 * DAY });
    claudeTranscript(app, ID(3), { lastAgo: 3 * DAY });
    expect((await listRecentConversations(opts)).conversations.map(c => c.id)).toEqual([ID(2), ID(3), ID(1)]);
  });

  it('12. a very large transcript is listed from its head and tail', async () => {
    const app = folder('big');
    const filler = Array.from({ length: 40_000 }, (_, i) => line({ type: 'attachment', sessionId: ID(1), n: i, rendered: 'x'.repeat(100) }));
    claudeTranscript(app, ID(1), { title: ['Big one'], extra: filler, lastAgo: DAY });
    expect(fs.statSync(path.join(home, '.claude', 'projects', encodeProjectDirName(app), `${ID(1)}.jsonl`)).size).toBeGreaterThan(4_000_000);
    const started = Date.now();
    const [c] = (await listRecentConversations(opts)).conversations;
    expect(c).toMatchObject({ id: ID(1), folder: app, title: 'Big one', lastActiveAt: iso(DAY) });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('codex conversations of the last 30 days', () => {
  it('1, 4, 5, 6. its id, folder, thread name, model and last activity, nothing the user said', async () => {
    const app = folder('svc');
    codexRollout(app, ID(1), { name: 'Speed up the build', model: 'gpt-5.5-codex', lastAgo: 2 * DAY });
    const r = await listRecentConversations(opts);
    expect(r.conversations).toEqual([expect.objectContaining({
      key: `codex:${ID(1)}`, provider: 'codex', id: ID(1), folder: app, folderExists: true,
      title: 'Speed up the build', model: 'gpt-5.5-codex', lastActiveAt: iso(2 * DAY), held: null,
    })]);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it('2, 3. a subagent rollout and an old one are not listed, each counted', async () => {
    const app = folder('svc');
    codexRollout(app, ID(1), { source: 'subagent' });
    codexRollout(app, ID(2), { lastAgo: 40 * DAY });
    codexRollout(app, ID(3));
    const r = await listRecentConversations(opts);
    expect(r.conversations.map(c => c.id)).toEqual([ID(3)]);
    expect(r.skipped).toMatchObject({ subagents: 1, olderThan: 1 });
  });

  it('5. no thread name: null', async () => {
    codexRollout(folder('svc'), ID(1));
    expect((await listRecentConversations(opts)).conversations[0].title).toBeNull();
  });
});
