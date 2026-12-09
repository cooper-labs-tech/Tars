import { describe, it, expect, vi, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Refusal, errorCode, because, answerError, answerStatus, type ErrorCode } from '../../../electron/utils/answer-error';
import { NoTerminalLeft } from '../../../electron/core/pty-pool';

/**
 * What a handler answers when something fails (electron/utils/answer-error.ts): Tars's sentence, never the error's
 * own text, which the window, the API and through them Telegram would repeat.
 *
 * How it fails, written before the helper:
 * 1. The error's own text reaches the answer: a path (so the account's name), an errno code, what a parse error quotes
 *    of the text it read, a command line and its arguments, a host and its port, SQLite's words.
 * 2. A sentence Tars throws on purpose (a Refusal) is worded over, and the user loses "That name is already taken".
 *    Or it loses its code.
 * 3. A Refusal is reported as a fault: error-reports takes what main logs at error level, and a refusal is none.
 * 4. A machine's error is not logged whole: the log must get the error itself, with the sentence and the scope.
 * 5. Something that is not an Error is thrown (a string holding a path, an object, undefined): the helper shows it,
 *    or throws.
 * 6. The code is wrong:a missing program read as a missing file, a fetch that failed for its
 *    network cause read as nothing, or a client that keeps that failure as its `original` (Slack's), a timeout missed or a person's own abort called one, SQLite's families missed, an
 *    exit status (a number) compared as a string, a cause that loops forever, an errno the list does not know given a
 *    code anyway.
 * 7. The clause for a code names a path or a code, or holds a dash, or ends the sentence twice.
 * 8. The sentence comes out with a doubled period, or a clause where no code fits, or a `code` key with no code.
 * 9. A Refusal thrown across IPC reads "Refusal: <sentence>": Electron rejects with the error's
 *    toString(), and the window strips only "Error: ". Its name stays Error; main tells it by instanceof.
 * 10. Or, fixed, an Error whose message happens to read like a sentence is shown: only a Refusal passes as it is.
 *
 * A service that answers a request with a failure status (answerStatus) is no error, and the flow guard cannot see its
 * body. Written before answerStatus:
 * 11. The service's own answer reaches the person: its body (its words, a key it echoes, a path it names), or
 *    "HTTP <status>". The answer must be the handler's sentence and the status in words, with its code: 401 and 403
 *    the key was refused (`denied`), 404 not found (`missing`), 429 too many requests (`busy`), 5xx the service failed
 *    on its side (`server-error`); any other status, the request was refused, and no code.
 * 12. The body is lost to the developer, or logged at error level, where error reports would take a service's words, or
 *    logged whole however long it is (a service's error page).
 * Written before the `tls` code:
 * 13. A certificate the system refuses (self-signed, expired, from an issuer it does not know, made for another host),
 *    on its own or as a fetch's cause, gets no clause, so the person cannot tell it from any other failure. It must
 *    read "the server's certificate was refused", code `tls`. Or, over-read, a handshake that failed for another
 *    reason (a protocol the server does not speak) is called a refused certificate.
 * Written before a full machine's sentence passed through:
 * 14. A start that finds no terminal left (core/pty-pool.ts NoTerminalLeft) says how many terminals are in use and what
 *    frees one. Answered by a handler that calls the helper itself, it becomes the handler's sentence, gets a clause or
 *    a code, or crosses as "NoTerminalLeft: ...". It must pass as a Refusal does, with no code, logged at warn level;
 *    and only an error of that name, never another that reads like it.
 * Written before the file system's codes the window used to word itself (QA's F1 on #847, src/lib/orphan-folders.ts
 * FAILED_BECAUSE):
 * 15. A failure the file system names gets no clause: a folder that was not empty (ENOTEMPTY, which Electron 44's own
 *    Node gives, syscall rm, for a folder holding a read-only folder, where vitest's Node 22 gives EACCES; measured on
 *    09/12), a file that already exists (EEXIST), a folder where a file was expected (EISDIR), a read-only disk
 *    (EROFS), a disk that failed (EIO), too many files open (EMFILE, ENFILE), a name too long (ENAMETOOLONG), links
 *    that loop (ELOOP), a file in use or a resource to try again (ETXTBSY, EAGAIN). Each must read its clause in words,
 *    with its code. A code that names Tars's own doing (EXDEV, EINVAL, EBADF) still gets neither (6, 8): a clause
 *    there would say the system refused what Tars asked wrongly.
 * Written before the words were put right (the Audit's M1 on #847, measured on both Nodes, audit-bench/a847/codes.cjs):
 * 16. A clause says a cause its code does not always mean. ENAMETOOLONG also comes from a whole path over the system's
 *    limit with every name short (2,046 characters, names of 4), and on Windows from a path past MAX_PATH: "a name in
 *    its path is too long" sends the person after a name that does not exist. ELOOP also comes from more links than
 *    the system follows with no loop, and from a link opened with O_NOFOLLOW (vault-project-files.ts, memory-guard.ts):
 *    "its path loops through links" is false there. And spawn reports EAGAIN when the system refuses a new process (the
 *    account's process limit, which a fleet of agents can reach): "it was in use" is false of a program that never
 *    started. The words must be true of every case: "its path is too long", "a link in its path could not be
 *    followed", and for a spawn's EAGAIN, read by its syscall as a spawn's ENOENT is, "too many programs are running,
 *    so try again in a moment", with a code of its own. ETXTBSY and a read's EAGAIN stay busy.
 */

