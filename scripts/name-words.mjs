/**
 * The words a text is cut into, for check-private-names.mjs and add-private-name.mjs: where a listed name is looked for,
 * and how a name is compared with the list.
 *
 * A word is a run of letters or a run of digits, cut at camelCase and ACRONYM turns, and at anything else: a dash, an
 * underscore, a space, a slash, an escape. Its form is decomposed (NFKD), without accents and lowercased, and a name's
 * form is its words joined by one space: "Foo-Bar", "foo_bar", "FooBar" and "FÖO bar" are all "foo bar"; "1212-foo"
 * and "project1212Foo" hold "1212 foo", and "foo" alone is another name.
 */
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
