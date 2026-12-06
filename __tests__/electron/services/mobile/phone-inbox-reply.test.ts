/**
 * A paired phone's reply to an item of the owner's inbox (electron/services/mobile/phone-acts.ts `replyToInbox`;
 * reports/mobile/PLAN.md § 3.1's write rows and PR 4, step 4d; the Audit's S1, S10 and S13). Written before the code,
 * on 2026-12-06.
 *
 * `POST /api/mobile/v1/inbox/:id/reply` `{ text }` goes where the relay sends a reply to the same message on Telegram
 * (hermes-relay-routing.ts), by what Tars kept of it, never by anything the phone says. The ways it can fail:
 *  1. A reply to Tars's report goes anywhere but the project's inbox chat (Main, unless the owner made another the
 *     inbox), under any line but "Message from the user via phone: ", without saying what it answers, or with the
 *     report's own text typed as the owner's; or the owner's words are not recorded as the phone's, saying what they were.
 *  2. A reply to a message a chat sent the owner goes anywhere but that chat; or, that chat gone, nowhere, rather than
 *     to the project's inbox chat, as the relay does.
 *  3. A reply to a question put to the owner is typed into a chat as a message, rather than taken as the question's
 *     answer (answerUserQuestion, whose first answer wins across channels: 4b); one Tars does not keep is typed
 *     somewhere rather than 404.
 *  4. A reply to a word from Tars (a notice) is typed into a chat, rather than 409 saying it reaches nobody.
 *  5. An id the inbox does not list (unknown, older than 30 days, dated ahead) is typed somewhere rather than 404; an
 *     item kept before Tars kept where a reply goes is guessed at rather than 409.
 *  6. The phone or the window reads where a reply goes: the message's ref, its project's path or its chat's id.
 *  7. A body is taken past what it may say: not an object, no text, nothing left once what does not show is removed, or
 *     past 4,096 characters, rather than 400 with nothing typed and nothing recorded.
 *  8. (S13) A reply to a Sentry go-ahead is typed into a chat, rather than taken as the go-ahead's answer, the first
 *     answer winning on whichever channel: "oui" from the phone releases it, and a second answer is 409 with what it
 *     was; an answer neither "oui" nor "non" is 400 and sends nothing on the relay; with the triage not running, 503.
 * Written on 2026-12-06, before its code, for the Audit's M1 on #806 (the route asks for the right to write only):
 *  9. A phone paired without the right to answer answers a question or decides a Sentry go-ahead through a reply,
 *     rather than 403 in the verifier's own words with nothing decided: the question still open, the go-ahead still
 *     asking, nobody told; or a reply to a report or to a message asks for more than the right to write.
 * Written on 2026-12-06 for the Audit's S1 on #806, before any change to the guard it holds (the guard was there, and
 * no test caught its removal):
 * 10. A reply to a message whose chat has since moved to another project goes to that chat, so into the other
 *     project, rather than to the inbox chat of the item's own project, as the relay sends it.
 * The go-ahead answered on Telegram and on the phone at once: sentry-go-ahead.test.ts, behind the real relay.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn); } },
}));

import { agents } from '../../../../electron/core/agent-manager';
import { registerAgentLauncher, type AgentLaunchOptions } from '../../../../electron/core/agent-launch';
import { registerChatHandlers } from '../../../../electron/handlers/chat-handlers';
import { ownerWords } from '../../../../electron/services/owner-words';
import { keepForOwner, ownerInbox } from '../../../../electron/services/owner-inbox';
import { listenForGoAheads } from '../../../../electron/services/error-triage';
import { replyToInbox } from '../../../../electron/services/mobile/phone-acts';
import type { MobileRight } from '../../../../electron/services/mobile/device-registry';
import type { AgentStatus } from '../../../../electron/types';

const ZW = String.fromCodePoint(0x200b);
const LINE = 'Message from the user via phone: ';
const INBOX = () => path.join(os.homedir(), '.tars-private', 'owner-inbox.json');
const QUESTIONS = () => path.join(os.homedir(), '.tars-private', 'user-questions.json');

/** A phone's rights, as its record holds them: a reply to a question or a go-ahead needs `answer` (the Audit's M1). */
const FULL = { rights: ['read', 'write', 'answer'] as MobileRight[] };
const WRITE = { rights: ['read', 'write'] as MobileRight[] };
const reply = (id: string, body: unknown, phone = FULL) => replyToInbox(id, body, Date.now(), phone);

