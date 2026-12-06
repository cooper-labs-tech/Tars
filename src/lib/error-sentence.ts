/**
 * What a screen says when something failed: Tars's own sentence, never the
 * machine's words. The raw failure goes to the console, in full.
 *
 * The rule is the Audit's on #795 (M1), made the rule of the whole app: a throw
 * in an ipcMain.handle reaches the window as Electron's "Error invoking remote
 * method '<channel>': <String(err)>" (measured in Electron 44.10), which is an
 * errno code, a path, or "[object Object]" for a plain object. Schedules
 * printed it as its whole message (board 18), and an agent's card showed
 * "ECONNREFUSED 127.0.0.1:5432" as its line (board 11). Stripping the prefix,
 * as #795's ipcReason did, leaves the rest just as raw.
 *
 * `__tests__/repository-error-sentences.test.ts` keeps a screen from reading a
 * failure's own words anywhere but here and in the console.
 */

/**
 * The sentence a screen shows for a failure: the one given, which says in
 * Tars's words what could not be done. The failure itself is logged in full
 * under it, whatever it is: an Error, a string, a plain object, nothing.
 */
export function failureSentence(err: unknown, sentence: string): string {
  console.error(sentence, err);
  return sentence;
}

/** A failure as text, to recognise it: never to show. */
function rawText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err) ?? '';
  } catch {
    return '';
  }
}

/**
 * What main's handle() throws for a call that failed (#826), past Electron's prefix: its sentence, with the cause's
 * clause when main can name one ("Tars could not finish that: the server could not be reached."), or a Refusal, a
 * sentence Tars wrote for the person, as it is.
 */
const HANDLED = /^Error invoking remote method '[^']*': Error: /;
const HANDLE_SENTENCE = /^Tars could not finish that[.:]/;

/**
 * A Hermes call that failed, thrown or answered `{ success: false, error }`,
 * in words: down, slow, not found, refusing TLS, not set up, or its connection
 * unreadable, each with what to do. `at` is the gateway's address as the user
 * set it, named when it is known; `otherwise` is the sentence for any other
 * refusal (an HTTP status, a gateway's own detail). The raw failure is logged,
 * never shown: main's answer for an unreadable connection holds its file's
 * path. Under main's handle() (#826) the errno is gone and its clause says the
 * cause; a Refusal it passes, a sentence of Tars's, is shown as it is.
 */
export function hermesFailureSentence(err: unknown, { at, otherwise }: { at?: string | null; otherwise: string }): string {
  const raw = rawText(err);
  const where = at ? ` at ${at}` : '';
  const said = HANDLED.test(raw) ? raw.replace(HANDLED, '').trim() : '';
  // A Refusal first: it carries its own cause and advice, which the branches below, reading raw words, would rewrite.
  // A sentence, as Tars writes one: a node error's words seldom start with a capital and end on a full stop.
  if (/^[A-Z][\s\S]*\.$/.test(said) && !HANDLE_SENTENCE.test(said) && !looksRaw(said)) return failureSentence(err, said);
  let sentence = otherwise;
  if (/not configured|Invalid gateway URL|ERR_INVALID_URL/i.test(raw)) {
    sentence = 'No Hermes gateway is set up yet. Add one in Settings.';
  } else if (/save the connection again/i.test(raw)) {
    sentence = 'Tars could not read the Hermes connection. Save it again in Settings, Hermes.';
  } else if (/ECONNREFUSED|: the server could not be reached\.$/.test(raw)) {
    sentence = `Hermes does not answer${where}. Start Hermes, or check its address in Settings.`;
  } else if (/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET|\btimeout\b|timed out|: it took too long to answer\.$/i.test(raw)) {
    sentence = `Hermes did not answer in time${where}. It may be offline, or out of the network's reach.`;
  } else if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/.test(raw)) {
    sentence = `Tars could not find the Hermes host${where}. Check its address in Settings.`;
  } else if (/CERT|SSL|self.signed|DEPTH_ZERO/i.test(raw)) {
    // CERT, read without case, takes handle()'s clause too: "the server's certificate was refused".
    sentence = `Hermes refused the secure connection${where}. Check its certificate, or use http for a tunnelled port.`;
  }
  return failureSentence(err, sentence);
}

/**
 * A Hermes answer `{ success: false, error }`: the gateway's own words when
 * they are words (a bad expression's list of the forms it takes, "Task not
 * found"), shown as they are; a bare status, main's sentence naming the
 * connection's file, anything raw, or nothing, through hermesFailureSentence.
 */
export function hermesAnswerSentence(error: string | null | undefined, otherwise: string): string {
  const words = error?.trim() ?? '';
  const theirs = words && !looksRaw(words) && !/^HTTP \d+$/.test(words) && !/save the connection again/i.test(words);
  return theirs ? words : hermesFailureSentence(error, { otherwise });
}