const SENTENCE = 'Tars could not read the MCP servers\' list.';
const caught = (fn: () => unknown): unknown => {
  try { fn(); } catch (err) { return err; }
  throw new Error('the plant did not throw');
};
const os_ = (props: Record<string, unknown>, message: string, Kind: ErrorConstructor = Error) => Object.assign(new Kind(message), props);

const hostDown = os_({ code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'jira.example-company.invalid' }, 'getaddrinfo ENOTFOUND jira.example-company.invalid');
const PLANTS: Array<[string, unknown, ErrorCode | undefined]> = [
  ['a JSON parse error, quoting the text it read',caught(() => JSON.parse('{"env": {"API_KEY": sk-live-0123456789abcdef}}')), 'malformed'],
  ['a file that is not there, with its path', caught(() => fs.readFileSync(path.join(os.tmpdir(), 'tars-answer-error-none', 'mcp.json'))), 'missing'],
  ['a file Tars may not open, with a home path', os_({ code: 'EACCES', errno: -13, syscall: 'open', path: '/Users/someone/.claude.json' }, 'EACCES: permission denied, open \'/Users/someone/.claude.json\''), 'denied'],
  ['a command that failed, with its arguments',caught(() => execFileSync(process.execPath, ['-e', 'process.exit(3)', '--', '--token=SECRET123'], { stdio: 'pipe' })), undefined],
  ['a program that is not installed', caught(() => execFileSync(path.join(os.tmpdir(), 'tars-answer-error-none', 'no-such-cli'), ['--version'], { stdio: 'pipe' })), 'not-installed'],
  ['a host that cannot be found', hostDown, 'offline'],
  ['a server that refused, with its address and port', os_({ code: 'ECONNREFUSED', address: '127.0.0.1', port: 11434 }, 'connect ECONNREFUSED 127.0.0.1:11434'), 'offline'],
  ['a fetch that failed for its network cause', os_({ cause: hostDown }, 'fetch failed', TypeError), 'offline'],
  ['a client that keeps the network failure as its original', os_({ code: 'slack_webapi_request_error', original: hostDown }, 'A request error occurred: getaddrinfo ENOTFOUND jira.example-company.invalid'), 'offline'],
  ['SQLite busy', os_({ name: 'SqliteError', code: 'SQLITE_BUSY' }, 'database is locked'), 'busy'],
  ['a full disk', os_({ code: 'ENOSPC', syscall: 'write' }, 'ENOSPC: no space left on device, write'), 'disk-full'],
  ['a timeout', new DOMException('The operation was aborted due to timeout', 'TimeoutError'), 'timeout'],
  ['a person\'s own abort, which is no timeout', new DOMException('This operation was aborted', 'AbortError'), undefined],
  ['an exit status, a number', os_({ code: 3, status: 3 }, 'Command failed: gws auth status --token=SECRET123'), undefined],
  ['SQLite full', os_({ name: 'SqliteError', code: 'SQLITE_FULL' }, 'database or disk is full'), 'disk-full'],
  ['SQLite cannot open', os_({ name: 'SqliteError', code: 'SQLITE_CANTOPEN' }, 'unable to open database file /Users/someone/.tars/vault.db'), 'denied'],
  ['SQLite read-only, an extended code', os_({ name: 'SqliteError', code: 'SQLITE_READONLY_DBMOVED' }, 'attempt to write a readonly database'), 'denied'],
  ['SQLite corrupt', os_({ name: 'SqliteError', code: 'SQLITE_CORRUPT' }, 'database disk image is malformed'), 'malformed'],
  ['SQLite not a database', os_({ name: 'SqliteError', code: 'SQLITE_NOTADB' }, 'file is not a database'), 'malformed'],
  ['SQLite locked', os_({ name: 'SqliteError', code: 'SQLITE_LOCKED' }, 'database table is locked: documents'), 'busy'],
  ['git, with a remote URL holding credentials',os_({ code: 128, stderr: 'fatal: unable to access \'https://someone:ghp_0123456789abcdefTOKEN@github.com/o/r.git/\'' }, 'Command failed: git fetch\nfatal: unable to access \'https://someone:ghp_0123456789abcdefTOKEN@github.com/o/r.git/\''), undefined],
  ['an errno the list does not know', os_({ code: 'EXDEV', syscall: 'rename' }, 'EXDEV: cross-device link not permitted, rename \'/Users/someone/a\' -> \'/Volumes/b\''), undefined],
  // 15. The file system's own failures, as Node reports them.
  ['a folder not empty, as Electron 44\'s Node gives it for a folder holding a read-only folder', os_({ code: 'ENOTEMPTY', errno: 66, syscall: 'rm', path: '/Users/someone/p/.worktrees/stuck' }, 'ENOTEMPTY, Directory not empty: \'/Users/someone/p/.worktrees/stuck\''), 'not-empty'],
  ['a folder not empty, renamed onto', os_({ code: 'ENOTEMPTY', errno: -66, syscall: 'rename', path: '/Users/someone/a', dest: '/Users/someone/b' }, 'ENOTEMPTY: directory not empty, rename \'/Users/someone/a\' -> \'/Users/someone/b\''), 'not-empty'],
  ['a file that already exists', os_({ code: 'EEXIST', errno: -17, syscall: 'mkdir', path: '/Users/someone/x' }, 'EEXIST: file already exists, mkdir \'/Users/someone/x\''), 'exists'],
  ['a folder read as a file', os_({ code: 'EISDIR', errno: -21, syscall: 'read' }, 'EISDIR: illegal operation on a directory, read'), 'not-a-file'],
  ['a read-only disk', os_({ code: 'EROFS', errno: -30, syscall: 'open', path: '/Volumes/b/x' }, 'EROFS: read-only file system, open \'/Volumes/b/x\''), 'read-only'],
  ['a disk that failed', os_({ code: 'EIO', errno: -5, syscall: 'read' }, 'EIO: i/o error, read'), 'disk-error'],
  ['too many files open in Tars', os_({ code: 'EMFILE', errno: -24, syscall: 'open', path: '/Users/someone/x' }, 'EMFILE: too many open files, open \'/Users/someone/x\''), 'too-many-open'],
  ['too many files open on the machine', os_({ code: 'ENFILE', errno: -23, syscall: 'open', path: '/Users/someone/x' }, 'ENFILE: file table overflow, open \'/Users/someone/x\''), 'too-many-open'],
  ['a name too long', os_({ code: 'ENAMETOOLONG', errno: -63, syscall: 'open', path: '/Users/someone/xxxx' }, 'ENAMETOOLONG: name too long, open \'/Users/someone/xxxx\''), 'path-too-long'],
  // 16. The Audit's measurements on #847 (audit-bench/a847/codes.cjs, both Nodes): what the same codes also mean.
  ['a whole path over the limit, every name short', os_({ code: 'ENAMETOOLONG', errno: -63, syscall: 'open', path: `/Users/someone/${'abcd/'.repeat(400)}x` }, `ENAMETOOLONG: name too long, open '/Users/someone/${'abcd/'.repeat(400)}x'`), 'path-too-long'],
  ['links that loop', os_({ code: 'ELOOP', errno: -62, syscall: 'stat', path: '/Users/someone/l' }, 'ELOOP: too many symbolic links encountered, stat \'/Users/someone/l\''), 'unfollowed-link'],
  ['a link opened with O_NOFOLLOW, no loop anywhere', os_({ code: 'ELOOP', errno: -62, syscall: 'open', path: '/Users/someone/p/notes/link.md' }, 'ELOOP: too many symbolic links encountered, open \'/Users/someone/p/notes/link.md\''), 'unfollowed-link'],
  ['a program file in use', os_({ code: 'ETXTBSY', errno: -26, syscall: 'open', path: '/Users/someone/bin/cli' }, 'ETXTBSY: text file is busy, open \'/Users/someone/bin/cli\''), 'busy'],
  ['a resource to try again', os_({ code: 'EAGAIN', errno: -35, syscall: 'read' }, 'EAGAIN: resource temporarily unavailable, read'), 'busy'],
  ['a program the system would not start, at the process limit', os_({ code: 'EAGAIN', errno: -35, syscall: 'spawn git', path: 'git', spawnargs: ['-C', '/Users/someone/p', 'diff'] }, 'spawn git EAGAIN'), 'too-many-programs'],
  ['an argument Tars passed wrongly', os_({ code: 'EINVAL', errno: -22, syscall: 'open', path: '/Users/someone/x' }, 'EINVAL: invalid argument, open \'/Users/someone/x\''), undefined],
  ['a descriptor Tars closed already', os_({ code: 'EBADF', errno: -9, syscall: 'close' }, 'EBADF: bad file descriptor, close'), undefined],
  // 13. Node's own codes for a certificate it refused, and one handshake that failed for another reason.
  ['a self-signed certificate', os_({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }, 'self-signed certificate'), 'tls'],
  ['an expired certificate, as a fetch\'s cause', os_({ cause: os_({ code: 'CERT_HAS_EXPIRED' }, 'certificate has expired') }, 'fetch failed', TypeError), 'tls'],
  ['a certificate from an issuer the system does not know', os_({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }, 'unable to verify the first certificate'), 'tls'],
  ['a certificate made for another host, naming both', os_({ code: 'ERR_TLS_CERT_ALTNAME_INVALID', host: 'gateway.example-company.invalid', reason: 'Host: gateway.example-company.invalid. is not in the cert\'s altnames: DNS:other.example-company.invalid' }, 'Hostname/IP does not match certificate\'s altnames: Host: gateway.example-company.invalid. is not in the cert\'s altnames: DNS:other.example-company.invalid'), 'tls'],
  ['a handshake with a server that speaks another protocol', os_({ code: 'ERR_SSL_WRONG_VERSION_NUMBER', library: 'SSL routines', reason: 'wrong version number' }, 'C0D7F4F701000000:error:0A00010B:SSL routines:ssl3_get_record:wrong version number'), undefined],
];
/** What none of the answers may hold. */
const LEAKS = [/\/Users\//, /sk-live/, /SECRET123/, /--token/, /ghp_/, /github\.com/, /example-company/, /127\.0\.0\.1/, /11434/, /\bE[A-Z]{3,}\b/, /SQLITE/, /SyntaxError/, /Command failed/, /database/, /tars-answer-error-none/, /fetch failed/, /aborted/, /\/Volumes\//, /CERT/, /altnames/, /SSL routines/];
const CODES: ErrorCode[] = ['denied', 'missing', 'disk-full', 'busy', 'malformed', 'offline', 'timeout', 'not-installed', 'server-error', 'tls',
  'not-empty', 'exists', 'not-a-file', 'read-only', 'disk-error', 'too-many-open', 'path-too-long', 'unfollowed-link', 'too-many-programs'];

afterEach(() => { vi.restoreAllMocks(); });
const quiet = () => ({ error: vi.spyOn(console, 'error').mockImplementation(() => {}), warn: vi.spyOn(console, 'warn').mockImplementation(() => {}) });

describe('a machine\'s error', () => {
  it.each(PLANTS)('1. %s: the answer is Tars\'s sentence, and holds none of its text', (_name, err) => {
    quiet();
    const { error } = answerError('mcp', err, SENTENCE);
    expect(error.startsWith(SENTENCE.slice(0, -1))).toBe(true);
    for (const leak of LEAKS) expect(error, `${leak}`).not.toMatch(leak);
  });

  it('4. is logged whole, at error level, with the scope and the sentence', () => {
    const { error, warn } = quiet();
    const err = PLANTS[2][1];
    answerError('mcp', err, SENTENCE);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toEqual([`[mcp] ${SENTENCE}`, err]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a string holding a path', 'EACCES: permission denied, open \'/Users/someone/x\''],
    ['a plain object', { message: 'connect ECONNREFUSED 127.0.0.1:11434' }],
    ['undefined', undefined],
    ['null', null],
    ['a number', 42],
  ])('5. %s thrown: the sentence alone, and nothing thrown', (_name, thrown) => {
    quiet();
    expect(answerError('mcp', thrown, SENTENCE)).toEqual({ error: SENTENCE });
  });

  it('10. an Error that reads like a sentence is still not shown', () => {
    quiet();
    expect(answerError('accounts', new Error('That name is already taken.'), SENTENCE)).toEqual({ error: SENTENCE });
  });
});

describe('a Refusal, a sentence Tars throws on purpose', () => {
  it('2. passes as it is, with its code, and without one when it has none', () => {
    quiet();
    expect(answerError('accounts', new Refusal('That name is already taken.', 'busy'), SENTENCE)).toEqual({ error: 'That name is already taken.', code: 'busy' });
    const bare = answerError('accounts', new Refusal('That name is already taken.'), SENTENCE);
    expect(bare).toEqual({ error: 'That name is already taken.' });
    expect(bare).not.toHaveProperty('code');
  });

  it('9. thrown across IPC, it reads "Error: <sentence>", which the window strips, never "Refusal: "', () => {
    const refusal = new Refusal('That name is already taken.');
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal.name).toBe('Error');
    // What Electron puts after "Error invoking remote method '<channel>': " (#818, error-sentence.ts).
    expect(refusal.toString()).toBe('Error: That name is already taken.');
  });

  it('3. is logged at warn level, never at error level', () => {
    const { error, warn } = quiet();
    answerError('accounts', new Refusal('That name is already taken.'), SENTENCE);
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('a full machine\'s sentence (NoTerminalLeft)', () => {
  it('14. passes as it is, with no code, logged at warn level; another error that reads like it does not', () => {
    const { error, warn } = quiet();
    const full = new NoTerminalLeft({ inUse: 255, max: 256, tars: 250, open: 250 }, 'darwin');
    const answer = answerError('accounts', full, SENTENCE);
    expect(answer).toEqual({ error: full.message });
    expect(answer.error).toMatch(/^No terminal can be opened on this machine: 255 of 256 are in use/);
    expect(answer.error).not.toMatch(/^NoTerminalLeft/);
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(full.message);

    // Its words, not its name, on another error: a machine's error all the same.
    const alike = new Error(full.message);
    expect(answerError('accounts', alike, SENTENCE)).toEqual({ error: SENTENCE });
  });
});

describe('the code', () => {
  it.each(PLANTS)('6. %s', (_name, err, code) => {
    expect(errorCode(err)).toBe(code);
  });

  it('6. a cause that loops ends, with no code', () => {
    const looped = new Error('fetch failed') as Error & { cause?: unknown };
    looped.cause = looped;
    expect(errorCode(looped)).toBeUndefined();
  });

  it('7. each code\'s clause is words: no path, no code, no dash, no closing period', () => {
    for (const code of CODES) {
      const words = because(code);
      expect(words.length, code).toBeGreaterThan(3);
      expect(words, code).not.toMatch(/[/\\]|\bE[A-Z]{3,}\b|SQLITE|\.$/);
      expect(words, code).not.toMatch(new RegExp(`[${String.fromCodePoint(0x2013, 0x2014)}-]`));
      expect(words, code).not.toContain(code);
    }
  });
});

describe('the answer', () => {
  it('8. a code adds its clause once, with one period', () => {
    quiet();
    expect(answerError('mcp', PLANTS[2][1], SENTENCE)).toEqual({ error: `Tars could not read the MCP servers' list: ${because('denied')}.`, code: 'denied' });
    expect(answerError('mcp', PLANTS[2][1], 'Tars could not read the MCP servers\' list').error).toBe(`Tars could not read the MCP servers' list: ${because('denied')}.`);
  });

  it('13. a refused certificate, alone or as a fetch\'s cause, says so in words with its code', () => {
    quiet();
    for (const plant of PLANTS.filter(([, , code]) => code === 'tls')) {
      expect(answerError('hermes', plant[1], 'Tars could not read the Hermes board.'), plant[0]).toEqual({ error: 'Tars could not read the Hermes board: the server\'s certificate was refused.', code: 'tls' });
    }
    expect(PLANTS.filter(([, , code]) => code === 'tls')).toHaveLength(4);
  });

  it('15. a folder Electron\'s Node could not empty says it was not empty, with its code', () => {
    quiet();
    const notEmpty = PLANTS.find(([name]) => name.startsWith('a folder not empty, as Electron'))![1];
    expect(answerError('orphan folders', notEmpty, 'A folder could not be removed.')).toEqual({ error: 'A folder could not be removed: the folder was not empty.', code: 'not-empty' });
  });

  it('16. the words are true of what each code also means: a long path, a link not followed, a program not started', () => {
    quiet();
    const plant = (name: string) => PLANTS.find(([n]) => n === name)![1];
    expect(answerError('vault', plant('a whole path over the limit, every name short'), 'It could not be read.'))
      .toEqual({ error: 'It could not be read: its path is too long.', code: 'path-too-long' });
    expect(answerError('vault', plant('a link opened with O_NOFOLLOW, no loop anywhere'), 'It could not be read.'))
      .toEqual({ error: 'It could not be read: a link in its path could not be followed.', code: 'unfollowed-link' });
    expect(answerError('review', plant('a program the system would not start, at the process limit'), 'Tars could not read the changes.'))
      .toEqual({ error: 'Tars could not read the changes: too many programs are running, so try again in a moment.', code: 'too-many-programs' });
    expect(errorCode(plant('a resource to try again'))).toBe('busy');
    expect(errorCode(plant('a program file in use'))).toBe('busy');
  });

  it.skipIf(process.platform === 'win32')('16. the Audit\'s two file measurements, for real: a long path of short names, a link opened with O_NOFOLLOW', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-error-16-'));
    try {
      const long = path.join(dir, ...Array.from({ length: 400 }, () => 'abcd'));
      const tooLong = caught(() => fs.openSync(long, 'r'));
      expect((tooLong as { code?: string }).code).toBe('ENAMETOOLONG');
      expect(errorCode(tooLong)).toBe('path-too-long');
      fs.writeFileSync(path.join(dir, 'real.txt'), 'x');
      fs.symlinkSync(path.join(dir, 'real.txt'), path.join(dir, 'link.txt'));
      const notFollowed = caught(() => fs.openSync(path.join(dir, 'link.txt'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW));
      expect((notFollowed as { code?: string }).code).toBe('ELOOP');
      expect(errorCode(notFollowed)).toBe('unfollowed-link');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('8. no code fits: the sentence as given, and no code key', () => {
    quiet();
    const answer = answerError('mcp', PLANTS[3][1], SENTENCE);
    expect(answer).toEqual({ error: SENTENCE });
    expect(answer).not.toHaveProperty('code');
  });
});

describe('a service\'s failure status (answerStatus)', () => {
  const SAID = 'The X API test failed.';
  /** A service's body: its words, a key it echoes, a path it names. */
  const BODY = '{"error":"invalid key sk-planted-0123","model":"/Users/someone/models/m.gguf"}';

  it.each([
    [401, 'the key was refused', 'denied'],
    [403, 'the key was refused', 'denied'],
    [404, 'it was not found', 'missing'],
    [429, 'too many requests were made, so try again later', 'busy'],
    [500, 'the service failed on its side', 'server-error'],
    [503, 'the service failed on its side', 'server-error'],
    [599, 'the service failed on its side', 'server-error'],
  ] as const)('11. %i: the handler\'s sentence and the status in words, with its code', (status, words, code) => {
    quiet();
    expect(answerStatus('x', status, BODY, SAID)).toEqual({ error: `The X API test failed: ${words}.`, code });
  });

  it('11. any other status: the request was refused, and no code key', () => {
    quiet();
    for (const status of [400, 402, 405, 418, 422]) {
      const answer = answerStatus('x', status, BODY, SAID);
      expect(answer, String(status)).toEqual({ error: 'The X API test failed: the request was refused.' });
      expect(answer, String(status)).not.toHaveProperty('code');
    }
  });

  it('11. nothing of the body, nor the status\'s number', () => {
    quiet();
    for (const status of [400, 401, 404, 429, 500]) {
      const { error } = answerStatus('x', status, BODY, SAID);
      for (const leak of ['sk-planted', '/Users/someone', 'invalid key', 'HTTP', String(status)]) expect(error, `${status} ${leak}`).not.toContain(leak);
    }
  });

  it('12. the body goes to the log at warn level, with the scope and the status, never at error level', () => {
    const { error, warn } = quiet();
    answerStatus('x', 401, BODY, SAID);
    expect(error).not.toHaveBeenCalled();
    const logged = warn.mock.calls.flat().map(String).join(' ');
    for (const part of ['[x]', '401', BODY]) expect(logged).toContain(part);
  });

  it('12. a long body is logged up to its first 2,000 characters', () => {
    const { warn } = quiet();
    answerStatus('x', 502, 'x'.repeat(10_000), SAID);
    const logged = warn.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('x'.repeat(2_000));
    expect(logged).not.toContain('x'.repeat(2_001));
  });
});
