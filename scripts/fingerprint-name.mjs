#!/usr/bin/env node
/**
 * Adds a name to the fingerprints check-private-names.mjs reads, without writing it anywhere: the name is read on
 * stdin (typed with no echo at a terminal, or piped), never from an argument, which would stay in the shell's history
 * and show in `ps`. One entry is written for its normalized form, and for a name of two words or more one for its
 * glued form as well, each with its own random salt (scripts/name-fingerprint.mjs). Neither the name nor its form is
 * printed or written.
 *
 *   node scripts/fingerprint-name.mjs --id n3 --about "what it is, not the name" [--mode warn --until BAC-1]
 *   node scripts/fingerprint-name.mjs --id n3 --file other.json        another fingerprints file
 *
 * Then `npm run check:names` says where the name stands. Exit 2 on a name given as an argument, an empty name, a
 * "warn" without "until", or a fingerprints file that cannot be trusted.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bruteForce, entriesFor, formOf, validPrints } from './name-fingerprint.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--id', '--about', '--mode', '--until', '--file'];

function fail(message) {
  console.error(message);
  process.exit(2);
}

const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (!FLAGS.includes(argv[i])) fail('The name goes on stdin, never as an argument: it would stay in the shell\'s history. Nothing written.');
  opts[argv[i].slice(2)] = argv[++i];
}
const mode = opts.mode ?? 'block';
if (typeof opts.id !== 'string' || !/^[a-z0-9-]+$/.test(opts.id)) fail('--id: lowercase letters, digits and dashes. Nothing written.');
if (mode !== 'warn' && mode !== 'block') fail('--mode: warn or block. Nothing written.');
if (mode === 'warn' && !opts.until) fail('--mode warn needs --until <the ticket it waits for>. Nothing written.');
const file = opts.file ?? join(ROOT, 'scripts', 'private-names.fingerprints.json');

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
        if (c === '\u0003') { process.stdin.setRawMode(false); fail('\nStopped. Nothing written.'); }
        if (c === '\u007f') text = text.slice(0, -1);
        else text += c;
      }
    });
  });
}

const form = formOf(await readName());
if (!form) fail('No name read. Nothing written.');

let prints = { version: 1, entries: [] };
if (existsSync(file)) {
  try { prints = validPrints(readFileSync(file, 'utf8')); } catch (err) { fail(`${file} cannot be used (${err.message}). Nothing written.`); }
}
const added = entriesFor(form, { id: opts.id, about: opts.about, mode, until: opts.until }, () => randomBytes(16).toString('hex'));
prints.entries.push(...added);
writeFileSync(file, `${JSON.stringify(prints, null, 2)}\n`);

const letters = form.replace(/ /g, '').length;
console.log(`Written: ${opts.id}, ${added.length} fingerprint${added.length === 1 ? '' : 's'} (${form.split(' ').length} word${form.includes(' ') ? 's' : ''}, mode ${mode}), in ${file}.`);
console.log(`A search of every string of its length takes ${bruteForce(letters)} on one GPU; a word of a dictionary falls at once.`);
console.log('npm run check:names now says where it stands.');