/**
 * An `{ error }` main answered rather than threw: its own sentence when it is
 * one ("Room not found", "Insufficient credits on your SocialData account"),
 * shown as it is; anything raw (an errno code, a path, an error class, a
 * status line with or without the server's body) or nothing, the sentence
 * given, the answer logged in full. hermesAnswerSentence's rule without
 * Hermes. About 65 handlers answer `String(err)` or `err.message`, which the
 * window's catch never sees (the Audit's M1 on #818).
 *
 * An answer that may name the person's own folder or channel on purpose (an
 * agent's start, a project added, a Claude account) goes through ipcReason
 * instead, whose narrower check keeps it (#417).
 */
export function answerSentence(error: string | null | undefined, otherwise: string): string {
  const words = error?.trim() ?? '';
  const theirs = words && !looksRaw(words) && !/^HTTP \d{3}\b/.test(words);
  return theirs ? words : failureSentence(error, otherwise);
}

const ADDRESS ='([\\w.-]+(?::\\d+)?|\\[[0-9a-f:]+\\](?::\\d+)?)';
const NETWORK_CODES: [RegExp, (address: string) => string][] = [
  [new RegExp(`ECONNREFUSED\\s+${ADDRESS}`), (a) => `The service at ${a} does not answer.`],
  [new RegExp(`(?:ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\\s+${ADDRESS}`), (a) => `The service at ${a} did not answer in time.`],
  [new RegExp(`(?:ENOTFOUND|EAI_AGAIN)\\s+${ADDRESS}`), (a) => `The host ${a} could not be found.`],
];

/**
 * A line that holds a raw network code, in words, its address kept: an
 * agent's error or task line ("ECONNREFUSED 127.0.0.1:5432" becomes "The
 * service at 127.0.0.1:5432 does not answer."). A line without one, the CLI's
 * own sentence or a task, is returned as it is.
 */
export function inWords(line: string): string {
  for (const [code, words] of NETWORK_CODES) {
    const found = code.exec(line);
    if (found) return words(found[1]);
  }
  return line;
}

/**
 * What only a machine writes. An errno code from Node's own set, so "EXPIRED" or "ERROR:" is not one. The forms
 * after the stack frame were measured on Node 22 (the Audit's S2 on #818): main answers them as `err.message`,
 * without the class the third form knows.
 */
const MACHINE_FORMS: RegExp[] = [
  /\bE(CONN[A-Z]+|NO[A-Z]+|ACCES|PERM|ADDRINUSE|ADDRNOTAVAIL|TIMEDOUT|HOSTUNREACH|NETUNREACH|AI_AGAIN|PIPE|BUSY|EXIST|ISDIR|MFILE|ROFS|INVAL|XDEV|AGAIN|CANCELED|PROTO)\b/,
  /\[object Object\]/,
  /\b(TypeError|ReferenceError|SyntaxError|RangeError|SqliteError)\b/,
  /^\s*at .+\(.+:\d+:\d+\)/m, // a stack frame
  // JSON.parse's own messages, which quote what they read. Main's own sentence puts a file's name before
  // "is not valid JSON", not the quoted excerpt, and keeps its reason (#417).
  /"(\.\.\.)?\s+is not valid JSON\b|\bJSON at position \d+|\bend of JSON input\b/,
  /\bCommand failed: /, // a child's failure: its command line, what it was given, its stderr
  /(^|\s)--[A-Za-z][\w-]*=\S/, // a flag with its value, a token's usual way into a command line
  /\b[a-z][a-z\d+.-]*:\/\/([^\s/?#@]+@|[^\s?#]*\?[^\s#]*=)/i, // a URL with a userinfo, or with a query
  /\bSQLITE_[A-Z_]+\b|database disk image is malformed|file is not a database|database is locked/,
  /\bfetch failed\b/, // undici's, its class dropped
];

const RAW_FORMS: RegExp[] = [
  /Error invoking remote method/,
  ...MACHINE_FORMS,
  // An absolute path, under any root (two segments, so "/login" in a sentence is not one), or under the home.
  /(^|[\s'"`(:=])(\/[\w.@-]+\/[^\s'"`/]|~\/)/,
  /\b[A-Za-z]:\\/, // a Windows path
  // A child's stderr line. Raw for a screen, but not a machine's words for ipcReason: git's "error: pathspec ..."
  // is a refusal it keeps (#417).
  /(^|\n)\s*(error|fatal|warning|usage):\s/,
];

/** Whether a text holds a failure's raw words, in any of the forms a screen must not show. */
export function looksRaw(text: string): boolean {
  return RAW_FORMS.some((form) => form.test(text));
}

/**
 * Whether a text holds what only a machine writes: an errno code, an object
 * printed, an error class, a stack frame. Narrower than looksRaw, for main's
 * own refusals (ipcReason), whose sentence may name the folder the person
 * chose or a channel, and keeps it (#417).
 */
export function holdsMachineWords(text: string): boolean {
  return MACHINE_FORMS.some((form) => form.test(text));
}
