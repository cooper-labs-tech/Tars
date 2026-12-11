#!/usr/bin/env node
/**
 * No private name in a file the repository publishes.
 *
 * The repository is public, and some names must never appear in it: real first
 * names, e-mail addresses, private projects' names. They cannot be listed here,
 * or this file would publish them. Two lists are read:
 * - the fingerprints, scripts/private-names.fingerprints.json in the repository
 *   (TARS_NAME_FINGERPRINTS names another): each name only as sha256(salt ||
 *   its normalized form), compared with every word and run of words of the
 *   text (scripts/name-fingerprint.mjs says what a fingerprint hides and what
 *   it does not). They are checked everywhere, CI and contributors included.
 *   A file that is missing or cannot be trusted stops the check (exit 2);
 * - the private list, ~/.tars-private/private-names.txt (TARS_PRIVATE_NAMES
 *   names another), one entry per line, `#` starting a comment, for what must
 *   not even be fingerprinted. Without it the check says so and goes on with
 *   the fingerprints.
 * A fingerprint in mode "warn" (with the ticket it waits for, "until") reports
 * where its name stands and does not fail: a name being renamed away is told
 * without turning main red. In mode "block" it fails, as the private list does.
 *
 * What is read: every file git tracks or would add (`git ls-files --cached
 * --others --exclude-standard`), from the disk as it stands, and its path,
 * which is published as much. A binary file is counted, not read: a picture
 * cannot be searched for a name, so look at it. With `--commits <range>`, the
 * messages of the commits of that range instead (a pull request's:
 * origin/main..HEAD); with `--text <file>`, that file instead (a pull
 * request's body, saved by `gh pr view N --json body -q .body`).
 *
 * How an entry of the private list is found, in any case:
 * - a single word (letters only) where it stands as a word: in prose, and in
 *   an identifier or a path, where camelCase, SCREAMING_CASE, snake_case, a
 *   dash, a plural `s` or an escape (`%5c`, `\n`) ends it. Inside another
 *   word it is that word: "atomic" does not hold "Tom", and a hash in
 *   package-lock.json holds no name;
 * - anything else (an e-mail address, two words) exactly as written.
 * A fingerprint is found by the same cut into words, a plural included.
 *
 * The report masks what it found, so it can be pasted where the name cannot
 * go. A fingerprinted name is reported by its place and its id only, its path
 * segment masked whole: the words around it could tell it, and a public
 * repository's CI log is public.
 *
 *   node scripts/check-private-names.mjs                      the files
 *   node scripts/check-private-names.mjs --commits A..B       commit messages
 *   node scripts/check-private-names.mjs --text body.txt      one file
 *   node scripts/check-private-names.mjs --quiet              exit code only
 *
 * Exit 1 when a name is found (a fingerprint in mode "warn" excepted), 2 when
 * nothing could be checked.
 */

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashForm, validPrints, words } from './name-fingerprint.mjs';

// A file URL's pathname is `/C:/...` on Windows and spells a space `%20`
// everywhere (check-dashes.mjs's bug): fileURLToPath gives the folder itself.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LIST = process.env.TARS_PRIVATE_NAMES || join(homedir(), '.tars-private', 'private-names.txt');
const PRINTS = process.env.TARS_NAME_FINGERPRINTS || join(ROOT, 'scripts', 'private-names.fingerprints.json');
const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const valueOf = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const commits = valueOf('--commits');
const textFile = valueOf('--text');

function stop(code, message) {
  if (!quiet) (code === 0 ? console.log : console.error)(message);
  process.exit(code);
}

if ((args.includes('--commits') && !commits) || (args.includes('--text') && !textFile)) stop(2, 'usage: --commits <range> | --text <file>: nothing checked.');

// The fingerprints: checked everywhere, so a file that cannot be trusted stops the check.
let prints;
try {
  prints = validPrints(readFileSync(PRINTS, 'utf8')).entries;
} catch (err) {
  stop(2, `The fingerprints at ${PRINTS} cannot be used (${err.code === 'ENOENT' ? 'not there' : err.code || err.message}): nothing checked.`);
}
const counted = n => `${n} fingerprint${n === 1 ? '' : 's'}`;

// The private list: optional, said when absent.
let entries = [];
let listNote = `the private list (${LIST}) and ${counted(prints.length)}`;
try {
  const listed = readFileSync(LIST, 'utf8');
  entries = [...new Set(listed.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => l.toLowerCase()))];
  if (entries.length === 0) stop(2, `${LIST} lists no name: nothing checked.`);
} catch (err) {
  if (err.code !== 'ENOENT') stop(2, `Could not read ${LIST} (${err.code || err.message}): nothing checked.`);
  listNote = `no private list at ${LIST}: the ${counted(prints.length)} alone`;
}

