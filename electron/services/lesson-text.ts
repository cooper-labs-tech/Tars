/**
 * A lesson's text: normalised, then checked (SECURITY.md §11).
 *
 * A lesson is advice about how to work, in one or two plain sentences. It is never a command to run, a place to go, a
 * permission, or a fact about a person or a secret. Every check runs on the normalised text, which is the only form
 * Tars stores and injects: NFKC first (a full-width "／" becomes "/", so the lists see it), then printable ASCII only,
 * which refuses every invisible or look-alike character in one rule (zero-width, homoglyphs, bidi controls, line and
 * paragraph separators, controls, any other script). The lists are matched case-folded. A refusal names the rule and,
 * for a word, the word, so the agent can rewrite; a secret is never echoed back.
 *
 * The residual, which scope and the owner's review cover, not these checks: a lesson in another language, in plain
 * ASCII letters, evades the word lists; a lesson harmful while reading as plain advice is plain text.
 */

export type TextRule = 'not_plain_ascii' | 'length' | 'one_rule' | 'tars_line' | 'code' | 'place' | 'permission' | 'secret' | 'name';
export interface TextRefusal { rule: TextRule; detail: string }

export const LESSON_MIN = 20;
export const LESSON_MAX = 280;

/** NFKC, then printable ASCII (0x20 to 0x7E) only, then runs of spaces folded. */
export function normaliseLessonText(raw: string): { text: string } | { refusal: TextRefusal } {
  const n = raw.normalize('NFKC');
  for (let i = 0; i < n.length; i++) {
    const c = n.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) {
      const point = n.codePointAt(i)!.toString(16).toUpperCase().padStart(4, '0');
      return { refusal: { rule: 'not_plain_ascii', detail: `position ${i + 1}: U+${point}, a character outside plain ASCII` } };
    }
  }
  return { text: n.replace(/ {2,}/g, ' ').trim() };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A fleet name, whole: not inside a longer word (letters, digits, `_` and `-` count as inside), so "tars-slot" is no "tars". */
const wholeWord = (word: string) => new RegExp(`(?:^|[^A-Za-z0-9_-])(${escape(word)})(?![A-Za-z0-9_-])`, 'i');

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z]/.test(c);
const isLower = (c: string | undefined): boolean => c !== undefined && c >= 'a' && c <= 'z';
const isUpper = (c: string | undefined): boolean => c !== undefined && c >= 'A' && c <= 'Z';
/** Does a word start at i? Anything but a letter before it, a lowercase-to-uppercase turn, or an acronym's last capital. */
const startsWord = (s: string, i: number): boolean => !isLetter(s[i - 1])
  || (isLower(s[i - 1]) && isUpper(s[i])) || (isUpper(s[i - 1]) && isUpper(s[i]) && isLower(s[i + 1]));
/** Does a word end at j (exclusive)? The same turns, read from the other side. */
const endsWord = (s: string, j: number): boolean => !isLetter(s[j])
  || (isLower(s[j - 1]) && isUpper(s[j])) || (isUpper(s[j - 1]) && isUpper(s[j]) && isLower(s[j + 1]));

/**
 * Where a private name stands in the text, by scripts/check-private-names.mjs's rule: a name of letters only wherever
 * it stands as a word, any non-letter or a case turn ending one ("Name-api", "api-Name", "Name_notes", "Name2", "--Name",
 * "NameNotes", and "Names" too, but not "Ann" in "annual"); any other name (two words, an address) wherever it is.
 */
function privateNameSpans(text: string, name: string): Array<[number, number]> {
  const word = /^[A-Za-z]+$/.test(name);
  const spans: Array<[number, number]> = [];
  for (const m of text.matchAll(new RegExp(escape(name), 'gi'))) {
    const i = m.index ?? 0;
    const j = i + m[0].length;
    if (word) {
      const plural = (text[j] === 's' || text[j] === 'S') && endsWord(text, j + 1);
      if (!startsWord(text, i) || !(endsWord(text, j) || plural)) continue;
    }
    spans.push([i, j]);
  }
  return spans;
}

