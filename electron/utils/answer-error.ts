/**
 * What main answers when something fails: Tars's sentence, never the error's own text.
 *
 * An error's message, a child's stderr and an errno are written for a developer, and the window, the local API and
 * through them Telegram would repeat them: paths (so the account's name), codes, what a parser quotes of the text it
 * read, a command line and its arguments, a host and its port. A handler that fails
 * logs the error whole and answers its own sentence, plus, when the cause is one Tars can name, a clause in words
 * and a code from a closed list the window can act on.
 *
 * A Refusal is a sentence Tars throws on purpose ("That name is already taken."), which reaches the person as it is.
 * Its words are Tars's own. Its holes may hold only what the person typed or chose (a label, a name, a model id, a
 * folder they picked) and Tars's constants: never an error's text, a child's output, or a path of Tars's own. A
 * sentence that needs the cause says it in two parts: the Refusal's words, or the handler's sentence, then
 * answerError's clause. __tests__/electron/no-raw-error-answers.test.ts holds every handler of main to that.
 *
 * Its name stays Error: Electron rejects an invoke with the error's toString(), and the window strips "Error: ".
 * Main tells a Refusal by instanceof.
 */

export type ErrorCode = 'denied' | 'missing' | 'disk-full' | 'busy' | 'malformed' | 'offline' | 'timeout' | 'not-installed' | 'server-error' | 'tls'
  | 'not-empty' | 'exists' | 'not-a-file' | 'read-only' | 'disk-error' | 'too-many-open' | 'path-too-long' | 'unfollowed-link' | 'too-many-programs';

export class Refusal extends Error {
  constructor(sentence: string, readonly code?: ErrorCode) {
    super(sentence);
  }
}

/**
 * The system's codes Tars can name. The file system's failures the window used to word itself are here (ENOTEMPTY is
 * what Electron's own Node gives for a folder holding a read-only folder, where Node 22 gives EACCES: QA's F1 on #847).
 * A code that says Tars asked wrongly (EXDEV, EINVAL, EBADF) is not: no clause fits it, and the sentence goes alone.
 */
const ERRNO = new Map<string, ErrorCode>([
  ['EACCES', 'denied'], ['EPERM', 'denied'],
  ['ENOENT', 'missing'], ['ENOTDIR', 'missing'],
  ['ENOSPC', 'disk-full'], ['EDQUOT', 'disk-full'],
  ['EBUSY', 'busy'], ['ETXTBSY', 'busy'], ['EAGAIN', 'busy'],
  ['ENOTEMPTY', 'not-empty'],
  ['EEXIST', 'exists'],
  ['EISDIR', 'not-a-file'],
  ['EROFS', 'read-only'],
  ['EIO', 'disk-error'],
  ['EMFILE', 'too-many-open'], ['ENFILE', 'too-many-open'],
  ['ENAMETOOLONG', 'path-too-long'],
  ['ELOOP', 'unfollowed-link'],
  ['ENOTFOUND', 'offline'], ['EAI_AGAIN', 'offline'], ['ECONNREFUSED', 'offline'], ['ECONNRESET', 'offline'],
  ['ENETUNREACH', 'offline'], ['EHOSTUNREACH', 'offline'],
  ['ETIMEDOUT', 'timeout'], ['UND_ERR_CONNECT_TIMEOUT', 'timeout'],
]);

/**
 * A certificate the system refused: Node's codes for OpenSSL's verify results (its tls documentation, "X509
 * certificate error codes"), and its own for a certificate made for another host. A handshake that failed for another
 * reason (ERR_SSL_*) is none of these.
 */