const isLetter = c => c !== undefined && /\p{L}/u.test(c);
const isUpper = c => isLetter(c) && c === c.toUpperCase() && c !== c.toLowerCase();
const isLower = c => isLetter(c) && c === c.toLowerCase() && c !== c.toUpperCase();
/** `\n`, `%5c`, a \u escape or `\x5c` right before index i: its last letter ends the word before. */
const ESCAPE = /(?:\\[a-zA-Z]|%[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2})$/;

/** Does a word start at i? A gap, a lowercase-to-uppercase turn, the last capital of an acronym, or an escape. */
function startsWord(line, i) {
  const before = line[i - 1];
  if (!isLetter(before)) return true;
  if (isLower(before) && isUpper(line[i])) return true;
  if (isUpper(before) && isUpper(line[i]) && isLower(line[i + 1])) return true;
  return ESCAPE.test(line.slice(Math.max(0, i - 6), i));
}

/** Does a word end at j (exclusive)? The same turns, read from the other side. */
function endsWord(line, j) {
  const after = line[j];
  if (!isLetter(after)) return true;
  if (isLower(line[j - 1]) && isUpper(after)) return true;
  return isUpper(line[j - 1]) && isUpper(after) && isLower(line[j + 1]);
}

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Each entry, found in any case in the line as written, so that every position is the line's own. */
const patterns = entries.map(entry => ({ rx: new RegExp(escape(entry), 'giu'), word: /^\p{L}+$/u.test(entry) }));

/** The fingerprints by the number of words they hold; each form hashed once per entry, whatever the text. */
const byWords = new Map();
for (const e of prints) byWords.set(e.words, [...(byWords.get(e.words) ?? []), e]);
const seen = new Map();
function printsOf(k, form) {
  const key = `${k} ${form}`;
  let hit = seen.get(key);
  if (hit === undefined) {
    hit = (byWords.get(k) ?? []).find(e => hashForm(e.salt, form) === e.sha256) ?? null;
    seen.set(key, hit);
  }
  return hit;
}

/** Every [start, end, label, mode] span where a name stands in the line. */
function spans(line) {
  const found = [];
  for (const { rx, word } of patterns) {
    for (const m of line.matchAll(rx)) {
      const i = m.index;
      const j = i + m[0].length;
      if (word) {
        const plural = (line[j] === 's' || line[j] === 'S') && endsWord(line, j + 1);
        if (!startsWord(line, i) || !(endsWord(line, j) || plural)) continue;
      }
      found.push([i, j, 'private list', 'block']);
    }
  }
  const all = words(line);
  const plain = all.filter(w => !w.alt);
  for (const w of all) {
    const hit = printsOf(1, w.form) ?? (w.form.length > 1 && w.form.endsWith('s') ? printsOf(1, w.form.slice(0, -1)) : null);
    if (hit) found.push([w.start, w.end, hit.id, hit.mode]);
  }
  for (const k of byWords.keys()) {
    if (k === 1) continue;
    for (let n = 0; n + k <= plain.length; n++) {
      const run = plain.slice(n, n + k);
      const hit = printsOf(k, run.map(w => w.form).join(' '));
      if (hit) found.push([run[0].start, run[k - 1].end, hit.id, hit.mode]);
    }
  }
  return found.sort((a, b) => a[0] - b[0]);
}

/** The text with every span found in it written as stars. */
function mask(text, found) {
  let masked = text;
  for (const [a, b] of found) masked = masked.slice(0, a) + '*'.repeat(b - a) + masked.slice(b);
  return masked;
}

