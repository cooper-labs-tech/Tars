import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues, removeHome, stepShot, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * An agent woken on a conversation another Claude account started (the six tasks of 08/12 that never ran).
 *
 * Claude Code 2.1.339, asked to `--resume` a session whose transcript's last `session-owner` is not the account
 * signed in, runs the SessionStart hooks and then stops on a picker, measured on 08/12 in a terminal:
 *   This session belongs to another account / Started as <old> / Logged in as <new>
 *   > Exit Claude Code / Change login / Copy to <new> and continue / Continue, and don't ask again for <old> -> <new>
 *   Enter to confirm . Esc to exit
 * It ignores typed text, Esc and SIGTERM; Enter on its first line, the one selected, exits. "Copy to ... and continue"
 * opens a consent screen (Go Back selected, then Continue), and Continue copies the conversation to the signed-in
 * account under a new session id, runs SessionStart for it, and then runs the prompt given on the command line.
 *
 * How it failed on 2.0.6, and how this fails on it: Tars took the registered session for a CLI coming up, the task on
 * the command line never ran, the delivery check waited for an idle prompt that never came, and the requester was told
 * after 15 minutes that the CLI never took the message.
 *
 * What it must do:
 * - worker: its conversation was started on Tars's own second account (the owner signed account 1 in to another
 *   account since). Tars answers the picker with Claude Code's copy, checking on the screen which line is selected
 *   before each Enter: the message runs in the copy, which the signed-in account owns, and the original is untouched.
 *   Nothing is ever typed into the picker, and Enter never lands on Exit, Change login, "don't ask again" or Go Back.
 * - stranger: its conversation was started on an account Tars does not have. Tars does not answer for it: it ends that
 *   CLI and starts the agent on a new conversation that opens with a note from Tars (who it is, its last answer), then
 *   the message. Nothing is typed into the picker, and the old conversation is left as it was.
 *   Its session is registered by the state mod first, as in every claude Tars starts at 2.1.289 or newer, so the shell
 *   hook's SessionStart, the one post that names the CLI's pid, is set aside: the CLI on the picker must still be ended
 *   by that pid, before the terminal's hangup (#862, the Audit's M1). On the PR's 534ab81f21 the pid was lost, and the
 *   CLI got the hangup first and was left to the terminal tree's kill, which a loaded machine can miss.
 * Both keep a record the window reads (accountPicker), and a line in their terminal.
 *
 * The CLIs are stand-ins named `claude` that run Tars's own hook scripts and draw the picker as measured.
 */

type Agent = { id: string; status: string; waitingReason?: string; cliRunning?: boolean; currentSessionId?: string; resumableSessionId?: string; accountPicker?: Record<string, unknown>; output?: string[] };
type Api = { electronAPI: {
  agent: {
    start(p: { id: string; prompt: string }): Promise<unknown>;
    list(): Promise<Agent[]>;
    get(id: string): Promise<Agent>;
    sendInput(p: { id: string; input: string }): Promise<{ success: boolean }>;
  };
} };

const HOOKS = path.resolve('hooks');

const OLD = { accountUuid: '0b5e7a1c-0000-4000-8000-00000000a001', emailAddress: 'old@example.test' };
const NEW = { accountUuid: '0b5e7a1c-0000-4000-8000-00000000b002', emailAddress: 'new@example.test' };
const FOREIGN = { accountUuid: '0b5e7a1c-0000-4000-8000-00000000c003', emailAddress: 'someone-else@example.test' };
const WORKER_SESSION = '5e551011-0000-4000-8000-0000000000a1';
const STRANGER_SESSION = '5e551011-0000-4000-8000-0000000000c3';

