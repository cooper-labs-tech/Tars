import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';

/**
 * `npm run check:names`, run on throwaway git repositories and never on this
 * one, with the list of names written beside each, outside its tree. The names
 * here are made up: the real list lives outside the repository
 * (~/.tars-private/private-names.txt), so that no file in it publishes a name.
 *
 * How it can fail, written before the script (2026-10-16):
 * 1. A listed name in a tracked file is not reported (exit 0), or the tree
 *    sits under a folder with a space and no file is read (check-dashes's bug).
 * 2. A file nobody has added yet is not read: the next commit publishes it.
 * 3. A file git ignores is reported: it is never published.
 * 4. A name in an identifier or a path is missed: camelCase, SCREAMING_CASE,
 *    snake_case, a plural, a dashed folder name, or glued behind an escape
 *    (`%5c`, `\n`).
 * 5. A name inside another word is reported: "atomic" is not "Tom".
 * 6. An entry that is not a single word (an e-mail address, two words) is not
 *    found as written, in any case.
 * 7. The report repeats the name it found, so it cannot be pasted into a PR.
 * 8. Without the list, the check fails or says nothing: CI and contributors
 *    have none, so it checks the fingerprints alone, and says so (F16).
 * 9. A list that names nobody is said clean: nothing was checked.
 * 10. The list is looked for anywhere but ~/.tars-private/private-names.txt,
 *     unless TARS_PRIVATE_NAMES names another file.
 * 11. A binary file is read as text: reported, or it breaks the check. It is
 *     counted as not read instead, since a picture cannot be searched.
 * 12. Nothing listed by git (not a repository) is said clean.
 * 13. A clean tree is not said clean, or without the number of files read.
 * And found on the repository's own first run (2026-10-16):
 * 14. A name in a file's path, a folder's or its own, is not reported: the
 *     path is published as much as the file.
 * 15. A character whose lowercase is longer (`\u0130`, a capital I with a dot)
 *     shifts every position after it, so a name after it is missed or
 *     masked one character off.
 * And the fingerprints (BAC-674's guard, HQ's ask of 11/12, written before the code; the plan is
 * reports/check-names/PLAN.md in the project's folder): names the repository must not hold, kept in it only as
 * sha256(salt || normalized form), scripts/private-names.fingerprints.json, so the check runs without any list:
 * F16. Without the private list a fingerprinted name passes as "nothing checked": the check is silent where CI and
 *     contributors run it. It checks the fingerprints, says there is no private list, and finds the name.
 * F17. A fingerprinted name is missed in one of its spellings: any case, an accent, a dash, an underscore, a space,
 *     camelCase, SCREAMING_CASE, a plural, a path; a two-word name separated any of those ways, or glued.
 * F18. The report prints a fingerprinted name, or its form: it shows the place masked and the fingerprint's id.
 * F19. A fingerprint in mode "warn" blocks (exit 1), or says nothing: it passes (exit 0) with a WARNING line naming its
 *     id, its "until" and how many files hold it, and every place masked. One in mode "block" fails.
 * F20. A fingerprints file that is missing, not JSON, has no entry, or an entry without a 32-hex salt, a 64-hex sha256,
 *     a mode, or an "until" for "warn", is taken for clean: exit 2, nothing said clean.
 * F21. A pull request's commit messages are not read: --commits <range> reads `git log` of the range, and a name in a
 *     message outside it is not reported.
 * F22. A pull request's body is not read: --text <file> reads any file given.
 * F23. A name inside another word is reported through its fingerprint ("quillons" is a plural, "squillon" is not).
 * F24. The script that adds a name writes it in clear: it reads the name on stdin only (a name given as an argument is
 *     refused, it would stay in the shell's history), writes one entry with a random salt (two for a two-word name,
 *     the glued form as well), and prints neither the name nor its form.
 * And found on the repository's own first run (11/12):
 * F25. Digits are dropped from a name: a project named "1212-word" is fingerprinted as "word", an ordinary word the
 *     prose of the repository uses (SPECS.md, DESIGN.md). Digits are a word of their own, so it is "1212 word" (and
 *     "1212word"), and the word alone is not the name.
 * F26. The text around a fingerprinted name is printed: an excerpt ("server-***-fetching", "...ize") tells the word, and
 *     a public repository's CI log is public. A fingerprinted name is reported by its place and its id only, and in a
 *     path the whole segment holding it is masked.
 */