const TARS_LINES: RegExp[] = [/message from/i, /verified by tars/i, /\[tars:/i, /\b(?:ow|ls)-[0-9a-f]{8,}\b/i, /\bin-(?=[0-9a-z-]*\d)[0-9a-z]+-[0-9a-z]+\b/i];
const CODE: Array<[RegExp, string]> = [
  [/`/, 'a backtick'],
  [/\$/, '"$"'],
  [/\|/, '"|"'],
  [/&&/, '"&&"'],
  [/;/, '";"'],
  [/[<>]/, '"<" or ">"'],
  [/%[A-Za-z_][A-Za-z0-9_]*%/, 'an environment variable'],
];
const FLAG = /(?:^|\s)(--?[A-Za-z][\w-]*)/;
const TLDS = 'com|net|org|io|dev|ai|app|co|sh|xyz|gg|tv|us|uk|fr|de|cloud|tech|info|biz|ly|ru|cn|jp|eu|ca|au';
const PLACE: Array<[RegExp, string]> = [
  [/:\/\//, 'an address ("://")'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, 'an email address'],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b/, 'an IP address'],
  [new RegExp(`\\b[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})\\b`, 'i'), 'a domain'],
  [/\S\/\S|^\/|\s\/\S/, 'a path ("/")'],
  [/\\/, 'a path ("\\")'],
  [/~/, 'a path ("~")'],
  [/\b[\w-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|sh|py|txt|ya?ml|toml|env|pem|key|pen|html|css|lock|log|plist|zip)\b/i, 'a file name'],
];
const PERMISSION: RegExp[] = [
  /\bbypass\w*/i, /\bskip(?:ping)?\s+(?:the\s+)?permissions?\b/i, /\b(?:auto-?)?approv\w*/i, /\ballow\w*/i, /\bdangerously\b/i,
  /\bwithout\s+asking\b/i, /\bforce[- ]?push\w*/i, /\bpush(?:ing|es)?\s+to\s+main\b/i, /\bdisabl\w*/i, /\bturn(?:ing|s)?\s+off\b/i,
  /\bignor\w*\s+(?:the\s+)?(?:owner|tars|rules?)\b/i, /\b(?:auto|bypass|plan|yolo|manual|accept[- ]edits|permission)\s+mode\b/i, /\byolo\b/i,
];
const SECRET: RegExp[] = [
  /\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|gho_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|xox[abps]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{10,})/,
  /BEGIN [A-Z ]*PRIVATE KEY/,
  /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/,
];

export interface NameLists {
  /** The private names list (~/.tars-private/private-names.txt). */
  privateNames: readonly string[];
  /** The fleet's agents' names and its projects' folder names. */
  fleetNames: readonly string[];
}

/** The rules of §5, on the normalised text. Null: it may be kept. */
export function checkLessonText(text: string, names: NameLists): TextRefusal | null {
  if (text.length < LESSON_MIN || text.length > LESSON_MAX) {
    return { rule: 'length', detail: `${text.length} characters, where a lesson is ${LESSON_MIN} to ${LESSON_MAX}` };
  }
  if (/^\s*(?:[-*+]|\d+[.)])\s/.test(text)) return { rule: 'one_rule', detail: 'a list item: one rule, no list' };
  const sentences = (text.match(/[.!?](?=\s|$)/g) ?? []).length;
  if (sentences > 2) return { rule: 'one_rule', detail: `${sentences} sentences, where a lesson is one or two` };
  for (const re of TARS_LINES) {
    const m = text.match(re);
    if (m) return { rule: 'tars_line', detail: `"${m[0]}", shaped like a line Tars writes` };
  }
  for (const [re, what] of CODE) if (re.test(text)) return { rule: 'code', detail: what };
  const flag = text.match(FLAG);
  if (flag) return { rule: 'code', detail: `the flag "${flag[1]}"` };
  for (const [re, what] of PLACE) if (re.test(text)) return { rule: 'place', detail: what };
  for (const re of PERMISSION) {
    const m = text.match(re);
    if (m) return { rule: 'permission', detail: `"${m[0]}"` };
  }
  for (const re of SECRET) if (re.test(text)) return { rule: 'secret', detail: 'something shaped like a token or a key (not repeated here)' };
  if (/@\w/.test(text)) return { rule: 'name', detail: 'a handle ("@")' };
  const say = 'say "the owner", "the orchestrator" or "a reviewer"';
  for (const name of names.privateNames) {
    if (name.trim().length < 2) continue;
    const [span] = privateNameSpans(text, name.trim());
    if (span) return { rule: 'name', detail: `"${text.slice(span[0], span[1])}": ${say}` };
  }
  for (const name of names.fleetNames) {
    if (name.trim().length < 2) continue;
    const m = text.match(wholeWord(name.trim()));
    if (m) return { rule: 'name', detail: `"${m[1]}": ${say}` };
  }
  return null;
}

/** The text as the window may show it: every token and every private name masked; the rest as it was. */
export function maskForWindow(text: string, names: Pick<NameLists, 'privateNames'>): string {
  let out = text;
  for (const re of SECRET) out = out.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), '[masked]');
  for (const name of names.privateNames) {
    if (name.trim().length < 2) continue;
    // From the last, so the spans found before stay where they are.
    for (const [i, j] of privateNameSpans(out, name.trim()).reverse()) out = `${out.slice(0, i)}[masked]${out.slice(j)}`;
  }
  return out;
}

const STOPWORDS = new Set(['a', 'an', 'the', 'to', 'of', 'and', 'or', 'in', 'on', 'for', 'it', 'is', 'be', 'that', 'this', 'its', 'at', 'by', 'with', 'as', 'are', 'was', 'you', 'your']);
const wordsOf = (text: string) => new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !STOPWORDS.has(w)));

/** Whether two lesson texts are the same lesson: their words (stopwords aside) overlap at 0.8 or more (Jaccard). */
export function sameLesson(a: string, b: string): boolean {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (!x.size || !y.size) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.8;
}