/** What is read: the files, or a range's commit messages, or one file. */
function sources() {
  if (commits) {
    let log;
    try {
      log = execFileSync('git', ['log', '--format=%H%x00%B%x1e', commits], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      stop(2, `git could not read the commits ${commits} (${String(err.stderr || err.message).trim()}): nothing checked.`);
    }
    const out = log.split('\x1e').map(r => r.replace(/^\n/, '')).filter(Boolean).map(r => {
      const [hash, body] = r.split('\0');
      return { where: `commit ${hash.slice(0, 10)}`, text: body ?? '', path: false };
    });
    if (out.length === 0) stop(2, `No commit in ${commits}: nothing checked.`);
    return out;
  }
  if (textFile) {
    try {
      return [{ where: textFile, text: readFileSync(textFile, 'utf8'), path: false }];
    } catch (err) {
      stop(2, `Could not read ${textFile} (${err.code || err.message}): nothing checked.`);
    }
  }
  let files;
  try {
    files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
      .split('\0').filter(Boolean);
  } catch (err) {
    stop(2, `git could not list the files of ${ROOT} (${String(err.stderr || err.message).trim()}): nothing checked.`);
  }
  return [...new Set(files)].map(file => ({ where: file, file, path: true }));
}

const offenders = [];
let read = 0;
let binary = 0;

for (const src of sources()) {
  let shown = src.where;
  if (src.path) {
    // A fingerprinted name's path segment is masked whole: the rest of the segment could tell it.
    const inPath = spans(src.file).map(([a, b, label, mode]) => (label === 'private list' ? [a, b, label, mode]
      : [src.file.lastIndexOf('/', a) + 1, src.file.indexOf('/', b) < 0 ? src.file.length : src.file.indexOf('/', b), label, mode]));
    shown = mask(src.file, inPath).split('/').join(sep);
    for (const [, , label, mode] of inPath) offenders.push({ where: shown, file: shown, count: 1, excerpt: '(in its path)', label, mode });
  }
  let text = src.text;
  if (text === undefined) {
    let bytes;
    try { bytes = readFileSync(join(ROOT, src.file)); } catch { continue; }
    if (bytes.subarray(0, 8000).includes(0)) { binary++; continue; }
    text = bytes.toString('utf8');
  }
  read++;
  text.split('\n').forEach((raw, n) => {
    const line = raw.replace(/\r$/, '');
    const found = spans(line);
    if (!found.length) return;
    const masked = mask(line, found);
    const from = Math.max(0, found[0][0] - 60);
    // No text around a fingerprinted name: its place and its id say enough.
    const excerpt = found.some(f => f[2] !== 'private list') ? ''
      : `${from > 0 ? '...' : ''}${masked.slice(from, found[0][0] + 80).trim()}${found[0][0] + 80 < masked.length ? '...' : ''}`;
    for (const label of new Set(found.map(f => f[2]))) {
      const mode = found.find(f => f[2] === label)[3];
      offenders.push({ where: `${shown}:${n + 1}:${found[0][0] + 1}`, file: shown, count: found.filter(f => f[2] === label).length, excerpt, label, mode });
    }
  });
}

if (read === 0) stop(2, `No file read under ${ROOT}: nothing checked.`);

const notRead = binary ? `, ${binary} binary ${binary === 1 ? 'file' : 'files'} not read (look at the pictures)` : '';
const blocking = offenders.filter(o => o.mode === 'block');
const warning = offenders.filter(o => o.mode === 'warn');
const what = commits ? `${read} commit message${read === 1 ? '' : 's'}` : textFile ? textFile : `${read} files`;

if (!quiet) {
  const print = blocking.length ? console.error : console.log;
  for (const id of [...new Set(warning.map(o => o.label))]) {
    const mine = warning.filter(o => o.label === id);
    const until = prints.find(e => e.id === id)?.until;
    const files = new Set(mine.map(o => o.file)).size;
    print(`WARNING ${id} (until ${until}): found in ${files} ${files === 1 ? 'file' : 'files'}, not blocking, masked below:`);
    for (const o of mine) print(`  ${o.where}${o.excerpt ? `  ${o.excerpt}` : ''}`);
  }
}

if (blocking.length === 0) {
  if (warning.length) stop(0, `No blocking name in ${what}${notRead}; ${listNote}.`);
  stop(0, `No private name in ${what}${notRead}. Clean; ${listNote}.`);
}

if (!quiet) {
  const total = blocking.reduce((n, o) => n + o.count, 0);
  const inFiles = new Set(blocking.map(o => o.file)).size;
  console.error(`${total} private ${total === 1 ? 'name' : 'names'} in ${inFiles} ${commits ? (inFiles === 1 ? 'commit' : 'commits') : inFiles === 1 ? 'file' : 'files'} (${listNote}), masked below:\n`);
  for (const o of blocking) console.error(`  ${o.where}${o.excerpt ? `  ${o.excerpt}` : ''}  [${o.label}]`);
  console.error(`\n${what} read${notRead}.`);
  console.error('Write JeanBrasse or "the maintainer" in prose, a neutral home (/Users/demo) in a path, the user in what Tars says.');
}
process.exit(1);
