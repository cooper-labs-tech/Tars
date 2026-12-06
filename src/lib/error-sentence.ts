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

/** Electron's words before what main's handle() threw. */
const HANDLED = /^Error invoking remote method '[^']*': Error: /;
/**
 * handle()'s sentence for a channel with none of its own, bare or with the cause's clause as main writes it ("Tars
 * could not finish that: the server could not be reached."): it says less than the page.
 */
const HANDLE_FAILED = /^Tars could not finish that(?:\.|: ([a-z][^\n]*\.))$/;

/**
 * A Hermes call that failed, thrown or answered `{ success: false, error }`,
 * in words. Main says what happened and what to do (#826): a Refusal chosen
 * by the error's code, which names the gateway's host ("Hermes does not
 * answer at 127.0.0.1:8642. Start Hermes, or check its address in
 * Settings."), or its sentence with the cause's clause. Those words are shown
 * as they are, past Electron's prefix. `otherwise` is the page's sentence for
 * the rest: anything raw (a path among it), nothing, or main's own "Tars
 * could not finish that.", which says less than the page; the cause main
 * names after it follows the page's sentence ("Tars could not send it to
 * Hermes: the server could not be reached."). The failure is logged, always.
 */
export function hermesFailureSentence(err: unknown, { otherwise }: { otherwise: string }): string {
  const said = rawText(err).replace(HANDLED, '').trim();
  const failed = HANDLE_FAILED.exec(said);
  if (failed) {
    const clause = failed[1];
    return failureSentence(err, clause && !looksRaw(clause) ? `${otherwise.replace(/\.$/, '')}: ${clause}` : otherwise);
  }
  // A sentence, as Tars writes one: a node error's words seldom start with a capital and end on a full stop.
  const main = /^[A-Z][\s\S]*\.$/.test(said) && !looksRaw(said);
  return failureSentence(err, main ? said : otherwise);
}

/**
 * A Hermes answer `{ success: false, error }`: the gateway's own words when
 * they are words (a bad expression's list of the forms it takes, "Task not
 * found"), shown as they are; a bare status, main's own "Tars could not
 * finish that." with its clause or without, anything raw (a sentence that
 * names a file among it), or nothing, through hermesFailureSentence.
 */
export function hermesAnswerSentence(error: string | null | undefined, otherwise: string): string {
  const words = error?.trim() ?? '';
  const theirs = words && !looksRaw(words) && !/^HTTP \d+$/.test(words) && !HANDLE_FAILED.test(words);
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