let dir = '';
let project = '';
// One store for the file, as in the app: chat-runners keeps the first store it is given (startChatRunners runs once),
// so each test takes a project of its own rather than a store of its own.
const store = registerChatHandlers({ agents, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-reply-chats-')), 'chats.json') });
const launched: Array<{ id: string; prompt: string; options?: AgentLaunchOptions }> = [];

function put(id: string, fields: Partial<AgentStatus>): void {
  agents.set(id, {
    id, name: id, status: 'stopped', provider: 'claude', projectPath: project, skills: [], output: [],
    lastActivity: '2026-12-06T08:00:00.000Z', ...fields,
  } as AgentStatus);
}

const create = async (title: string) => (await handlers.get('chat:create')!({}, { projectPath: project, title })) as { id: string };
const main = () => store.list().chats.find((c) => c.projectPath === project && c.number === 1)!;
const phoneWords = () =>
  ownerWords.listFor({ id: 'lead', projectPath: project, orchestrator: true, projectOrchestrator: true }).filter((w) => w.via === 'phone');

/**
 * Keeps a message for the owner, as the relay does when it takes one, and gives its id, read from the file: an item
 * the inbox does not list (past 30 days, dated ahead) has one too.
 */
function kept(message: { text: string; kind: 'question' | 'report' | 'sentry'; ref?: string; chatId?: string; from?: { agentId: string; name: string } }, at = Date.now() - 60_000): string {
  keepForOwner({ projectPath: project, ...message } as Parameters<typeof keepForOwner>[0], at);
  const items = JSON.parse(fs.readFileSync(INBOX(), 'utf8')) as Array<{ id: string; text: string }>;
  return items.find((i) => i.text === message.text)!.id;
}

beforeEach(async () => {
  fs.rmSync(INBOX(), { force: true });
  fs.rmSync(QUESTIONS(), { force: true });
  dir =fs.mkdtempSync(path.join(os.tmpdir(), 'phone-reply-'));
  project = path.join(dir, 'tars');
  fs.mkdirSync(project);
  agents.clear();
  launched.length = 0;
  put('lead', { role: 'orchestrator' });
  await handlers.get('chat:list')!({});
  registerAgentLauncher(async (id, prompt, options) => {
    launched.push({ id, prompt, options });
    return { success: true };
  });
});

describe("a phone's reply to an item of the owner's inbox", () => {
  it("1. to Tars's report: the project's inbox chat, under the phone's line, saying what it answers, the report not retyped", async () => {
    const id = kept({ text: 'Release 2.1.0 is cut.', kind: 'report', ref: 'report:r1' });

    expect(await reply(id, { text: 'Ship it' })).toEqual({ status: 200, body: { state: 'started' } });
    expect(launched.map((l) => l.id)).toEqual(['lead']);
    expect(launched[0].options?.sender).toEqual({ kind: 'user', via: 'phone' });
    expect(launched[0].prompt.startsWith(`${LINE}\n`)).toBe(true);
    expect(launched[0].prompt).toMatch(/Reply to Tars's report of [^\n]+ on this project:\nShip it/);
    expect(launched[0].prompt).not.toContain('Release 2.1.0');
    expect(phoneWords().map((w) => [w.text, w.chatId])).toEqual([['Ship it', main().id]]);
    expect(phoneWords()[0].about).toMatch(/^a reply to Tars's report of /);
  });

  it('2. to a message a chat sent: that chat; the chat gone, the project\'s inbox chat', async () => {
    const chat = await create('Release');
    put('runner', { role: 'worker', kind: 'chat', chatId: chat.id, teamOrchestratorId: 'lead', status: 'asleep' });
    store.setRunner(chat.id, 'runner');
    const id = kept({ text: 'Tagged v2.1.0.', kind: 'report', ref: 'message:m1', chatId: chat.id, from: { agentId: 'runner', name: 'runner' } });

    expect((await reply(id, { text: 'Go ahead' })).status).toBe(200);
    expect(launched.map((l) => l.id)).toEqual(['runner']);
    expect(launched[0].prompt).toMatch(/Reply to your message of [^\n]+:\nGo ahead/);
    expect(phoneWords().map((w) => [w.text, w.chatId])).toEqual([['Go ahead', chat.id]]);
    expect(phoneWords()[0].about).toMatch(/^a reply to a message of /);

    expect(store.remove(chat.id, () => [])).toEqual({ success: true });
    launched.length = 0;
    expect((await reply(id, { text: 'Still there?' })).status).toBe(200);
    expect(launched.map((l) => l.id)).toEqual(['lead']);
  });

  it('3. to a question: taken as its answer, never typed as a message; one Tars does not keep is 404', async () => {
    const id = kept({ text: 'Which tag?', kind: 'question', ref: `question:${randomUUID()}` });
    const r = await reply(id, { text: 'v2.1.0' });
    expect(r.status).toBe(404);
    expect(launched).toEqual([]);
    expect(phoneWords()).toEqual([]);
  });

  it('4. to a word from Tars: 409, it reaches nobody, nothing typed', async () => {
    const id = kept({ text: 'Passed to lead.', kind: 'report', ref: `notice:${randomUUID()}` });
    const r = await reply(id, { text: 'Thanks' });
    expect(r).toMatchObject({ status: 409, body: { error: expect.stringMatching(/word from Tars/) } });
    expect(launched).toEqual([]);
    expect(phoneWords()).toEqual([]);
  });

  it('5. an id the inbox does not list is 404; an item kept before Tars kept where a reply goes is 409', async () => {
    expect((await reply(randomUUID(), { text: 'Hello' })).status).toBe(404);
    const old = kept({ text: 'Old report.', kind: 'report', ref: 'report:old' }, Date.now() - 31 * 24 * 3_600_000);
    expect((await reply(old, { text: 'Hello' })).status).toBe(404);
    const ahead = kept({ text: 'Ahead.', kind: 'report', ref: 'report:ahead' }, Date.now() + 3_600_000);
    expect((await reply(ahead, { text: 'Hello' })).status).toBe(404);
    // Written as 2.0.6 kept it: no ref.
    fs.writeFileSync(INBOX(), JSON.stringify([{ id: 'before', at: new Date(Date.now() - 1_000).toISOString(), kind: 'report', from: { kind: 'tars' }, text: 'Before.' }]));
    expect(await reply('before', { text: 'Hello' })).toMatchObject({ status: 409 });
    expect(launched).toEqual([]);
    expect(phoneWords()).toEqual([]);
  });

  it('6. where a reply goes is kept by Tars and read by nobody: no ref, path or chat id in the list', async () => {
    const chat = await create('Release');
    kept({ text: 'Tagged.', kind: 'report', ref: 'message:m-secret', chatId: chat.id });
    const listed = JSON.stringify(ownerInbox());
    expect(listed).not.toContain('m-secret');
    expect(listed).not.toContain(project);
    expect(listed).not.toContain(chat.id);
    expect(Object.keys(ownerInbox()[0]).sort()).toEqual(['at', 'from', 'id', 'kind', 'project', 'text']);
  });

  it('7. refuses a body past what it may say: 400, nothing typed, nothing recorded; at the cap, whole', async () => {
    const id = kept({ text: 'Release 2.1.0 is cut.', kind: 'report', ref: 'report:r7' });
    for (const body of [undefined, null, 'hi', [], {}, { text: 7 }, { text: '' }, { text: ` ${ZW} \n ` }, { text: 'x'.repeat(4_097) }]) {
      expect((await reply(id, body)).status, JSON.stringify(body)?.slice(0, 30)).toBe(400);
    }
    expect(launched).toEqual([]);
    expect(phoneWords()).toEqual([]);
    expect((await reply(id, { text: 'y'.repeat(4_096) })).status).toBe(200);
    expect(launched[0].prompt).toContain('y'.repeat(4_096));
  });

  it('8. (S13) to a Sentry go-ahead: its answer, the first one winning; neither word is 400; no triage, 503', async () => {
    const issueId = '4001';
    const id = kept({ text: 'Sentry, a new error in Tars: TARS-1, 3 events.', kind: 'sentry', ref: `sentry:${issueId}` });
    const goAheadFile = path.join(dir, 'sentry-go-aheads.json');
    // No triage running yet (this file's first registration is below): nothing decides it.
    expect((await reply(id, { text: 'oui' })).status).toBe(503);

    fs.writeFileSync(goAheadFile, JSON.stringify({
      version: 1,
      issues: { [issueId]: { task: 't_1', name: 'TARS-1', project, request: 'Sentry, a new error in Tars: TARS-1.', state: 'asking', askedAt: 1 } },
    }));
    const notes: string[] = [];
    const sent: unknown[] = [];
    listenForGoAheads({
      settings: () => ({ sentryAuthToken: 't', sentryTriageProject: project, errorReportsEnabled: true }),
      hermes: () => null,
      tell: async (_p, message) => { notes.push(message); return 'typed'; },
      relay: { enabled: () => true, send: async (m) => { sent.push(m); return { state: 'sent', messageId: '1' }; }, wasSent: () => false, onReply: () => undefined, tellUser: async () => ({ state: 'sent', messageId: '2' }) },
      goAheadFile,
    });

    expect((await reply(id, { text: 'peut-être' })).status).toBe(400);
    expect(sent).toEqual([]);
    expect(notes).toEqual([]);

    expect(await reply(id, { text: 'Oui.' })).toMatchObject({ status: 200, body: { state: 'released' } });
    expect(notes).toHaveLength(1);
    expect(await reply(id, { text: 'non' })).toMatchObject({ status: 409, body: { state: 'released' } });
    expect(notes).toHaveLength(1);
    expect(launched).toEqual([]);
  });

  it("9. (the Audit's M1) without the right to answer, no question answered and no go-ahead decided: 403 in the verifier's words; a report and a message need only the right to write", async () => {
    const question = randomUUID();
    const asked = Date.now() - 60_000;
    // An open question, as ask_user keeps it.
    fs.writeFileSync(QUESTIONS(), JSON.stringify([{
      id: question, agentId: 'lead', agentName: 'lead', projectPath: project, question: 'Which tag?', askedAt: asked, expiresAt: asked + 3_600_000, state: 'open',
    }]));
    const toQuestion = kept({ text: 'Which tag?', kind: 'question', ref: `question:${question}` });
    const goAheadFile = path.join(dir, 'sentry-go-aheads.json');
    const goAheads = JSON.stringify({
      version: 1,
      issues: { 4002: { task: 't_2', name: 'TARS-2', project, request: 'Sentry, a new error in Tars: TARS-2.', state: 'asking', askedAt: 1 } },
    });
    fs.writeFileSync(goAheadFile, goAheads);
    const notes: string[] = [];
    listenForGoAheads({
      settings: () => ({ sentryAuthToken: 't', sentryTriageProject: project, errorReportsEnabled: true }),
      hermes: () => null,
      tell: async (_p, message) => { notes.push(message); return 'typed'; },
      goAheadFile,
    });
    const toGoAhead = kept({ text: 'Sentry, a new error in Tars: TARS-2, 2 events.', kind: 'sentry', ref: 'sentry:4002' });

    for (const [id, text] of [[toQuestion, 'v2.1.0'], [toGoAhead, 'oui']]) {
      expect(await reply(id, { text }, WRITE), text).toEqual({ status: 403, body: { error: 'This phone was not paired with that right.' } });
    }
    expect(JSON.parse(fs.readFileSync(QUESTIONS(), 'utf8'))).toEqual([expect.objectContaining({ id: question, state: 'open' })]);
    expect(fs.readFileSync(goAheadFile, 'utf8')).toBe(goAheads);
    expect(notes).toEqual([]);
    expect(launched).toEqual([]);
    expect(phoneWords()).toEqual([]);

    // A reply to Tars's report, and to a message a chat sent: the right to write is enough.
    const report = kept({ text: 'Release 2.1.0 is cut.', kind: 'report', ref: 'report:r9' });
    expect(await reply(report, { text: 'Ship it' }, WRITE)).toEqual({ status: 200, body: { state: 'started' } });
    const chat = await create('Release');
    put('runner', { role: 'worker', kind: 'chat', chatId: chat.id, teamOrchestratorId: 'lead', status: 'asleep' });
    store.setRunner(chat.id, 'runner');
    const message = kept({ text: 'Tagged v2.1.0.', kind: 'report', ref: 'message:m9', chatId: chat.id, from: { agentId: 'runner', name: 'runner' } });
    expect(await reply(message, { text: 'Go ahead' }, WRITE)).toEqual({ status: 200, body: { state: 'started' } });
    expect(launched.map((l) => l.id)).toEqual(['lead', 'runner']);

    // With the right to answer, the same go-ahead is decided.
    expect(await reply(toGoAhead, { text: 'oui' })).toMatchObject({ status: 200, body: { state: 'released' } });
    expect(notes).toHaveLength(1);
  });

  it("10. (the Audit's S1) to a message whose chat moved to another project: the item's project's inbox chat, nothing to the moved chat", async () => {
    // The other project, with its own orchestrator, and the chat as the move left it: in that project, its runner
    // asleep, still under the id the item kept.
    const other = path.join(dir, 'atlas');
    fs.mkdirSync(other);
    put('lead-b', { role: 'orchestrator', projectPath: other });
    const moved = (await handlers.get('chat:create')!({}, { projectPath: other, title: 'Release' })) as { id: string; projectPath: string };
    expect(moved.projectPath).toBe(other);
    put('runner-b', { role: 'worker', kind: 'chat', chatId: moved.id, teamOrchestratorId: 'lead-b', projectPath: other, status: 'asleep' });
    store.setRunner(moved.id, 'runner-b');
    const id = kept({ text: 'Tagged v2.1.0.', kind: 'report', ref: 'message:m10', chatId: moved.id, from: { agentId: 'runner-b', name: 'runner-b' } });

    expect(await reply(id, { text: 'Go ahead' })).toEqual({ status: 200, body: { state: 'started' } });
    expect(launched.map((l) => l.id)).toEqual(['lead']);
    expect(launched[0].prompt).toMatch(/Reply to your message of [^\n]+:\nGo ahead/);
    expect(phoneWords().map((w) => [w.text, w.chatId])).toEqual([['Go ahead', main().id]]);
  });
});