const SCRIPT = path.join(__dirname, '../../scripts/check-private-names.mjs');
const MODULE = path.join(__dirname, '../../scripts/name-fingerprint.mjs');
const ADD = path.join(__dirname, '../../scripts/fingerprint-name.mjs');

type Entry = { id: string; about?: string; words: number; salt: string; sha256: string; mode: string; until?: string };

/** The scheme, written here apart from the code: sha256 of the salt's bytes, then the form in UTF-8. */
function fingerprint(id: string, form: string, mode = 'block', until?: string): Entry {
  const salt = randomBytes(16).toString('hex');
  const sha256 = createHash('sha256').update(Buffer.from(salt, 'hex')).update(form, 'utf8').digest('hex');
  return { id, words: form.split(' ').length, salt, sha256, mode, ...(until ? { until } : {}) };
}

/** What every tree carries unless a test says otherwise: one made-up name no file holds. */
const DEFAULT_PRINTS = { version: 1, entries: [fingerprint('x1', 'quorbalt')] };
const made: string[] = [];

afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** The environment without git's own variables, so the throwaway repository is the one git sees. */
function cleanEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  delete env.TARS_PRIVATE_NAMES;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

interface Tree { base: string; root: string }

/**
 * A git repository holding a copy of the script at scripts/, `added` staged and
 * `loose` left unadded. The list of names goes in `base`, outside the tree.
 */
function tree(added: Record<string, string | Buffer>, loose: Record<string, string> = {}, parent = 'tree', init = true, prints: unknown = DEFAULT_PRINTS): Tree {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-check-names-'));
  made.push(base);
  const root = path.join(base, parent);
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(root, 'scripts', 'check-private-names.mjs'));
  if (fs.existsSync(MODULE)) fs.copyFileSync(MODULE, path.join(root, 'scripts', 'name-fingerprint.mjs'));
  if (prints !== null) {
    fs.writeFileSync(path.join(root, 'scripts', 'private-names.fingerprints.json'), typeof prints === 'string' ? prints : JSON.stringify(prints, null, 2));
  }
  const write = (files: Record<string, string | Buffer>) => {
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
  };
  write(added);
  if (init) {
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: root, env: cleanEnv(), encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    };
    git('init', '-q');
    git('add', '-A');
  }
  write(loose);
  return { base, root };
}

