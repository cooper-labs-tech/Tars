/**
 * The fingerprints of the names the repository must not hold (BAC-674's guard): what check-private-names.mjs compares
 * a text's words with, and what fingerprint-name.mjs writes, so that no file of the repository holds the names.
 *
 * A fingerprint is sha256(salt || form): the salt's 16 bytes, then the name's normalized form in UTF-8. The salt is
 * random for each entry and public: it rules out a table computed in advance and makes each name a search of its own,
 * no more. A fingerprint hides a name from a search of the text (grep, a search engine, a reader); it does not hide it
 * from someone who guesses it: a word of a dictionary falls at once, and a string of n random lowercase letters in
 * 26^n tries, about 10^10 a second on one GPU (OPERATIONS.md, "Private names").
 *
 * The normalized form: the text cut into words (a run of letters or a run of digits, split at camelCase and ACRONYM
 * turns, and at anything else: a dash, an underscore, a space, a slash), each word decomposed (NFKD), its accents
 * dropped and lowercased, the words joined by one space. "Foo-Bar", "foo_bar", "FooBar" and "FÖO bar" are all
 * "foo bar"; "1212-foo" and "project1212Foo" hold "1212 foo", and "foo" alone is another name.
 */
import { createHash } from 'node:crypto';

const isUpper = c => c !== undefined && c !== c.toLowerCase() && c === c.toUpperCase();
const isLower = c => c !== undefined && c !== c.toUpperCase() && c === c.toLowerCase();
/** `\n`, `%5c`, `\u201c` or `\x5c` ending right after the first letter of a run: that letter is the escape's. */
const ESCAPE = /(?:\\[a-zA-Z]|%[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2})$/;

/** A word as compared: decomposed, without accents, lowercased. */
export function normalize(word) {
  return word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * The words of a line, each with its [start, end) in the line as written. A run of letters glued behind an escape
 * (`\nfoo`, `%5cfoo`) also gives the run without the escape's letter, marked `alt`: it is compared alone,
 * never as part of a run of words.
 */
export function words(line) {
  const out = [];
  for (const m of line.matchAll(/[\p{L}\p{M}]+|\p{N}+/gu)) {
    const run = m[0];
    const at = m.index;
    let from = 0;
    const cut = (to) => {
      if (to > from) out.push({ start: at + from, end: at + to, form: normalize(run.slice(from, to)) });
      from = to;
    };
    for (let i = 1; i < run.length; i++) {
      const turn = (isLower(run[i - 1]) && isUpper(run[i])) || (isUpper(run[i - 1]) && isUpper(run[i]) && isLower(run[i + 1]));
      if (turn) cut(i);
    }
    cut(run.length);
    if (run.length > 1 && ESCAPE.test(line.slice(Math.max(0, at - 5), at + 1))) {
      const first = out.find(w => w.start === at);
      if (first && first.end > at + 1) out.push({ start: at + 1, end: first.end, form: normalize(line.slice(at + 1, first.end)), alt: true });
    }
  }
  return out;
}

/** A name's normalized form: its words joined by one space; '' when it has none. */
export function formOf(name) {
  return words(name).filter(w => !w.alt).map(w => w.form).join(' ');
}

/** sha256 of the salt's bytes, then the form in UTF-8, in hex. */
export function hashForm(saltHex, form) {
  return createHash('sha256').update(Buffer.from(saltHex, 'hex')).update(form, 'utf8').digest('hex');
}

/** The entries a name is written as: its form, and for two words or more the glued form too, each with its own salt. */
export function entriesFor(form, meta, salt) {
  const forms = form.includes(' ') ? [form, form.split(' ').join('')] : [form];
  return forms.map(f => {
    const s = salt();
    return {
      id: meta.id, ...(meta.about ? { about: meta.about } : {}), words: f.split(' ').length, salt: s, sha256: hashForm(s, f),
      mode: meta.mode, ...(meta.until ? { until: meta.until } : {}),
    };
  });
}

/** The fingerprints file read and checked whole; throws with why it cannot be trusted. */
export function validPrints(text) {
  let prints;
  try { prints = JSON.parse(text); } catch { throw new Error('is not JSON'); }
  if (!prints || prints.version !== 1 || !Array.isArray(prints.entries)) throw new Error('is not a version 1 file with entries');
  if (prints.entries.length === 0) throw new Error('holds no fingerprint');
  prints.entries.forEach((e, n) => {
    const bad = why => { throw new Error(`entry ${n + 1}${e && typeof e.id === 'string' ? ` (${e.id})` : ''} ${why}`); };
    if (!e || typeof e !== 'object') bad('is not an object');
    if (typeof e.id !== 'string' || !/^[a-z0-9-]+$/.test(e.id)) bad('has no id of lowercase letters, digits and dashes');
    if (!Number.isInteger(e.words) || e.words < 1 || e.words > 4) bad('has no word count from 1 to 4');
    if (typeof e.salt !== 'string' || !/^[0-9a-f]{32}$/.test(e.salt)) bad('has no salt of 32 hex digits');
    if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) bad('has no sha256 of 64 hex digits');
    if (e.mode !== 'warn' && e.mode !== 'block') bad('is neither "warn" nor "block"');
    if (e.mode === 'warn' && (typeof e.until !== 'string' || !e.until.trim())) bad('warns without saying until when');
  });
  return prints;
}

/** How long a search of every string of `letters` lowercase letters takes on one GPU, at 10^10 sha256 a second. */
export function bruteForce(letters) {
  const seconds = 26 ** letters / 1e10;
  if (seconds < 60) return 'under a minute';
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} minutes`;
  if (seconds < 86400 * 2) return `about ${Math.round(seconds / 3600)} hours`;
  if (seconds < 86400 * 90) return `about ${Math.round(seconds / 86400)} days`;
  if (seconds < 86400 * 365 * 2) return `about ${Math.round(seconds / (86400 * 30))} months`;
  return `about ${Math.round(seconds / (86400 * 365))} years`;
}
