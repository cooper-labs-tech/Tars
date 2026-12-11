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
 * And from the Audit's read of the plan (AUDIT.md, B.1 to B.9), before the code:
 * 13. (B.1) The title is the user's words summarised: a key, a password or a long number in it reaches the list as
 *     it is. Masked before it leaves the service; a title with nothing left is null.
 * 14. (B.2) The account is told from account 1 alone: a conversation's organisation (`session-owner`) is matched to
 *     each Tars account's; none is `unknown`, two are `ambiguous`.
 * 15. (B.4) The folder is any `cwd` a planted file writes: `/`, the home folder, ~/.tars-private, ~/.claude, CODEX_HOME,
 *     a system folder, a relative path, a link into one of them. Each is listed with `folderIssue`, never as a folder
 *     to take up.
 * 16. (B.5) Tars's own sessions in `.claude/worktrees/`, and codex's (the marker after codex's own block) read as the
 *     user's: not listed, counted.
 * 17. (B.9) An unreadable file's reason quotes its text: only the line's number and kind.
 * 18. Codex's one-shot runs (`source: exec`) read as conversations: counted, not listed; `vscode` sessions are listed.
 * And from Tars-Frontend's frames and the Audit's second read (11/12), before the code:
 * 19. A source that cannot be read (EACCES) is invisible, or fails the whole listing: each source (Claude Code per
 *     account, codex, pi) is said, read, unreadable with its errno and one sentence, or absent; the rest is listed.
 *     The window is told each source as it ends (`progress`), and when the reading ended (`readAt`).
 * 20. An unknown account's conversations cannot be grouped: each carries its organisation uuid.
 * 21. (the Audit's nit) The parents of homes (`/Users`, `/home`) and `/root` pass the folder's guards.
 * And from the Audit's third read (E.2, E.3), before the code:
 * 22. A Claude Code conversation with no `session-owner` line goes on whatever account Tars picks: with more than one
 *     Claude account it is `unknown`, like a conversation of an organisation Tars does not have.
 * 23. An account whose `projects/` is a folder of its own (not the link to ~/.claude/projects) is never read: it is
 *     a source of its own, and its conversations are that account's.
 * Pi's sessions: to measure first (PLAN.md section 10), their cases come with that measure.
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
/** A key-shaped string, made at run time: no key-shaped text in the repository for a scanner to stop on. */
const FAKE_KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH'].join('-');
const ORG_ONE = '11111111-1111-4111-8111-111111111111';
const ORG_TWO = '22222222-2222-4222-8222-222222222222';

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
    ...(o.owner ? [line({ type: 'session-owner', accountUuid: 'acct-uuid-not-read', organizationUuid: o.owner, sessionId: id, via: 'oauth' })] : []),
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
function codexRollout(folder: string, id: string, o: { name?: string; model?: string; lastAgo?: number; source?: unknown; firstPrompt?: string } = {}): string {
  const last = o.lastAgo ?? DAY;
  const day = new Date(NOW - last);
  const dir = path.join(codexHome, 'sessions', String(day.getUTCFullYear()), String(day.getUTCMonth() + 1).padStart(2, '0'), String(day.getUTCDate()).padStart(2, '0'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-12-10T10-00-00-${id}.jsonl`);
  fs.writeFileSync(file, [
    line({ timestamp: iso(last + 600_000), type: 'session_meta', payload: { id, session_id: id, cwd: folder, source: o.source ?? 'cli', timestamp: iso(last + 600_000), originator: 'codex_cli_rs', cli_version: '0.163.0' } }),
    line({ timestamp: iso(last + 500_000), type: 'turn_context', payload: { cwd: folder, model: o.model ?? 'gpt-5.5-codex', turn_id: 't1' } }),
    line({ timestamp: iso(last + 450_000), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>' + folder + '</cwd>\n</environment_context>' }] } }),
    line({ timestamp: iso(last + 400_000), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: o.firstPrompt ?? SECRET }] } }),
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
  opts = { home, codexHome, now: NOW, days: 30, held: [], accounts: [{ id: 'default', label: 'Account 1', organization: ORG_ONE }] };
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
    claudeTranscript(path.join(app, '.claude', 'worktrees', 'y'), ID(4));
    const r = await listRecentConversations(opts);
    expect(r.conversations.map(c => c.id)).toEqual([ID(3)]);
    expect(r.skipped.begunByTars).toBe(3);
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

  it('17. an unreadable reason gives the line\'s number and kind, never its text', async () => {
    const app = folder('a');
    const bad = path.join(home, '.claude', 'projects', encodeProjectDirName(app), `${ID(2)}.jsonl`);
    fs.mkdirSync(path.dirname(bad), { recursive: true });
    fs.writeFileSync(bad, `{"type":"user","cwd":"${app}"\n${SECRET} {not json\n`);
    const [c] = (await listRecentConversations(opts)).conversations;
    expect(c.unreadable).toMatch(/line \d/);
    expect(JSON.stringify(c)).not.toContain(SECRET);
    expect(c.unreadable).not.toContain('not json');
  });

  it('13. a title holding a key, a long number or a long hex run is masked', async () => {
    const app = folder('a');
    claudeTranscript(app, ID(1), { title: [`Deploy with ${FAKE_KEY} key`] });
    claudeTranscript(app, ID(2), { title: ['Card 4111111111111111 refund'] });
    claudeTranscript(app, ID(3), { title: ['Commit 9f8e7d6c5b4a39281706f5e4d3c2b1a0 review'] });
    claudeTranscript(app, ID(4), { title: [FAKE_KEY] });
    const r = await listRecentConversations(opts);
    const byId = Object.fromEntries(r.conversations.map(c => [c.id, c]));
    expect(JSON.stringify(r)).not.toMatch(/abcdefghijklmnopqrstuvwxyz0123456789|4111111111111111|9f8e7d6c5b4a39281706f5e4d3c2b1a0/);
    expect(byId[ID(1)].title).toMatch(/^Deploy with .+ key$/);
    expect(byId[ID(2)].title).toMatch(/^Card .+ refund$/);
    expect(byId[ID(3)].title).toMatch(/^Commit .+ review$/);
    expect(byId[ID(4)].title).toBeNull();
  });

  it('15. a folder a planted transcript names that a project could not be: listed with why, never as a folder', async () => {
    const plain = folder('ok');
    const link = path.join(home, 'work', 'link-to-home');
    fs.symlinkSync(home, link);
    const cases: Array<[number, string]> = [
      [1, '/'], [2, home], [3, path.join(home, '.tars-private')], [4, path.join(home, '.claude')],
      [5, codexHome], [6, '/usr'], [7, 'relative/path'], [8, link], [9, path.join(home, '.claude-accounts', 'acct-0a1b2c')],
    ];
    for (const [n, cwd] of cases) {
      if (path.isAbsolute(cwd) && !fs.existsSync(cwd) && cwd.startsWith(home)) fs.mkdirSync(cwd, { recursive: true });
      claudeTranscript(cwd, ID(n));
    }
    claudeTranscript(plain, `${ID(1).slice(0, -1)}b`);
    const byId = Object.fromEntries((await listRecentConversations(opts)).conversations.map(c => [c.id, c]));
    for (const [n] of cases) expect(byId[ID(n)]?.folderIssue, `case ${n}`).toEqual(expect.any(String));
    // 21. The parents of homes.
    for (const [n, cwd] of [[11, '/Users'], [12, '/home'], [13, '/root']] as Array<[number, string]>) claudeTranscript(cwd, ID(n));
    const again = Object.fromEntries((await listRecentConversations(opts)).conversations.map(c => [c.id, c]));
    for (const n of [11, 12, 13]) expect(again[ID(n)]?.folderIssue, `case ${n}`).toEqual(expect.any(String));
    expect(byId[`${ID(1).slice(0, -1)}b`].folderIssue).toBeNull();
  });

  it('10, 14. each conversation on the Tars account of its organisation; none is unknown, two are ambiguous', async () => {
    const app = folder('a');
    claudeTranscript(app, ID(1), { owner: ORG_ONE });
    claudeTranscript(app, ID(2), { owner: ORG_TWO });
    claudeTranscript(app, ID(3), { owner: '33333333-3333-4333-8333-333333333333' });
    const two = { ...opts, accounts: [...opts.accounts, { id: 'acct-0a1b2c', label: 'Work', organization: ORG_TWO }] };
    const byId = Object.fromEntries((await listRecentConversations(two)).conversations.map(c => [c.id, c]));
    expect(byId[ID(1)].account).toEqual({ id: 'default', label: 'Account 1' });
    expect(byId[ID(2)].account).toEqual({ id: 'acct-0a1b2c', label: 'Work' });
    expect(byId[ID(3)].account).toBe('unknown');
    const shared = { ...opts, accounts: [...opts.accounts, { id: 'acct-0a1b2c', label: 'Work', organization: ORG_ONE }] };
    const again = Object.fromEntries((await listRecentConversations(shared)).conversations.map(c => [c.id, c]));
    expect(again[ID(1)].account).toBe('ambiguous');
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

  it('18. one-shot runs (exec) are counted, not listed; a vscode session is listed', async () => {
    const app = folder('svc');
    codexRollout(app, ID(1), { source: 'exec' });
    codexRollout(app, ID(2), { source: 'vscode' });
    codexRollout(app, ID(3), { source: { subagent: { other: 'guardian' } } });
    const r = await listRecentConversations(opts);
    expect(r.conversations.map(c => c.id)).toEqual([ID(2)]);
    expect(r.skipped).toMatchObject({ oneShot: 1, subagents: 1 });
  });

  it('7. a codex conversation an agent holds is listed as held', async () => {
    codexRollout(folder('svc'), ID(1));
    const r = await listRecentConversations({ ...opts, held: [{ agentId: 'ag-9', name: 'Codex - svc', sessionIds: [ID(1)] }] });
    expect(r.conversations[0].held).toEqual({ agentId: 'ag-9', name: 'Codex - svc' });
  });

  it('8, 16. a codex conversation Tars began (its marker after codex\'s own block) is counted, not listed', async () => {
    const app = folder('svc');
    codexRollout(app, ID(1), { firstPrompt: '[Tars: you are agent "Codex - svc" (id x), worker of project /svc.] ' + SECRET });
    codexRollout(app, ID(2));
    const r = await listRecentConversations(opts);
    expect(r.conversations.map(c => c.id)).toEqual([ID(2)]);
    expect(r.skipped.begunByTars).toBe(1);
  });

  it('9, 17. an unreadable rollout is listed as such, its reason quoting nothing', async () => {
    const day = path.join(codexHome, 'sessions', '2026', '12', '10');
    fs.mkdirSync(day, { recursive: true });
    const file = path.join(day, `rollout-2026-12-10T10-00-00-${ID(1)}.jsonl`);
    fs.writeFileSync(file, `${SECRET}\n`);
    const t = new Date(NOW - DAY);
    fs.utimesSync(file, t, t);
    const [c] = (await listRecentConversations(opts)).conversations;
    expect(c).toMatchObject({ provider: 'codex', id: ID(1), unreadable: expect.stringMatching(/line 1/) });
    expect(JSON.stringify(c)).not.toContain(SECRET);
  });
});

describe('accounts (the Audit\'s E.2, E.3)', () => {
  it('22. no session-owner line: null with one Claude account, unknown with two', async () => {
    claudeTranscript(folder('a'), ID(1));
    expect((await listRecentConversations(opts)).conversations[0].account).toBeNull();
    const two = { ...opts, accounts: [...opts.accounts, { id: 'acct-0a1b2c', label: 'Work', organization: ORG_TWO }] };
    expect((await listRecentConversations(two)).conversations[0]).toMatchObject({ account: 'unknown', organization: null });
  });

  it('23. an account\'s own projects folder is a source of its own, its conversations that account\'s', async () => {
    const own = path.join(home, '.claude-accounts', 'acct-0a1b2c', 'projects');
    const app = folder('a');
    fs.mkdirSync(path.join(own, encodeProjectDirName(app)), { recursive: true });
    const file = claudeTranscript(app, ID(2));
    fs.renameSync(file, path.join(own, encodeProjectDirName(app), `${ID(2)}.jsonl`));
    const r = await listRecentConversations({
      ...opts,
      accounts: [...opts.accounts, { id: 'acct-0a1b2c', label: 'Work', organization: ORG_TWO }],
      claudeRoots: [{ accountId: 'acct-0a1b2c', label: 'Work', dir: own }],
    });
    expect(r.conversations).toEqual([expect.objectContaining({ id: ID(2), account: { id: 'acct-0a1b2c', label: 'Work' } })]);
    expect(r.sources.find(s => s.key === 'claude:acct-0a1b2c')).toMatchObject({ state: 'read', count: 1 });
  });
});

describe('the sources read (Tars-Frontend\'s frames)', () => {
  it('19. each source said: read with its count, absent, or unreadable with its errno, and the rest listed', async () => {
    claudeTranscript(folder('a'), ID(1));
    const progress: Array<{ key: string; state: string; count: number }> = [];
    const r = await listRecentConversations({ ...opts, piDir: path.join(home, '.pi', 'agent', 'sessions'), onProgress: e => progress.push(e) });
    const byKey = Object.fromEntries(r.sources.map(x => [x.key, x]));
    expect(byKey['claude:default']).toMatchObject({ state: 'read', count: 1, label: expect.stringContaining('Claude Code') });
    expect(byKey.codex).toMatchObject({ state: 'read', count: 0 });
    expect(byKey.pi).toMatchObject({ state: 'absent', count: 0 });
    expect(Date.parse(r.readAt)).toBe(NOW);
    expect(progress.filter(e => e.state !== 'reading').map(e => e.key).sort()).toEqual(['claude:default', 'codex', 'pi']);
    expect(progress.find(e => e.key === 'claude:default' && e.state === 'read')?.count).toBe(1);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('19. a source that cannot be read: unreadable, its errno and one sentence, the others listed', async () => {
    claudeTranscript(folder('a'), ID(1));
    codexRollout(folder('svc'), ID(2));
    fs.chmodSync(path.join(codexHome, 'sessions'), 0o000);
    try {
      const r = await listRecentConversations(opts);
      expect(r.sources.find(x => x.key === 'codex')).toMatchObject({ state: 'unreadable', code: 'EACCES', error: expect.stringMatching(/^[^\n]+\.$/) });
      expect(r.conversations.map(c => c.id)).toEqual([ID(1)]);
    } finally {
      fs.chmodSync(path.join(codexHome, 'sessions'), 0o700);
    }
  });

  it('20. an unknown account\'s conversations carry their organisation', async () => {
    claudeTranscript(folder('a'), ID(1), { owner: ORG_TWO });
    const [c] = (await listRecentConversations(opts)).conversations;
    expect(c).toMatchObject({ account: 'unknown', organization: ORG_TWO });
  });
});