const STAND_IN = String.raw`
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawnSync } = require('child_process');
const id = process.env.CLAUDE_AGENT_ID;
const home = process.env.HOME;
const args = process.argv.slice(2);
// The account signed in: the folder Tars started this CLI on, as Claude Code reads it.
const signedIn = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json'), 'utf8')).oauthAccount || {}; } catch { return {}; }
})();
const resumed = args.indexOf('--resume');
const resumeId = resumed === -1 ? null : args[resumed + 1];
let sid = resumeId || crypto.randomUUID();
const dir = path.join(home, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const fileOf = (s) => path.join(dir, s + '.jsonl');
let transcript = fileOf(sid);
if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, '');
const entries = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
const owner = entries(transcript).filter((e) => e.type === 'session-owner').pop();
const record = (file, o) => fs.appendFileSync(path.join(home, file), JSON.stringify({ at: new Date().toISOString(), id, ...o }) + '\n');
const dashes = args.indexOf('--');
const launchPrompt = dashes === -1 ? '' : args.slice(dashes + 1).join(' ');
record('launches.jsonl', { pid: process.pid, sid, resume: resumeId, prompt: launchPrompt, account: signedIn.accountUuid });
// Claude Code hands its hooks its own pid, CLAUDE_PID, which SessionStart sends Tars.
const hook = (name, payload) => spawnSync('/bin/bash', [path.join(HOOKS, name)], {
  input: JSON.stringify({ session_id: sid, cwd: process.cwd(), transcript_path: transcript, ...payload }), env: { ...process.env, CLAUDE_PID: String(process.pid) }, timeout: 20000,
});
const line = (o) => fs.appendFileSync(transcript, JSON.stringify({ sessionId: sid, ...o }) + '\n');
const out = (s) => process.stdout.write(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (route, body) => fetch(process.env.CLAUDE_MGR_API_URL + route, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN, 'X-Tars-Caller-Id': id }, body: JSON.stringify(body),
});

async function turn(prompt) {
  record('prompts.jsonl', { sid, prompt });
  // The lead, told to, sends a message, as send_message does.
  for (const [cue, to, message] of [['TELL-WORKER>>', 'worker', 'MSG>> rebuild the docs'], ['TELL-STRANGER>>', 'stranger', 'MSG>> finish the parser']]) {
    if (id === 'lead' && prompt.includes(cue)) {
      const answer = await api('/api/agents/' + to + '/message', { message });
      record('calls.jsonl', { to, status: answer.status, body: await answer.json() });
    }
  }
  hook('user-prompt-submit.sh', { hook_event_name: 'UserPromptSubmit', prompt });
  line({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: prompt } });
  line({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } });
  await sleep(300);
  hook('on-stop.sh', { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done' });
}

let mode = 'repl';
let selected = 0;
let queue = Promise.resolve();
const oldEmail = owner && owner.email;
const PICKER = ['Exit Claude Code', 'Change login', 'Copy to ' + signedIn.emailAddress + ' and continue', "Continue, and don't ask again for " + oldEmail + ' → ' + signedIn.emailAddress];
const CONSENT = ['Go Back', 'Continue'];
const options = () => (mode === 'consent' ? CONSENT : PICKER);
function draw() {
  out('\x1b[2J\x1b[H');
  if (mode === 'picker') {
    out(' This session belongs to another account\r\n\r\n');
    out(' Started as    ' + oldEmail + '\r\n Logged in as  ' + signedIn.emailAddress + '\r\n\r\n');
  } else {
    out(' Copy this session to ' + signedIn.emailAddress + '?\r\n\r\n');
    out(' Continuing this conversation in a new account shares its history, including\r\n the files that Claude read, with that account.\r\n\r\n');
  }
  options().forEach((o, i) => out((i === selected ? ' ❯ ' : '   ') + o + '\r\n'));
  out('\r\n Enter to confirm · ' + (mode === 'picker' ? 'Esc to exit' : 'Esc to cancel') + '\r\n');
}
function repl() {
  mode = 'repl';
  out('SCREEN-OF-' + id + ' session ' + sid + '\r\n> ');
  if (launchPrompt.trim()) queue = queue.then(() => turn(launchPrompt));
}
function confirm() {
  const choice = options()[selected];
  if (mode === 'picker') {
    if (choice === 'Exit Claude Code') { out('\r\nResume this session with:\r\nclaude --resume ' + sid + '\r\n'); process.exit(0); }
    if (choice === 'Change login') process.exit(0);
    if (choice.startsWith('Copy to')) { mode = 'consent'; selected = 0; draw(); return; }
    // "don't ask again": the same session, its owner moved.
    line({ type: 'session-owner', accountUuid: signedIn.accountUuid, email: signedIn.emailAddress });
    repl();
    return;
  }
  if (choice === 'Go Back') { mode = 'picker'; selected = 0; draw(); return; }
  // Continue: the conversation copied to the signed-in account under a new id, the original left as it was.
  const copied = crypto.randomUUID();
  const kept = entries(transcript).filter((e) => e.type === 'user' || e.type === 'assistant');
  sid = copied;
  transcript = fileOf(copied);
  fs.writeFileSync(transcript, '');
  line({ type: 'session-owner', accountUuid: signedIn.accountUuid, email: signedIn.emailAddress });
  line({ type: 'derived-from', from: resumeId });
  for (const e of kept) line({ ...e, sessionId: copied });
  record('copies.jsonl', { from: resumeId, to: copied });
  out('\x1b[2J\x1b[H∷ Copied to ' + signedIn.emailAddress + '. The original stays with ' + oldEmail + '\r\n');
  hook('session-start.sh', { hook_event_name: 'SessionStart', source: 'resume' });
  repl();
}

// Raw before the session registers, which is when Tars may start typing.
process.stdin.setRawMode(true);
// The state mod's registration, as Tars's mod posts it from inside every claude at 2.1.289 or newer, 2.1.339 included
// (mods/tars-state/hooks/register.ts report): marked via 'mod', and naming no pid. The stranger's resumed CLI posts it
// before its shell hook, so Tars sets aside the shell hook's SessionStart, the one post that names the CLI's pid
// (#862, the Audit's M1). Posted by a child node, so the token stays out of any command line.
if (id === 'stranger' && resumeId) {
  spawnSync(process.execPath, ['-e', "let b='';process.stdin.on('data',(d)=>{b+=d;}).on('end',()=>fetch(process.env.CLAUDE_MGR_API_URL+'/api/hooks/status',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.CLAUDE_MGR_API_TOKEN},body:b}).then((r)=>process.exit(r.ok?0:1),()=>process.exit(2)));"], {
    input: JSON.stringify({ agent_id: id, session_id: sid, status: 'idle', source: 'resume', via: 'mod' }), timeout: 15000,
  });
}
hook('session-start.sh', { hook_event_name: 'SessionStart', source: resumeId ? 'resume' : 'startup' });
if (resumeId && owner && owner.accountUuid !== signedIn.accountUuid) {
  mode = 'picker';
  draw();
} else {
  if (!owner || owner.accountUuid !== signedIn.accountUuid) line({ type: 'session-owner', accountUuid: signedIn.accountUuid, email: signedIn.emailAddress });
  repl();
}
// As measured: a picker that ignores SIGTERM (and here the hangup too) ends only on SIGKILL.
for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, () => { if (mode === 'repl') process.exit(0); record('picker-keys.jsonl', { sid, mode, key: signal }); });

let buffer = '';
let pasting = false;
process.stdin.on('data', (data) => {
  const text = data.toString();
  if (mode !== 'repl') {
    // Arrows move, Enter confirms the line selected; anything else is ignored, as Claude Code's picker does.
    for (const key of text.match(/\x1b\[[0-9;]*[A-Za-z~]|\x1b|\r|[^\x1b\r]+/g) || []) {
      const name = key === '\x1b[A' ? 'Up' : key === '\x1b[B' ? 'Down' : key === '\r' ? 'Enter' : 'other';
      record('picker-keys.jsonl', { sid, mode, key: name, selected: options()[selected], ...(name === 'other' ? { text: key.slice(0, 60) } : {}) });
      if (name === 'Up') { selected = Math.max(0, selected - 1); draw(); }
      else if (name === 'Down') { selected = Math.min(options().length - 1, selected + 1); draw(); }
      else if (name === 'Enter') confirm();
      if (mode === 'repl') return;
    }
    return;
  }
  for (const piece of text.split(/(\x1b\[20[01]~)/)) {
    if (piece === '\x1b[200~') { pasting = true; continue; }
    if (piece === '\x1b[201~') { pasting = false; continue; }
    for (const ch of piece) {
      if (ch === '\r' && !pasting) {
        const typed = buffer;
        buffer = '';
        if (typed.trim()) queue = queue.then(() => turn(typed));
      } else buffer += ch;
    }
  }
});
process.stdin.resume();
`;

