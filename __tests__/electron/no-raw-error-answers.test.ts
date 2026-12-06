import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rawErrorUses, scanTree } from '../../scripts/raw-error-flow.mjs';

/**
 * No error's own text leaves main: main answers through electron/utils/answer-error.ts, which logs the error and
 * answers Tars's sentence. The rule is a flow (scripts/raw-error-flow.mjs): an error, or a child's stderr, or anything made from one, may reach only
 * console.*, answerError, errorCode, reportHandledError, an instanceof or a comparison, or a rethrow of the same value.
 * The uses not migrated yet are in no-raw-error-answers.allow.json, keyed by file and line text, with their count.
 *
 * How it fails, written before the scanner:
 * 1. A new use leaves main at a place the list does not hold: the window, the API or Telegram shows a path, a code or
 *    a file's start again.
 * 2. A use is migrated and the list keeps it: the list never shrinks, and a new use later takes its place unseen.
 *    Every count is exact, and an entry that matches nothing fails.
 * 3. It misses a form or a flow:`.message`, `?.message`, `as`, brackets, `String()`, a template,
 *    `toString()`, `+`, `JSON.stringify()`, git's `.stderr`; a catch binding of any name, a `.catch` or an error
 *    listener's parameter (destructured too), `.then`'s rejection handler, the first parameter of a child process's or
 *    an fs callback, whatever their name, a helper's `err`, a node callback's `stderr`, a stream's stderr text; an
 *    alias (`const`, or a `let` assigned in the catch), a stored property, a pushed list, an error's code shown, the
 *    bare error handed to a helper, a concise arrow body, answerError's own sentence holding it (found by a mutant);
 *    the error emitted under an event other than 'error'; a method call whose answer is only tested (a send).
 * 4. A Refusal carries what it must not:an error's text in a hole, or a path of Tars's own (a
 *    `*_FILE`, `*_DIR` or `*_PATH` constant, homedir(), getPath()), or a name made from one.
 * 5. It counts what shows nothing: a log line (and a helper called inside one), answerError, errorCode,
 *    reportHandledError, an instanceof, a code compared, a message tested, a helper (a function called by its name)
 *    whose answer is only tested, a rethrow or a return of the same error (`Object.assign(err, ...)` included), the
 *    error emitted as 'error', a value `.then` hands on, a parameter `e` of any other callback, a `.message` that is
 *    not an error's, a child's stdout read on purpose, a parameter named `error` typed as a code, a Refusal holding
 *    what the person typed, git's reason through gitRefusal (electron/core/chat-slots.ts), which cuts each path to its
 *    last segment and a remote's credentials out. Or, fixed, it lets one through beside them: a branch that shows the
 *    text, an error rebuilt around it.
 * 6. It reads nothing and passes:a folder moved, a file it cannot parse. It counts the files it
 *    reads, and fails loudly. It reads all of electron/ but the boundaries that are there to take an error whole:
 *    electron/utils/answer-error.ts, electron/core/ipc-handle.ts and electron/services/error-reports/ (which strips
 *    the words itself).
 * 7. A handler registered straight with ipcMain.handle: what it throws reaches the window as the error's own text.
 *    Each goes through handle() (electron/core/ipc-handle.ts), which answers Tars's sentence; a direct registration is
 *    a use, named by its channel. Or the uses inside a handle() lose their channel's name. Or, written before the
 *    rule that reads them, a registration through another name for ipcMain goes unseen: an alias (`const ipc =
 *    ipcMain`), ipcMain imported or destructured under another name, `electron.ipcMain`. Or, over-read, another
 *    object's `handle`, or an alias's listener (`on`, which answers nothing), is counted.
 * 8. Written before the code: a file's failure said through describeSecretFileError (electron/utils/secret-file.ts),
 *    which answers Tars's words (errorCode, because) and never the error's code or text, is still counted: the
 *    chats.json answers that say why stay listed, and the list never empties.
 * 9. Written before the code: an allowed helper's own body, in its own file, is where an error becomes Tars's words,
 *    and is counted there: gitRefusal's last line (electron/core/chat-slots.ts) stays listed, and the list never
 *    empties. Or, over-read, a function of the same name in another file is let through with it.
 * 10. Written before the code: NoTerminalLeft's sentence (the terminals in use, the limit, how to free one: Tars's
 *    own count, nothing of an error's text) is counted where it is handed on, through markNoTerminal and
 *    noTerminalAnswer (electron/core/no-terminal.ts) and apiAnswerForError (electron/core/pty-pool.ts), at each call
 *    and in their bodies. Each answers any other error with nothing of it (false, undefined, 'Internal server
 *    error'), as no-terminal.test.ts and pty-pool.test.ts show. Or, over-read, a function of one of their names in
 *    another file is let through.
 * 11. Written before the code: the one reviewed exception, a codex turn's error in the model API's own words (a rate
 *    limit, a model the account cannot use), which is why the turn ended and what the person must read
 *    (services/codex-sessions.ts). It comes from codex's session log, not from an error of Tars's, and is counted
 *    there: its two lines stay listed, and the list never empties. It goes through as a named helper with its home
 *    file, and the guard's header says why. Or, over-read, the same body under that name in another file is let
 *    through, or a name as common as `errorText` is let through at every call in every file.
 *
 * Known limits, each planted and pinned as missed, so that closing one shows: an allSettled result's `.reason`
 * (Tars's own results name a field `reason` too), and a child's stdout read on a failure path (`if (r.status !== 0)
 * throw ... r.stdout`), which needs the branch's sense; a success path's stdout is data. And ipcMain handed to a
 * function as an argument (`function register(ipc) { ipc.handle(...) } register(ipcMain)`): reading the parameter as
 * ipcMain needs the call followed into the function. The one function in the tree that takes it,
 * timeIpcHandlers (electron/services/health/monitor.ts), wraps the listener handle() already answered.
 */