const CERTIFICATE = new Set([
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_CRL', 'UNABLE_TO_DECRYPT_CERT_SIGNATURE', 'UNABLE_TO_DECRYPT_CRL_SIGNATURE',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY', 'CERT_SIGNATURE_FAILURE', 'CRL_SIGNATURE_FAILURE', 'CERT_NOT_YET_VALID',
  'CERT_HAS_EXPIRED', 'CRL_NOT_YET_VALID', 'CRL_HAS_EXPIRED', 'ERROR_IN_CERT_NOT_BEFORE_FIELD',
  'ERROR_IN_CERT_NOT_AFTER_FIELD', 'ERROR_IN_CRL_LAST_UPDATE_FIELD', 'ERROR_IN_CRL_NEXT_UPDATE_FIELD',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_CHAIN_TOO_LONG', 'CERT_REVOKED', 'INVALID_CA', 'PATH_LENGTH_EXCEEDED',
  'INVALID_PURPOSE', 'CERT_UNTRUSTED', 'CERT_REJECTED', 'HOSTNAME_MISMATCH', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** better-sqlite3's codes, by family: SQLITE_READONLY_DBMOVED is a SQLITE_READONLY. */
const SQLITE = new Map<string, ErrorCode>([
  ['BUSY', 'busy'], ['LOCKED', 'busy'],
  ['FULL', 'disk-full'],
  ['READONLY', 'denied'], ['PERM', 'denied'], ['CANTOPEN', 'denied'],
  ['CORRUPT', 'malformed'], ['NOTADB', 'malformed'],
]);

/** How many causes deep errorCode reads: fetch's network cause sits one level down. */
const CAUSES_READ = 4;

function ownCode(err: object): ErrorCode | undefined {
  const { code, syscall, name } = err as { code?: unknown; syscall?: unknown; name?: unknown };
  // An exit status is a number, and says nothing Tars can name.
  if (typeof code === 'string') {
    if (code === 'ENOENT' && typeof syscall === 'string' && syscall.startsWith('spawn')) return 'not-installed';
    // The system refusing a new process (the account's process limit): no file was in use.
    if (code === 'EAGAIN' && typeof syscall === 'string' && syscall.startsWith('spawn')) return 'too-many-programs';
    const errno = ERRNO.get(code);
    if (errno) return errno;
    if (CERTIFICATE.has(code)) return 'tls';
    const family = /^SQLITE_([A-Z]+)/.exec(code)?.[1];
    if (family && SQLITE.has(family)) return SQLITE.get(family);
  }
  if (name === 'SyntaxError') return 'malformed';
  // AbortSignal.timeout's. A person's own abort (AbortError) is no timeout.
  if (name === 'TimeoutError') return 'timeout';
  return undefined;
}

/**
 * The cause of `err` Tars can name, read from it and its causes, or nothing. A cause is the standard `cause`, or
 * `original` where a client keeps it there instead (Slack's, for a request that failed on the network).
 */
export function errorCode(err: unknown): ErrorCode | undefined {
  const seen = new Set<object>();
  let at = err;
  for (let depth = 0; depth <= CAUSES_READ && typeof at === 'object' && at !== null && !seen.has(at); depth += 1) {
    seen.add(at);
    const code = ownCode(at);
    if (code) return code;
    const { cause, original } = at as { cause?: unknown; original?: unknown };
    at = cause ?? original;
  }
  return undefined;
}

/** A code shaped as the system's: errno's (EISDIR, EMFILE), or SQLite's (SQLITE_BUSY). */
const SYSTEM_CODE = /^(?:E[A-Z0-9]+|SQLITE_[A-Z_]+)$/;

/**
 * For a log line only, beside the words: the system's code of `err` or of one of its causes, read as errorCode reads
 * them, as " (EISDIR)"; else ''. Never the message, the name, an exit status or a code that holds anything else. Not
 * one of the helpers scripts/raw-error-flow.mjs allows, so that it cannot reach an answer.
 */
export function codeTag(err: unknown): string {
  const seen = new Set<object>();
  let at = err;
  for (let depth = 0; depth <= CAUSES_READ && typeof at === 'object' && at !== null && !seen.has(at); depth += 1) {
    seen.add(at);
    const { code, cause, original } = at as { code?: unknown; cause?: unknown; original?: unknown };
    if (typeof code === 'string' && SYSTEM_CODE.test(code)) return ` (${code})`;
    at = cause ?? original;
  }
  return '';
}

const BECAUSE: Record<ErrorCode, string> = {
  denied: 'the system did not allow it',
  missing: 'it was not found',
  'disk-full': 'the disk is full',
  busy: 'it was in use, so try again in a moment',
  malformed: 'what it read was not valid',
  offline: 'the server could not be reached',
  timeout: 'it took too long to answer',
  'not-installed': 'the program is not installed',
  'server-error': 'the service failed on its side',
  tls: 'the server\'s certificate was refused',
  'not-empty': 'the folder was not empty',
  exists: 'it is already there',
  'not-a-file': 'it is a folder, not a file',
  'read-only': 'the disk cannot be written to',
  'disk-error': 'the disk failed to read or write it',
  'too-many-open': 'too many files were open, so try again in a moment',
  'path-too-long': 'its path is too long',
  'unfollowed-link': 'a link in its path could not be followed',
  'too-many-programs': 'too many programs are running, so try again in a moment',
};

/** The clause a code adds to a sentence, in words. */
export function because(code: ErrorCode): string {
  return BECAUSE[code];
}

/**
 * A start that found no terminal left (core/pty-pool.ts NoTerminalLeft): its sentence says how many terminals are in
 * use and what frees one, and passes as a Refusal's does, as core/ipc-handle.ts passes it. Told by its name, so this
 * file imports nothing of core/.
 */
const isNoTerminalLeft = (err: unknown): err is Error => err instanceof Error && err.name === 'NoTerminalLeft';

/**
 * The answer for a failure: a Refusal's own sentence (or a full machine's), or `sentence` with the cause's clause when
 * one fits. Logs the error whole: a machine's at error level (error reports take it, without its words), a Refusal
 * and a full machine at warn level.
 */
export function answerError(scope: string, err: unknown, sentence: string): { error: string; code?: ErrorCode } {
  if (err instanceof Refusal) {
    console.warn(`[${scope}] ${err.message}`);
    return err.code ? { error: err.message, code: err.code } : { error: err.message };
  }
  if (isNoTerminalLeft(err)) {
    console.warn(`[${scope}] ${err.message}`);
    return { error: err.message };
  }
  console.error(`[${scope}] ${sentence}`, err);
  const code = errorCode(err);
  if (!code) return { error: sentence };
  return { error: `${sentence.replace(/\.$/, '')}: ${because(code)}.`, code };
}

/** How much of a service's body the log keeps: enough for its error, not a whole error page. */
const BODY_LOGGED = 2_000;

/** A failure status in words, and its code when one fits. */
function statusWords(status: number): { words: string; code?: ErrorCode } {
  if (status === 401 || status === 403) return { words: 'the key was refused', code: 'denied' };
  if (status === 404) return { words: because('missing'), code: 'missing' };
  if (status === 429) return { words: 'too many requests were made, so try again later', code: 'busy' };
  if (status >= 500 && status <= 599) return { words: because('server-error'), code: 'server-error' };
  return { words: 'the request was refused' };
}

/**
 * The answer for a request a service answered with a failure status: `sentence` and the status in words, with its
 * code when one fits. The body is the service's own text, which can echo a key or name a path: it goes to the log,
 * bounded, at warn level since a service's refusal is no fault of Tars's (error reports take the error level), and
 * never into the answer.
 */
export function answerStatus(scope: string, status: number, body: string, sentence: string): { error: string; code?: ErrorCode } {
  console.warn(`[${scope}] ${sentence} HTTP ${status}`, body.slice(0, BODY_LOGGED));
  const { words, code } = statusWords(status);
  const error = `${sentence.replace(/\.$/, '')}: ${words}.`;
  return code ? { error, code } : { error };
}