const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const owners = (file: string) => lines(file).filter((e) => e.type === 'session-owner').map((e) => e.accountUuid);
const alive = (pid: number) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !String(execFileSync('ps', ['-o', 'stat=', '-p', String(pid)])).trim().startsWith('Z'); } catch { return false; }
};

test.skip(process.platform === 'win32', 'the stand-in runs Tars\'s shell hooks with /bin/bash, as agent-sleep.spec.ts does; the screen reading and the answer are covered on every system by __tests__/electron/core/account-picker.test.ts');

test('an agent woken on a conversation another account started: Tars copies it to the signed-in account, or starts over with a note', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-account-picker-'));
  const project = path.join(home, 'projects', 'demo');
  const dir = path.join(home, '.tars');
  const bin = path.join(home, 'bin');
  const second = path.join(home, '.claude-accounts', 'acct-0a0b0c');
  for (const d of [project, dir, bin, second, path.join(home, '.tars-private')]) fs.mkdirSync(d, { recursive: true });
  const cli = writeNodeCli(path.join(bin, 'claude'), `const HOOKS = ${JSON.stringify(HOOKS)};\n${STAND_IN}`);

  // Account 1 is signed in to the new account; Tars's second account is still the old one (as on 08/12).
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: NEW, hasCompletedOnboarding: true }));
  fs.writeFileSync(path.join(second, '.claude.json'), JSON.stringify({ oauthAccount: OLD, hasCompletedOnboarding: true }));
  fs.writeFileSync(path.join(home, '.tars-private', 'claude-accounts.json'), JSON.stringify({
    enabled: false, accounts: [{ id: 'default', label: 'Account 1', enabled: true }, { id: 'acct-0a0b0c', label: 'Account 2', enabled: true }],
  }));

  // The two conversations, where Claude Code keeps them, each owned by the account that started it.
  const transcripts = path.join(home, '.claude', 'projects', fs.realpathSync(project).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(transcripts, { recursive: true });
  const seed = (sessionId: string, account: { accountUuid: string; emailAddress: string }, answer: string) => {
    const file = path.join(transcripts, `${sessionId}.jsonl`);
    fs.writeFileSync(file, [
      { type: 'session-owner', accountUuid: account.accountUuid, organizationUuid: 'org-x', email: account.emailAddress },
      { type: 'user', sessionId, timestamp: '2026-12-08T09:00:00.000Z', message: { role: 'user', content: 'start the work' } },
      { type: 'assistant', sessionId, timestamp: '2026-12-08T09:05:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: answer }] } },
    ].map((e) => JSON.stringify(e)).join('\n') + '\n');
    return file;
  };
  const workerFile = seed(WORKER_SESSION, OLD, 'LAST-ANSWER>> the docs are half rebuilt');
  const strangerFile = seed(STRANGER_SESSION, FOREIGN, 'LAST-ANSWER>> the parser is half done');
  const before = { worker: fs.readFileSync(workerFile, 'utf8'), stranger: fs.readFileSync(strangerFile, 'utf8') };

  const agent = (id: string, name: string, more: Record<string, unknown> = {}) => ({
    id, name, character: 'robot', provider: 'claude', status: 'idle', role: 'worker', permissionMode: 'normal',
    projectPath: project, skills: [], cliPath: cli, createdAt: '2026-12-08T08:00:00.000Z', lastActivity: '2026-12-08T09:05:00.000Z', ...more,
  });
  const asleep = (sessionId: string) => ({ status: 'asleep', asleepSince: '2026-12-08T09:35:00.000Z', resumableSessionId: sessionId });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    agent('lead', 'Project Lead', { role: 'orchestrator' }),
    agent('worker', 'Docs Worker', asleep(WORKER_SESSION)),
    agent('stranger', 'Parser Worker', asleep(STRANGER_SESSION)),
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const file = (name: string) => path.join(home, name);
  const port = apiPort(31304);

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    const get = (id: string) => page.evaluate((i) => (window as unknown as Api).electronAPI.agent.get(i), id);

    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'lead', prompt: '' }));
    await expect.poll(async () => { const l = await get('lead'); return !!(l.cliRunning && l.currentSessionId); }, { timeout: 60_000 }).toBe(true);
    // The lead sends both a message, as the orchestrator's send_message did on 08/12.
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.sendInput({ id: 'lead', input: 'TELL-WORKER>> wake the docs worker\r' }));
    await expect.poll(() => lines(file('calls.jsonl')).length, { timeout: 30_000 }).toBe(1);
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.sendInput({ id: 'lead', input: 'TELL-STRANGER>> wake the parser worker\r' }));
    await expect.poll(() => lines(file('calls.jsonl')).length, { timeout: 30_000 }).toBe(2);

    /** The message each ran, if it did: watched together for 90 s, so a run where neither does says so for both. */
    const ran = (id: string, words: string) => lines(file('prompts.jsonl')).find((p) => p.id === id && p.prompt.includes(words));
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && !(ran('worker', 'MSG>> rebuild the docs') && ran('stranger', 'MSG>> finish the parser'))) {
      await new Promise((r) => setTimeout(r, 500));
    }
    const workerRan = ran('worker', 'MSG>> rebuild the docs');
    const strangerRan = ran('stranger', 'MSG>> finish the parser');
    const [worker, stranger] = [await get('worker'), await get('stranger')];
    const keys = lines(file('picker-keys.jsonl'));
    const launches = lines(file('launches.jsonl'));
    const copies = lines(file('copies.jsonl'));
    // Tars's line goes into the kept output, which the Logs page reads (as the hooks' "Refused a session" does):
    // agent.get gives a live terminal's screen instead.
    const kept = await app.evaluate((_e, { dist }) => {
      const { agents } = process.mainModule!.require(`${dist}/core/agent-manager.js`);
      return Object.fromEntries(['worker', 'stranger'].map((id) => [id, (agents.get(id)?.output ?? []).join('')]));
    }, { dist: path.resolve('electron', 'dist') }) as Record<string, string>;
    await stepShot(page, 'agents-after-the-picker');
    const values = {
      calls: lines(file('calls.jsonl')),
      launches: launches.filter((l) => l.id !== 'lead'),
      copies,
      keys,
      workerRan: workerRan ?? null,
      strangerRan: strangerRan ?? null,
      worker: { status: worker.status, resumableSessionId: worker.resumableSessionId, accountPicker: worker.accountPicker ?? null },
      stranger: { status: stranger.status, resumableSessionId: stranger.resumableSessionId, accountPicker: stranger.accountPicker ?? null },
      workerTarsLine: kept.worker.split(/\r?\n/).filter((l) => l.includes('[Tars]')).slice(-3),
      strangerTarsLine: kept.stranger.split(/\r?\n/).filter((l) => l.includes('[Tars]')).slice(-3),
      // The signals the stranger's first CLI, on the picker, caught and ignored: a hangup means it was not ended by its pid.
      strangerHangups: keys.filter((k) => k.id === 'stranger' && k.sid === STRANGER_SESSION && ['SIGTERM', 'SIGHUP'].includes(k.key)),
    };
    recordValues(values);

    // ── worker: continued in Claude Code's copy, on the signed-in account ──
    expect(workerRan, 'the worker never ran the message: its CLI sat on the account picker').toBeTruthy();
    expect(copies.filter((c) => c.id === 'worker')).toEqual([expect.objectContaining({ from: WORKER_SESSION, to: workerRan.sid })]);
    expect(owners(path.join(transcripts, `${workerRan.sid}.jsonl`))).toEqual([NEW.accountUuid]);
    expect(fs.readFileSync(path.join(transcripts, `${workerRan.sid}.jsonl`), 'utf8'), 'the copy carries the conversation').toContain('LAST-ANSWER>> the docs are half rebuilt');
    expect(fs.readFileSync(workerFile, 'utf8'), 'the original stays with the account that started it').toBe(before.worker);
    expect(worker.resumableSessionId, 'its next resume is the copy').toBe(workerRan.sid);
    const workerKeys = keys.filter((k) => k.id === 'worker');
    expect(workerKeys.filter((k) => k.key === 'other'), 'nothing typed into the picker').toEqual([]);
    expect(workerKeys.filter((k) => k.key === 'Enter').map((k) => `${k.mode}: ${k.selected}`)).toEqual([
      `picker: Copy to ${NEW.emailAddress} and continue`,
      'consent: Continue',
    ]);
    expect(worker.accountPicker).toMatchObject({ outcome: 'copied', from: 'Account 2', session: WORKER_SESSION, copy: workerRan.sid });
    expect(worker.waitingReason, 'no longer shown waiting on the picker').not.toBe('account');
    expect(values.workerTarsLine.join('\n')).toMatch(/another Claude account/);

    // ── stranger: a new conversation, opening with Tars's note ──
    expect(strangerRan, 'the stranger never ran the message: its CLI sat on the account picker').toBeTruthy();
    const strangerLaunches = launches.filter((l) => l.id === 'stranger');
    expect(strangerLaunches.map((l) => l.resume)).toEqual([STRANGER_SESSION, null]);
    expect(strangerRan.sid).toBe(strangerLaunches[1].sid);
    expect(strangerRan.prompt, 'the note says who it is').toContain('Parser Worker');
    expect(strangerRan.prompt, 'and what it last answered').toContain('LAST-ANSWER>> the parser is half done');
    expect(strangerRan.prompt.indexOf('LAST-ANSWER>>'), 'the note comes before the message').toBeLessThan(strangerRan.prompt.indexOf('MSG>> finish the parser'));
    expect(keys.filter((k) => k.id === 'stranger' && !['SIGTERM', 'SIGHUP'].includes(k.key)), 'nothing typed into its picker, no key pressed').toEqual([]);
    await expect.poll(() => alive(strangerLaunches[0].pid), { timeout: 15_000, message: 'the CLI left on the picker, which ignores SIGTERM and the hangup, is ended' }).toBe(false);
    expect(values.strangerHangups, 'the CLI on the picker, its session the mod\'s, ended by its pid before any hangup reached it').toEqual([]);
    expect(copies.filter((c) => c.id === 'stranger'), 'no copy to an account it was not started on').toEqual([]);
    expect(fs.readFileSync(strangerFile, 'utf8'), 'its old conversation is left as it was').toBe(before.stranger);
    expect(stranger.accountPicker).toMatchObject({ outcome: 'new-conversation', session: STRANGER_SESSION });
    expect(values.strangerTarsLine.join('\n')).toMatch(/another Claude account/);
  } finally {
    // A stand-in left on its picker ignores the hangup: ended here by its pid, its command line checked, whatever failed.
    for (const { pid } of lines(file('launches.jsonl'))) {
      try {
        if (alive(pid) && String(execFileSync('ps', ['-o', 'command=', '-p', String(pid)])).includes(home)) process.kill(pid, 'SIGKILL');
      } catch { /* gone */ }
    }
    await app.close().catch(() => { /* gone */ });
    await removeHome(home).catch(() => { /* kept for a look */ });
  }
});