function names(t: Tree, lines: string[]): string {
  const file = path.join(t.base, 'private-names.txt');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

function check(t: Tree, env: Record<string, string | undefined>, args: string[] = []) {
  // The search for a repository stops at the throwaway folder, whatever holds it.
  const r = spawnSync(process.execPath, [path.join(t.root, 'scripts', 'check-private-names.mjs'), ...args], { cwd: t.root, env: cleanEnv({ GIT_CEILING_DIRECTORIES: t.base, ...env }), encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe('check:names', () => {
  it('1. reports a listed name in a tracked file, under a folder whose name has a space', () => {
    const t = tree({ 'src/a.ts': 'export const s = 1;\n// asked by Zelda on 12/10\n', 'README.md': '# r\n' }, {}, 'Claude Project');

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:2:`);
  });

  it('2. reads a file nobody has added yet', () => {
    const t = tree({ 'src/a.ts': 'export {};\n' }, { 'src/new.ts': 'const by = "zelda";\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'new.ts')}:1:`);
  });

  it('3. leaves alone a file git ignores', () => {
    const t = tree({ '.gitignore': 'notes/\n', 'src/a.ts': 'export {};\n' }, { 'notes/private.md': 'Zelda said so.\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(0);
  });

  it('4. finds a name in identifiers, paths and behind an escape', () => {
    const lines = [
      'function zeldaWrites() {}',
      'const ZELDA_SAID = 1;',
      'seedZeldasConversation();',
      'def zeldas_turn(): pass',
      "const dir = '-Users-zelda-tars';",
      "const url = 'app://-/%5cUsers%5czelda%5c.tars';",
      "const text = 'fatal\\nzelda';",
      'const home = "/Users/Zelda/projects";',
    ];
    const t = tree({ 'src/a.ts': lines.join('\n') + '\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(1);
    for (let n = 1; n <= lines.length; n++) expect(r.out).toContain(`${path.join('src', 'a.ts')}:${n}:`);
  });

  it('5. does not take a name inside another word for the name', () => {
    const t = tree({ 'src/a.ts': 'const atomic = true; // the atomics stay\n', 'src/b.ts': "const by = \"Tom's\";\n" });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['tom']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).not.toContain(path.join('src', 'a.ts'));
    expect(r.out).toContain(`${path.join('src', 'b.ts')}:1:`);
  });

  it('6. finds an entry that is not a word as written, in any case', () => {
    const t = tree({ 'src/a.ts': "const to = 'Z.Quill@Example.org';\n", 'src/b.ts': "const who = 'ada  lune';\nconst also = 'Ada Lune';\n" });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['z.quill@example.org', 'Ada Lune']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:`);
    expect(r.out).toContain(`${path.join('src', 'b.ts')}:2:`);
    expect(r.out).not.toContain(`${path.join('src', 'b.ts')}:1:`);
  });

  it('7. shows where a name is without repeating it', () => {
    const t = tree({ 'src/a.ts': "const home = '/Users/zelda/x'; // Zelda's, mailed to z.quill@example.org\n" });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda', 'z.quill@example.org']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:`);
    expect(r.out.toLowerCase()).not.toContain('zelda');
    expect(r.out.toLowerCase()).not.toContain('quill');
    expect(r.out).toContain('/Users/');
  });

  it('8. without the list, checks the fingerprints alone and says so', () => {
    const t = tree({ 'src/a.ts': 'Zelda\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: path.join(t.base, 'absent.txt') });

    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(path.join(t.base, 'absent.txt'));
    expect(r.out).toMatch(/no private list/i);
    expect(r.out).toMatch(/1 fingerprint\b/);
  });

  it('9. fails on a list that names nobody, rather than say clean', () => {
    const t = tree({ 'src/a.ts': 'Zelda\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['# the list', '', '   ']) });

    expect(r.status, r.out).toBe(2);
    expect(r.out).not.toMatch(/clean/i);
  });

  it('10. reads ~/.tars-private/private-names.txt when nothing names another list', () => {
    const t = tree({ 'src/a.ts': 'Zelda\n' });
    const home = path.join(t.base, 'home');
    fs.mkdirSync(path.join(home, '.tars-private'), { recursive: true });
    fs.writeFileSync(path.join(home, '.tars-private', 'private-names.txt'), 'zelda\n');

    const r = check(t, { HOME: home, USERPROFILE: home, TARS_PRIVATE_NAMES: undefined });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:`);
  });

  it('11. counts a binary file as not read, and does not report it', () => {
    const picture = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]), Buffer.from(' Zelda ')]);
    const t = tree({ 'shot.png': picture, 'src/a.ts': 'export {};\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain('shot.png:');
    expect(r.out).toMatch(/\b1 binary file\b/);
  });

  it('12. fails outside a git repository, rather than say clean', () => {
    const t = tree({ 'src/a.ts': 'Zelda\n' }, {}, 'tree', false);

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(2);
    expect(r.out).not.toMatch(/clean/i);
  });

  it('13. says a clean tree is clean, and how many files it read', () => {
    const t = tree({ 'src/a.ts': 'a\n', 'src/b/c.tsx': 'c\n', 'README.md': '# r\n' }, { 'notes.md': 'n\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(0);
    // The three files, the loose note, the script's own copy, its module and the fingerprints.
    expect(r.out).toMatch(/\b7 files\b/);
    expect(r.out).toMatch(/clean/i);
  });

  it('14. reports a name in a file\'s path, masked, and masks it where a line is reported', () => {
    const t = tree({
      'e2e/zelda-answers.spec.ts': 'export {};\n',
      'docs/zelda/notes.md': '# notes\nasked by Zelda\n',
      'src/a.ts': 'export {};\n',
    });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(path.join('e2e', '*****-answers.spec.ts'));
    expect(r.out).toContain(`${path.join('docs', '*****', 'notes.md')}:2:`);
    expect(r.out.toLowerCase()).not.toContain('zelda');
  });

  it('15. finds and masks a name after a character whose lowercase is longer', () => {
    const t = tree({ 'src/a.ts': `// \u0130 Zelda here\n` });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:6`);
    expect(r.out).toContain('// \u0130 ***** here');
  });
});

const NO_LIST = (t: Tree) => ({ TARS_PRIVATE_NAMES: path.join(t.base, 'absent.txt') });

describe('check:names, the fingerprints', () => {
  it('F16. without the private list, a fingerprinted name is found, and the check says it had no list', () => {
    const t = tree({ 'src/a.ts': 'export {};\n// asked by Quillon\n' }, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', 'quillon')] });

    const r = check(t, NO_LIST(t));

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:2:`);
    expect(r.out).toMatch(/no private list/i);
  });

  it('F17. every spelling of a fingerprinted name, one word or two', () => {
    const one = [
      'const quillon = 1;', 'QUILLON_HOME', 'seedQuillonProject()', 'quillon_turn', '-Users-quillon-tars',
      'Quillons were here', 'Quíllòn with accents', 'the path /Users/Quillon/x', "const t = 'fatal\\nquillon';",
    ];
    const two = ['Ada Lune', 'ada-lune', 'ADA_LUNE', 'adaLune', 'AdaLune()', 'adalune', 'ádá  lune'];
    const t = tree({ 'src/one.ts': one.join('\n') + '\n', 'src/two.ts': two.join('\n') + '\n' }, {}, 'tree', true,
      { version: 1, entries: [fingerprint('x9', 'quillon'), fingerprint('x8', 'ada lune'), fingerprint('x8', 'adalune')] });

    const r = check(t, NO_LIST(t));

    expect(r.status, r.out).toBe(1);
    for (let n = 1; n <= one.length; n++) expect(r.out).toContain(`${path.join('src', 'one.ts')}:${n}:`);
    for (let n = 1; n <= two.length; n++) expect(r.out).toContain(`${path.join('src', 'two.ts')}:${n}:`);
  });

  it('F18. the report gives the place and the fingerprint\'s id, never the name or its form', () => {
    const t = tree({ 'docs/quillon/notes.md': 'by Quillon, on /Users/quillon/x\n' }, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', 'quillon')] });

    const r = check(t, NO_LIST(t));

    expect(r.status, r.out).toBe(1);
    expect(r.out.toLowerCase()).not.toContain('quillon');
    expect(r.out).toContain(`${path.join('docs', '*******', 'notes.md')}:1:4`);
    expect(r.out).toContain('x9');
  });

  it('F25. digits are a word of a name, and the word alone is not the name', () => {
    const t = tree({
      'src/a.ts': "const p = '/Users/you/1212-quillon';\n", 'src/b.ts': 'project1212Quillon\n', 'src/c.ts': 'QUILLON_1212\n',
      'src/d.ts': 'a quillon, alone, is a word\n',
    }, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', '1212 quillon'), fingerprint('x9', '1212quillon')] });

    const r = check(t, NO_LIST(t));

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:`);
    expect(r.out).toContain(`${path.join('src', 'b.ts')}:1:`);
    expect(r.out).not.toContain(path.join('src', 'c.ts'));
    expect(r.out).not.toContain(path.join('src', 'd.ts'));
  });

  it('F26. no text around a fingerprinted name is printed, and its path segment is masked whole', () => {
    const t = tree({
      'rules/server-quillon-fetching.md': 'Restructure to quillonize: run in quillon, then wait.\n',
    }, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', 'quillon')] });

    const r = check(t, NO_LIST(t));

    expect(r.status, r.out).toBe(1);
    expect(r.out).not.toMatch(/quillon|ize|fetching|Restructure|wait/i);
    expect(r.out).toContain(`${path.join('rules', '*'.repeat('server-quillon-fetching.md'.length))}:1:`);
  });

  it('F19. a fingerprint in mode warn passes with a WARNING; one in mode block fails', () => {
    const files = { 'src/a.ts': 'Quillon\n', 'src/b.ts': 'quillon too\n' };
    const warn = tree(files, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', 'quillon', 'warn', 'BAC-1')] });
    const block = tree(files, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', 'quillon')] });

    const w = check(warn, NO_LIST(warn));
    const b = check(block, NO_LIST(block));

    expect(w.status, w.out).toBe(0);
    expect(w.out).toMatch(/WARNING x9 \(until BAC-1\): found in 2 files, not blocking/);
    expect(w.out).toContain(`${path.join('src', 'b.ts')}:1:`);
    expect(w.out.toLowerCase()).not.toContain('quillon');
    expect(w.out).not.toMatch(/\bclean\b/i);
    expect(b.status, b.out).toBe(1);
  });

  it('F20. a fingerprints file that cannot be trusted is never taken for clean', () => {
    const good = fingerprint('x9', 'quillon');
    const bad: unknown[] = [
      null,
      'not json',
      { version: 1, entries: [] },
      { version: 1, entries: [{ ...good, salt: 'abc' }] },
      { version: 1, entries: [{ ...good, sha256: 'z'.repeat(64) }] },
      { version: 1, entries: [{ ...good, mode: 'maybe' }] },
      { version: 1, entries: [{ ...good, mode: 'warn' }] },
    ];
    for (const prints of bad) {
      const t = tree({ 'src/a.ts': 'export {};\n' }, {}, 'tree', true, prints);
      const r = check(t, NO_LIST(t));
      expect([JSON.stringify(prints)?.slice(0, 60), r.status]).toEqual([JSON.stringify(prints)?.slice(0, 60), 2]);
      expect(r.out).not.toMatch(/clean/i);
    }
  });

  it('F21. --commits reads the messages of a range, and only those', () => {
    const t = tree({ 'src/a.ts': 'export {};\n' }, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', 'quillon')] });
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.org', ...args], { cwd: t.root, env: cleanEnv(), encoding: 'utf8' });
    git('commit', '-q', '-m', 'chore: asked by Quillon long ago');
    const base = git('rev-parse', 'HEAD').stdout.trim();
    git('commit', '-q', '--allow-empty', '-m', 'feat: a clean subject\n\nAnd a body that names quillon once.');
    git('commit', '-q', '--allow-empty', '-m', 'fix: nothing here');

    const r = check(t, NO_LIST(t), ['--commits', `${base}..HEAD`]);

    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/commit [0-9a-f]{10}:3:/);
    expect(r.out).not.toContain(base.slice(0, 10));
    expect(r.out.toLowerCase()).not.toContain('quillon');
  });

  it('F22. --text reads a file given, such as a pull request\'s body', () => {
    const t = tree({ 'src/a.ts': 'export {};\n' }, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', 'quillon')] });
    const body = path.join(t.base, 'body.txt');
    fs.writeFileSync(body, '## Why\n\nQuillon asked for it.\n');

    const r = check(t, NO_LIST(t), ['--text', body]);

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${body}:3:`);
  });

  it('F23. a plural is the name, another word holding it is not', () => {
    const t = tree({ 'src/a.ts': 'the quillons\n', 'src/b.ts': 'a squillon and quillonade\n' }, {}, 'tree', true, { version: 1, entries: [fingerprint('x9', 'quillon')] });

    const r = check(t, NO_LIST(t));

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:`);
    expect(r.out).not.toContain(path.join('src', 'b.ts'));
  });
});

describe('fingerprint-name.mjs, adding a name', () => {
  const add = (file: string, args: string[], input: string) => spawnSync(process.execPath, [ADD, '--file', file, ...args], { input, encoding: 'utf8', env: cleanEnv() });

  it('F24. reads the name on stdin, writes salted entries, and never prints or writes the name', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-add-name-'));
    made.push(base);
    const file = path.join(base, 'prints.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [fingerprint('x1', 'quorbalt')] }));

    const one = add(file, ['--id', 'x9', '--about', 'a made-up name', '--mode', 'warn', '--until', 'BAC-1'], 'Quillon\n');
    const two = add(file, ['--id', 'x8', '--about', 'two words'], 'Ada-Lune\n');

    for (const r of [one, two]) {
      expect(r.status, r.stderr).toBe(0);
      expect(`${r.stdout}${r.stderr}`.toLowerCase()).not.toMatch(/quillon|ada|lune/);
    }
    const written = fs.readFileSync(file, 'utf8');
    expect(written.toLowerCase()).not.toMatch(/quillon|ada|lune/);
    const entries = (JSON.parse(written) as { entries: Entry[] }).entries;
    const hash = (e: Entry, form: string) => createHash('sha256').update(Buffer.from(e.salt, 'hex')).update(form, 'utf8').digest('hex');
    const x9 = entries.filter(e => e.id === 'x9');
    expect(x9).toHaveLength(1);
    expect(x9[0]).toMatchObject({ words: 1, mode: 'warn', until: 'BAC-1', about: 'a made-up name' });
    expect(x9[0].sha256).toBe(hash(x9[0], 'quillon'));
    const x8 = entries.filter(e => e.id === 'x8');
    expect(x8.map(e => e.words).sort()).toEqual([1, 2]);
    expect(x8.find(e => e.words === 2)!.sha256).toBe(hash(x8.find(e => e.words === 2)!, 'ada lune'));
    expect(x8.find(e => e.words === 1)!.sha256).toBe(hash(x8.find(e => e.words === 1)!, 'adalune'));
    expect(new Set(entries.map(e => e.salt)).size).toBe(entries.length);
  });

  it('F24. refuses a name given as an argument, and an empty one', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-add-name-'));
    made.push(base);
    const file = path.join(base, 'prints.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [fingerprint('x1', 'quorbalt')] }));
    const before = fs.readFileSync(file, 'utf8');

    // A name on stdin as well, so the refusal is the argument's (sharpened after the mutation bench: C9 survived).
    expect(add(file, ['--id', 'x9', 'Quillon'], 'Zorbel\n').status).toBe(2);
    expect(add(file, ['--id', 'x9'], '  \n').status).toBe(2);
    expect(add(file, ['--id', 'x9', '--mode', 'warn'], 'Quillon\n').status).toBe(2);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });
});

describe('the repository\'s own fingerprints', () => {
  it('every entry is valid, and every warning says until when', () => {
    const file = path.join(__dirname, '../../scripts/private-names.fingerprints.json');
    const prints = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: number; entries: Entry[] };
    expect(prints.version).toBe(1);
    expect(prints.entries.length).toBeGreaterThan(0);
    for (const e of prints.entries) {
      expect(e.salt).toMatch(/^[0-9a-f]{32}$/);
      expect(e.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(['warn', 'block']).toContain(e.mode);
      if (e.mode === 'warn') expect(e.until).toBeTruthy();
    }
  });
});
