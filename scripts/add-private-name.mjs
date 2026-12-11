#!/usr/bin/env node
/**
 * Adds a name to the private list check-private-names.mjs reads (~/.tars-private/private-names.txt, or the file
 * TARS_PRIVATE_NAMES names), without the name ever being written anywhere else: it is read on stdin (typed with no
 * echo at a terminal, or piped), never from an argument, which would stay in the shell's history and show in `ps`, and
 * it is never printed. The list is kept at 0600 in a 0700 folder.
 *
 *   node scripts/add-private-name.mjs                          then type the name
 *   node scripts/add-private-name.mjs --warn-until BAC-674     reported without failing until that ticket lands
 *
 * A name already on the list (the same words) is left as it is. Exit 2 on a name given as an argument, an empty name,
 * more than one line, or a list that cannot be written.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { formOf } from './name-words.mjs';

const LIST = process.env.TARS_PRIVATE_NAMES || join(homedir(), '.tars-private', 'private-names.txt');

function fail(message) {
  console.error(message);
  process.exit(2);
}

const argv = process.argv.slice(2);
let until;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] !== '--warn-until') fail('The name goes on stdin, never as an argument: it would stay in the shell\'s history. Nothing written.');
  until = argv[++i];
  if (!until || !/^[^\]\s]+$/.test(until)) fail('--warn-until <the ticket it waits for>, with no space. Nothing written.');
}

/** The name: typed with no echo at a terminal, or read whole from a pipe. */
function readName() {
  if (!process.stdin.isTTY) {
    return new Promise(resolve => {
      let text = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', chunk => { text += chunk; });
      process.stdin.on('end', () => resolve(text));
    });
  }
  return new Promise(resolve => {
    process.stderr.write('The name (not shown): ');
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    let text = '';
    process.stdin.on('data', chunk => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stderr.write('\n'); resolve(text); return; }
        if (c.charCodeAt(0) === 3) { process.stdin.setRawMode(false); fail('\nStopped. Nothing written.'); }
        if (c.charCodeAt(0) === 127) text = text.slice(0, -1);
        else text += c;
      }
    });
  });
}

const lines = (await readName()).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
if (lines.length === 0) fail('No name read. Nothing written.');
if (lines.length > 1) fail('One name at a time, on one line. Nothing written.');
const name = lines[0];
if (name.startsWith('#') || name.startsWith('[')) fail('A name cannot start with # or [: the list would read it as a comment or a mark. Nothing written.');

const same = (entry) => {
  const text = entry.replace(/^\[warn until [^\]\s]+\]\s+/, '').trim();
  const a = formOf(text);
  const b = formOf(name);
  return a && b ? a === b : text.toLowerCase() === name.toLowerCase();
};

try {
  mkdirSync(dirname(LIST), { recursive: true, mode: 0o700 });
  const before = existsSync(LIST) ? readFileSync(LIST, 'utf8') : '';
  const entries = before.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  if (entries.some(same)) {
    console.log(`Already on the list (${LIST}): nothing written.`);
    process.exit(0);
  }
  const prefix = before && !before.endsWith('\n') ? '\n' : '';
  appendFileSync(LIST, `${prefix}${until ? `[warn until ${until}] ` : ''}${name}\n`, { mode: 0o600 });
  chmodSync(LIST, 0o600);
  console.log(`Added to ${LIST} (${entries.length + 1} entries)${until ? `, reported without failing until ${until}` : ''}. The file is 0600.`);
} catch (err) {
  fail(`Could not write ${LIST} (${err.code || err.message}). Nothing written.`);
}