const ROOT = join(__dirname, '..', '..');
const ALLOW_FILE = join(__dirname, 'no-raw-error-answers.allow.json');
const key = (use: { file: string; text: string }) => `${use.file} | ${use.text}`;

describe('no error\'s own text leaves main', () => {
  it('1, 2, 6. the uses on the tree are exactly the ones listed, which may only shrink', () => {
    const allowed: Record<string, number> = JSON.parse(readFileSync(ALLOW_FILE, 'utf-8'));
    const { uses, files } = scanTree(ROOT, ['electron']);
    expect(files, 'the main process files read').toBeGreaterThanOrEqual(300);
    const counts: Record<string, number> = {};
    for (const use of uses) counts[key(use)] = (counts[key(use)] ?? 0) + 1;
    const added = Object.entries(counts).filter(([k, n]) => n > (allowed[k] ?? 0)).map(([k, n]) => `${k}: ${n} (listed ${allowed[k] ?? 0})`);
    expect(added, `an error's text leaves main outside answerError (electron/utils/answer-error.ts):\n${added.join('\n')}`).toEqual([]);
    const stale = Object.entries(allowed).filter(([k, n]) => (counts[k] ?? 0) < n).map(([k, n]) => `${k}: listed ${n}, found ${counts[k] ?? 0}`);
    expect(stale, `migrated uses still listed: lower or remove them in ${ALLOW_FILE}:\n${stale.join('\n')}`).toEqual([]);
  });

  it('6. a folder it cannot find, or a file it cannot parse, fails loudly', () => {
    expect(() => scanTree(ROOT, ['electron/no-such-folder'])).toThrow();
    expect(() => rawErrorUses("ipcMain.handle('z', async () => { return { error: String(err) ", 'broken.ts')).toThrow(/could not be parsed/);
  });

  const CATCH = (body: string) => `handle('x:a', async () => { try { await f(); } catch (err) { ${body} } });`;
  const COUNTED: Array<[string, string]> = [
    ['err.message answered', CATCH("return { error: err instanceof Error ? err.message : 'no' };")],
    ['err?.message', CATCH('return { error: (err as Error | undefined)?.message };')],
    ['(e as Error).message sent', "ipcMain.on('x:a', () => { try { f(); } catch (e) { send({ error: (e as Error).message }); } });"],
    ['err[\'message\']', CATCH("return { error: (err as Record<string, string>)['message'] };")],
    ['String(err)', CATCH('return { success: false, error: String(err) };')],
    ['a template thrown', CATCH('throw new Error(`could not go (${err})`);')],
    ['toString()', CATCH('return { error: (err as Error).toString() };')],
    ['a concatenation', CATCH("return { error: 'Failed: ' + err };")],
    ['JSON.stringify(err)', CATCH('return { error: JSON.stringify(err) };')],
    ['git\'s stderr', CATCH("return { error: String((err as { stderr?: unknown }).stderr ?? '') };")],
    ['a catch binding of any name', "handle('x:a', async () => { try { await f(); } catch (failure) { return { error: (failure as Error).message }; } });"],
    ['a .catch parameter', "handle('x:a', async () => { f().catch((problem) => send({ kind: 'done', error: (problem as Error).message })); });"],
    ['an error listener', "handle('x:a', async () => new Promise((resolve) => { req.on('error', (failure: Error) => resolve({ success: false, error: failure.message })); }));"],
    ['a helper\'s err parameter', 'function failure(err: unknown) { return { success: false, error: err instanceof Error ? err.message : String(err) }; }'],
    ['an arrow helper', 'const refusing = (call: () => void) => { try { call(); } catch (err) { return { error: String(err) }; } };'],
    ['a node callback\'s stderr', "execFile('git', args, (err, stdout, stderr) => { if (err) return done({ error: stderr }); done({ out: stdout }); });"],
    ['a stream\'s stderr text', "let stderr = ''; child.stderr.on('data', (d) => { stderr += d; }); child.on('close', () => reject(new Error(stderr)));"],
    ['a const alias', CATCH("const why = (err as Error).message.split('\\n')[0]; return { error: why };")],
    ['an alias of a child\'s output', "const r = spawnSync(bin, ['status']); const why = (r.stderr || r.stdout).toString().split('\\n')[0]; throw new Error(`The CLI did not answer: ${why}`);"],
    ['a let assigned in the catch', "let problem: string | null = null; try { f(); } catch (err) { problem = (err as Error).message; } if (problem) throw new Error(`${problem} Nothing was moved.`);"],
    ['a stored property', CATCH('state.lastError = (err as Error).message;')],
    ['a pushed list', CATCH('errors.push(`${name}: ${(err as Error).message}`);')],
    ['an error\'s code shown', CATCH('return { error: `not saved (${(err as NodeJS.ErrnoException).code})` };')],
    ['the bare error handed to a helper', CATCH('return failure(err);')],
    ['a concise arrow body', 'const text = f().catch((err) => (err as Error).message);'],
    ['a Refusal with an error\'s text', CATCH('throw new Refusal(`Done, but the folder could not be moved (${err}).`);')],
    ['a Refusal holding a path of Tars\'s own', 'if (!list) throw new Refusal(`${PROJECTS_FILE} holds no list.`);'],
    ['a Refusal holding the home folder',"throw new Refusal(`Nothing was found in ${path.join(os.homedir(), '.tars')}.`);"],
    ['a branch beside a tested helper', CATCH("return refused(err) ? 'Tars could not do it.' : (err as Error).message;")],
    ['an error\'s text in answerError\'s own sentence', CATCH("return { success: false, ...answerError('x', err, `Tars could not do it (${(err as Error).message}).`) };")],
    ['an error handed up with words of its own', "function explain(err: unknown) { return full ? new NoTerminalLeft() : new Error(`no terminal: ${err}`); }"],
    ['a destructured .catch parameter', 'export const f = () => p().catch(({ message }) => ({ error: message }));'],
    ['a destructured error listener parameter', "req.on('error', ({ message }) => resolve({ success: false, error: message }));"],
    ['a method call whose answer is only tested, sending the text out', CATCH("if (!win.webContents.send('fail', (err as Error).message)) return null; return null;")],
    ['the error emitted under an event other than error', CATCH("bus.emit('failed', err); return null;")],
    ['a child process callback\'s first parameter, whatever its name', 'execFile(bin, args, (e, stdout) => resolve(e ? { error: e.message } : { out: stdout }));'],
    ['an fs callback\'s first parameter, whatever its name', 'fs.readFile(file, (problem) => { if (problem) send(problem.message); });'],
    ['.then\'s rejection handler, whatever its name', 'export const k = () => p().then(() => ({ ok: true }), (e) => ({ error: e.message }));'],
    ['a Refusal holding an alias of a path of Tars\'s own', "const file = path.join(DATA_DIR, 'x.json'); throw new Refusal(`${file} is not a list.`);"],
    // 7. Another name for ipcMain.
    ['a handler registered through an alias of ipcMain', "const ipc = ipcMain; ipc.handle('x:alias', async () => load());"],
    ['a handler registered through electron.ipcMain', "electron.ipcMain.handle('x:dotted', async () => load());"],
    ['a handler registered through ipcMain imported under another name', "import { ipcMain as main } from 'electron'; main.handleOnce('x:renamed', async () => load());"],
    ['a handler registered through ipcMain destructured under another name', "const { ipcMain: bus } = require('electron'); bus.handle('x:destructured', async () => load());"],
    // Last: the channel case below reads it by its place.
    ['a handler registered straight with ipcMain.handle', "ipcMain.handle('x:direct', async (_event, id: string) => load(id));"],
  ];
  it.each(COUNTED)('3, 4. it counts %s, once', (_name, text) => {
    expect(rawErrorUses(text, 'planted.ts').map(use => use.text)).toHaveLength(1);
  });

  it('1, 7. it names the channel or the function a use sits in', () => {
    expect(rawErrorUses(COUNTED[0][1], 'planted.ts').map(use => use.where)).toEqual(['x:a']);
    expect(rawErrorUses(COUNTED[13][1], 'planted.ts').map(use => use.where)).toEqual(['fn:failure']);
    expect(rawErrorUses(COUNTED[COUNTED.length - 1][1], 'planted.ts').map(use => use.where)).toEqual(['x:direct']);
  });

  it('7. a registration through another name for ipcMain is named by its channel', () => {
    const named = COUNTED.filter(([name]) => name.includes('another name') || name.includes('alias of ipcMain') || name.includes('electron.ipcMain'));
    expect(named.flatMap(([, text]) => rawErrorUses(text, 'planted.ts').map(use => use.where))).toEqual(['x:alias', 'x:dotted', 'x:renamed', 'x:destructured']);
  });

  const CLEAN: Array<[string, string]> = [
    ['log lines', CATCH("console.error('failed:', (err as Error).message); console.warn(`[y] ${String(err)}`); return { error: 'Tars could not do it.' };")],
    ['answerError, errorCode and reportHandledError', CATCH("reportHandledError(err as Error); if (errorCode(err) === 'offline') return null; return { success: false, ...answerError('y', err, 'Tars could not do it.') };")],
    ['an instanceof, a code compared, a message tested', CATCH("if (err instanceof SyntaxError) return null; if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; if (/EPERM/.test((err as Error).message)) return null; if ((err as Error).message.includes('x')) return null; return { error: 'Tars could not do it.' };")],
    ['a rethrow of the same error', "try { f(); } catch (err) { if (Date.now()) throw err; } new Promise((resolve, reject) => f().catch((err) => reject(err))); g().catch((err) => Promise.reject(err));"],
    ['a .message that is not an error\'s', "handle('y:b', async () => { const result = await f(); return { error: result.message, text: chat.message, line: `${result}` }; });"],
    ['a child\'s stdout read on purpose', "const out = execFileSync('git', ['status']).toString(); export const rows = out.split('\\n');"],
    ['a Refusal holding what the person typed', 'throw new Refusal(`The label ${label} is already taken.`);'],
    ['a catch with no binding', 'try { f(); } catch { return null; }'],
    ['a helper called inside a log line', CATCH('console.error(`[x] could not read it: ${describeSecretFileError(err)}`); console.warn(`[x] ${cliFailureText(err)}`); return null;')],
    ['a helper whose answer is only tested', CATCH("if (code(err) !== 'ENOENT') return undefined; if (!missing(err)) throw err; if (refused(err)) return null; return refused(err) && gone(err) ? 1 : 2;")],
    ['an error parameter typed as a code', "const fail = (error: Exclude<ChatErrorCode, 'write_failed'>): ChatError => ({ error, reason: REASONS[error] });"],
    ['the same error handed up', "function explain(err: unknown) { return full ? new NoTerminalLeft() : err; } const call = () => new Promise((resolve, reject) => execFile('git', [], (err, stdout) => { if (err) reject(Object.assign(err, { stdout })); }));"],
    ['git\'s reason through gitRefusal, which cuts its paths and credentials', CATCH("return { error: `The worktree could not be made: ${gitRefusal(String((err as { stderr?: unknown }).stderr ?? ''))}` };")],
    ['a handler registered through handle(), with or without its own sentence', "handle('x:wrapped', async (_event, id: string) => load(id)); handle('x:own', () => start(), 'Tars could not start it.'); ipcMain.on('x:sent', () => {}); ipcMain.removeHandler('x:wrapped');"],
    ['the error emitted as an error, to the error listeners', CATCH("bus.emit('error', err); return null;")],
    ['a value .then hands on, and a parameter e of any other callback', "p().then((e) => send({ text: e.message })); win.on('close', (e) => e.preventDefault()); items.forEach((e) => show(e.message));"],
    // Written after the guard read aliases and node callbacks: what those rules must leave alone.
    ['a property, or a parameter, that shares a path alias\'s name', "const file = path.join(DATA_DIR, 'x.json'); throw new Refusal(`${entry.file} is not a list.`); function f(file: string) { throw new Refusal(`${file} is not a list.`); }"],
    ['an fs watcher\'s listener, which gets no error', 'fs.watch(dir, (eventType, name) => send({ eventType, name }));'],
    // 7. Written before the rule that reads another name for ipcMain: what it must leave alone.
    ['another object\'s handle, and an alias\'s listener, which answers nothing', "router.handle('x:other', async () => load()); const ipc = ipcMain; ipc.on('x:listen', (event) => event.reply(load()));"],
  ];
  it.each(CLEAN)('5. it counts nothing for %s', (_name, text) => {
    expect(rawErrorUses(text, 'planted.ts')).toEqual([]);
  });

  // Known limits, each pinned as missed: the day one is closed, its case fails here and moves to COUNTED.
  const MISSED: Array<[string, string]> = [
    ['an allSettled result\'s reason', "async function h() { const rs = await Promise.allSettled(ps); return rs.map(r => r.status === 'rejected' ? { error: String(r.reason) } : { ok: true }); }"],
    ['a child\'s stdout read on a failure path', "const r = spawnSync(bin, ['logout']); if (r.status !== 0) throw new Error(`Claude Code did not log out: ${r.stdout}`);"],
    ['ipcMain handed to a function, which registers through its parameter', "function register(ipc: IpcMain) { ipc.handle('x:param', async () => load()); } register(ipcMain);"],
  ];
  it.each(MISSED)('a known limit, not counted: %s', (_name, text) => {
    expect(rawErrorUses(text, 'planted.ts')).toEqual([]);
  });

  it("8. it counts nothing for a file's failure in words, through describeSecretFileError", () => {
    const planted = [
      CATCH("return { error: 'write_failed', reason: `The chats file could not be written (${describeSecretFileError(err)}): nothing was changed.` };"),
      CATCH("report({ kind: 'unreadable', detail: `chats.json could not be read (${describeSecretFileError(err)})` }); return null;"),
    ];
    for (const text of planted) expect(rawErrorUses(text, 'planted.ts')).toEqual([]);
    // Beside it, the error itself is still counted.
    expect(rawErrorUses(CATCH('return { reason: `(${describeSecretFileError(err)}) ${(err as Error).message}` };'), 'planted.ts')).toHaveLength(1);
  });

  // gitRefusal as electron/core/chat-slots.ts writes it, its cut of each path left out: what the guard reads is the flow.
  const GIT_REFUSAL = "export function gitRefusal(stderr: string, err?: unknown): string { const reasons = stderr.split('\\n').filter(l => /^(error|fatal):/.test(l)); const code = reasons.length ? undefined : errorCode(err); if (code) return because(code); return reasons.length ? reasons.join('; ') : 'git refused it without saying why'; }";

  it("9. it counts nothing in gitRefusal's own body, in its own file", () => {
    expect(rawErrorUses(GIT_REFUSAL, 'electron/core/chat-slots.ts')).toEqual([]);
  });

  it('9. it still counts the same body under the same name in another file', () => {
    expect(rawErrorUses(GIT_REFUSAL, 'electron/services/elsewhere.ts').map(use => use.where)).toEqual(['fn:gitRefusal']);
  });

  // The three helpers as their files write them, and the calls the tree makes.
  const NO_TERMINAL_HELPERS: Array<[string, string]> = [
    ['electron/core/no-terminal.ts', "export function markNoTerminal(agent: AgentStatus, err: unknown, save: () => void): boolean { if (!(err instanceof NoTerminalLeft)) return false; agent.error = err.message; save(); return true; } export function noTerminalAnswer(err: unknown) { return err instanceof NoTerminalLeft ? { success: false, error: err.message, code: err.code } : undefined; }"],
    ['electron/core/pty-pool.ts', "export function apiAnswerForError(err: unknown) { if (err instanceof NoTerminalLeft) return { status: 503, body: { error: err.message, code: err.code } }; return { status: 500, body: { error: 'Internal server error' } }; }"],
  ];
  const NO_TERMINAL_CALLS = [
    CATCH('markNoTerminal(agent, err, saveAgents); throw err;'),
    CATCH('const answer = noTerminalAnswer(err); if (answer) return answer; throw err;'),
    'try { await route(); } catch (error) { const answer = apiAnswerForError(error); sendJson(answer.body, answer.status); }',
  ];

  it("10. it counts nothing for NoTerminalLeft's sentence handed on through its three helpers, at the call and in their bodies", () => {
    for (const text of NO_TERMINAL_CALLS) expect(rawErrorUses(text, 'planted.ts'), text).toEqual([]);
    for (const [file, text] of NO_TERMINAL_HELPERS) expect(rawErrorUses(text, file), file).toEqual([]);
  });

  it("10. it still counts a body of one of their names in another file, and another error's text beside a call", () => {
    expect(NO_TERMINAL_HELPERS.flatMap(([, text]) => rawErrorUses(text, 'electron/services/elsewhere.ts').map(use => use.where)))
      .toEqual(['fn:markNoTerminal', 'fn:noTerminalAnswer', 'fn:apiAnswerForError']);
    expect(rawErrorUses(CATCH('markNoTerminal(agent, err, saveAgents); return { error: (err as Error).message };'), 'planted.ts')).toHaveLength(1);
  });

  /** codex's turn error, as services/codex-sessions.ts reads it from codex's session log. */
  const CODEX_TURN_ERROR = "function codexTurnError(error: unknown): string | null { const raw = typeof error === 'string' ? error : null; if (raw === null) return error ? 'the turn failed' : null; try { const inner = JSON.parse(raw) as { error?: { message?: unknown } }; if (typeof inner?.error?.message === 'string') return inner.error.message; } catch { /* codex's own sentence */ } return raw.trim() || 'the turn failed'; }";

  it("11. it counts nothing in codex's turn error, in its own file, and still counts it in another", () => {
    expect(rawErrorUses(CODEX_TURN_ERROR, 'electron/services/codex-sessions.ts')).toEqual([]);
    expect(rawErrorUses(CODEX_TURN_ERROR, 'electron/services/elsewhere.ts').map(use => use.where)).toEqual(['fn:codexTurnError', 'fn:codexTurnError']);
    // A name as common as errorText is no exception anywhere.
    expect(rawErrorUses(CATCH('return { error: errorText(err) };'), 'planted.ts')).toHaveLength(1);
  });
});
