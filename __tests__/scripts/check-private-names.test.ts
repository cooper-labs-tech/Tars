import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * `npm run check:names`, run on throwaway git repositories and never on this
 * one, with the list of names written beside each, outside its tree. The names
 * here are made up: the real list lives outside the repository
 * (~/.tars-private/private-names.txt), so that no file in it publishes a name,
 * not even as a fingerprint (the Audit's B on #898).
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
 * 6. An entry that is not made of words (an e-mail address) is not found as
 *    written, in any case.
 * 7. The report repeats the name it found, so it cannot be pasted into a PR.
 * 8. Without the list, the check passes in silence (F16).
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
 * 15. A character whose lowercase is longer (U+0130, a capital I with a dot)
 *     shifts every position after it, so a name after it is missed or
 *     reported one character off.
 * And BAC-674's guard (HQ's ask of 11/12; written before the code for fingerprints, and moved onto the private list
 * after the Audit's B on #898: no fingerprint is published, reports/check-names/PLAN.md and reports/audit-898.md):
 * F16. Without the private list the check passes, or says only "nothing checked" and exits 0: it fails (exit 2) saying
 *     "no private list: names not checked", and only `--no-list`, for a place that cannot have the list, exits 0, with
 *     a plain NOT CHECKED line and never the word clean.
 * F17. A listed name is missed in one of its spellings: any case, an accent, a dash, an underscore, a space,
 *     camelCase, SCREAMING_CASE, a plural, a path; a two-word name separated any of those ways, or glued.
 * F18. The report prints the name, or the words around it: it gives the place and the list's line, and nothing of
 *     the line it stands in; in a path, the whole segment holding it is masked.
 * F19. A name marked `[warn until <ticket>]` fails, or says nothing: it passes (exit 0) with a WARNING line naming the
 *     list's line, its ticket and how many files hold it, and every place. An unmarked name fails.
 * F20. A list line that cannot be read for sure is taken for a name, or skipped: a bracket that is not
 *     `[warn until <ticket>]`, or a mark with no name after it, stops the check (exit 2), nothing said clean.
 * F21. A pull request's commit messages are not read: --commits <range> reads `git log` of the range, and a name in a
 *     message outside it is not reported.
 * F22. A pull request's body is not read: --text <file> reads any file given.
 * F23. A name inside another word is reported ("quillons" is a plural, "squillon" is not).
 * F24. The script that adds a name takes it as an argument (it would stay in the shell's history), prints it, or leaves
 *     the list readable by others: it reads the name on stdin only, appends it to the private list, which it keeps at
 *     0600 in a 0700 folder, and prints neither.
 * F25. Digits are dropped from a name: "1212-quillon" taken for "quillon", an ordinary word elsewhere. Digits are a
 *     word of their own, so "1212 quillon" is found, glued or cut, and the word alone is not.
 * F26. The words around a name tell it ("server-***-fetching", "...ize"): F18 prints none.
 */

const SCRIPT = path.join(__dirname, '../../scripts/check-private-names.mjs');
const MODULE = path.join(__dirname, '../../scripts/name-words.mjs');
const ADD = path.join(__dirname, '../../scripts/add-private-name.mjs');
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
 * A git repository holding a copy of the script and its module at scripts/, `added` staged and `loose` left unadded.
 * The list of names goes in `base`, outside the tree.
 */
function tree(added: Record<string, string | Buffer>, loose: Record<string, string> = {}, parent = 'tree', init = true): Tree {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-check-names-'));
  made.push(base);
  const root = path.join(base, parent);
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(root, 'scripts', 'check-private-names.mjs'));
  if (fs.existsSync(MODULE)) fs.copyFileSync(MODULE, path.join(root, 'scripts', 'name-words.mjs'));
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

  it('6. finds an entry that is not made of words as written, in any case', () => {
    const t = tree({ 'src/a.ts': "const to = 'Z.Quill@Example.org';\n", 'src/b.ts': "const to = 'z.quill@example.org.au';\nconst not = 'zquill@example.org';\n" });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['z.quill@example.org']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:`);
    expect(r.out).toContain(`${path.join('src', 'b.ts')}:1:`);
    expect(r.out).not.toContain(`${path.join('src', 'b.ts')}:2:`);
  });

  it('7. shows where a name is without repeating it', () => {
    const t = tree({ 'src/a.ts': "const home = '/Users/zelda/x'; // Zelda's, mailed to z.quill@example.org\n" });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda', 'z.quill@example.org']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:`);
    expect(r.out.toLowerCase()).not.toContain('zelda');
    expect(r.out.toLowerCase()).not.toContain('quill');
  });

  it('8. F16. without the list, fails saying names were not checked; --no-list says NOT CHECKED and passes', () => {
    const t = tree({ 'src/a.ts': 'Zelda\n' });
    const absent = { TARS_PRIVATE_NAMES: path.join(t.base, 'absent.txt') };

    const r = check(t, absent);
    const n = check(t, absent, ['--no-list']);

    expect(r.status, r.out).toBe(2);
    expect(r.out).toContain('no private list: names not checked');
    expect(r.out).toContain(path.join(t.base, 'absent.txt'));
    expect(r.out).not.toMatch(/clean/i);
    expect(n.status, n.out).toBe(0);
    expect(n.out).toMatch(/^NOT CHECKED/m);
    expect(n.out).not.toMatch(/clean/i);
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
    // The three files, the loose note, the script's own copy and its module.
    expect(r.out).toMatch(/\b6 files\b/);
    expect(r.out).toMatch(/clean/i);
  });

  it('14. reports a name in a file\'s path, its segment masked, and the line', () => {
    const t = tree({
      'e2e/zelda-answers.spec.ts': 'export {};\n',
      'docs/zelda/notes.md': '# notes\nasked by Zelda\n',
      'src/a.ts': 'export {};\n',
    });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(path.join('e2e', '*'.repeat('zelda-answers.spec.ts'.length)));
    expect(r.out).toContain(`${path.join('docs', '*****', 'notes.md')}:2:10`);
    expect(r.out.toLowerCase()).not.toContain('zelda');
  });

  it('15. gives the right column for a name after a character whose lowercase is longer', () => {
    const t = tree({ 'src/a.ts': `// ${String.fromCharCode(0x130)} Zelda here\n` });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Zelda']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:6`);
  });
});

describe('check:names, BAC-674\'s guard on the private list', () => {
  it('F17. every spelling of a listed name, one word or two', () => {
    const one = [
      'const quillon = 1;', 'QUILLON_HOME', 'seedQuillonProject()', 'quillon_turn', '-Users-quillon-tars',
      'Quillons were here', 'Quíllòn with accents', 'the path /Users/Quillon/x', "const t = 'fatal\\nquillon';",
    ];
    const two = ['Ada Lune', 'ada-lune', 'ADA_LUNE', 'adaLune', 'AdaLune()', 'adalune', 'ádá  lune'];
    const t = tree({ 'src/one.ts': one.join('\n') + '\n', 'src/two.ts': two.join('\n') + '\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['Quillon', 'Ada Lune']) });

    expect(r.status, r.out).toBe(1);
    for (let n = 1; n <= one.length; n++) expect(r.out).toContain(`${path.join('src', 'one.ts')}:${n}:`);
    for (let n = 1; n <= two.length; n++) expect(r.out).toContain(`${path.join('src', 'two.ts')}:${n}:`);
  });

  it('F18. F26. the place and the list\'s line, nothing of the words around it', () => {
    const t = tree({ 'rules/server-quillon-fetching.md': 'Restructure to quillonize: run in quillon, then wait.\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['# a comment', 'quillon']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).not.toMatch(/quillon|ize|fetching|Restructure|wait/i);
    expect(r.out).toContain(`${path.join('rules', '*'.repeat('server-quillon-fetching.md'.length))}:1:35`);
    expect(r.out).toContain('list line 2');
  });

  it('F19. a name marked warn passes with a WARNING; an unmarked one fails', () => {
    const files = { 'src/a.ts': 'Quillon\n', 'src/b.ts': 'quillon too\n' };
    const warn = tree(files);
    const block = tree(files);

    const w = check(warn, { TARS_PRIVATE_NAMES: names(warn, ['[warn until BAC-1] quillon']) });
    const b = check(block, { TARS_PRIVATE_NAMES: names(block, ['quillon']) });

    expect(w.status, w.out).toBe(0);
    expect(w.out).toMatch(/WARNING list line 1 \(until BAC-1\): found in 2 files, not blocking/);
    expect(w.out).toContain(`${path.join('src', 'b.ts')}:1:1`);
    expect(w.out.toLowerCase()).not.toContain('quillon');
    expect(w.out).not.toMatch(/\bclean\b/i);
    expect(b.status, b.out).toBe(1);
  });

  it('F20. a list line that cannot be read for sure stops the check', () => {
    for (const bad of ['[warn] quillon', '[warn until ] quillon', '[block until BAC-1] quillon', '[warn until BAC-1]', '[warn until BAC-1 quillon']) {
      const t = tree({ 'src/a.ts': 'export {};\n' });
      const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['zelda', bad]) });
      expect([bad, r.status]).toEqual([bad, 2]);
      expect(r.out).toContain('list line 2');
      expect(r.out).not.toMatch(/clean/i);
      expect(r.out.toLowerCase()).not.toContain('quillon');
    }
  });

  it('F21. --commits reads the messages of a range, and only those', () => {
    const t = tree({ 'src/a.ts': 'export {};\n' });
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.org', ...args], { cwd: t.root, env: cleanEnv(), encoding: 'utf8' });
    git('commit', '-q', '-m', 'chore: asked by Quillon long ago');
    const base = git('rev-parse', 'HEAD').stdout.trim();
    git('commit', '-q', '--allow-empty', '-m', 'feat: a clean subject\n\nAnd a body that names quillon once.');
    git('commit', '-q', '--allow-empty', '-m', 'fix: nothing here');

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['quillon']) }, ['--commits', `${base}..HEAD`]);

    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/commit [0-9a-f]{10}:3:/);
    expect(r.out).not.toContain(base.slice(0, 10));
    expect(r.out.toLowerCase()).not.toContain('quillon');
  });

  it('F22. --text reads a file given, such as a pull request\'s body', () => {
    const t = tree({ 'src/a.ts': 'export {};\n' });
    const body = path.join(t.base, 'body.txt');
    fs.writeFileSync(body, '## Why\n\nQuillon asked for it.\n');

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['quillon']) }, ['--text', body]);

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${body}:3:`);
  });

  it('F23. a plural is the name, another word holding it is not', () => {
    const t = tree({ 'src/a.ts': 'the quillons\n', 'src/b.ts': 'a squillon and quillonade\n' });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['quillon']) });

    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`${path.join('src', 'a.ts')}:1:`);
    expect(r.out).not.toContain(path.join('src', 'b.ts'));
  });

  it('F25. digits are a word of a name, and the word alone is not the name', () => {
    const t = tree({
      'src/a.ts': "const p = '/Users/you/1212-quillon';\n", 'src/b.ts': 'project1212Quillon\n', 'src/c.ts': 'QUILLON_1212\n',
      'src/d.ts': 'a quillon, alone, is a word\n', 'src/e.ts': 'the 1212quillon folder\n',
    });

    const r = check(t, { TARS_PRIVATE_NAMES: names(t, ['1212-quillon']) });

    expect(r.status, r.out).toBe(1);
    for (const f of ['a.ts', 'b.ts', 'e.ts']) expect(r.out).toContain(`${path.join('src', f)}:1:`);
    expect(r.out).not.toContain(path.join('src', 'c.ts'));
    expect(r.out).not.toContain(path.join('src', 'd.ts'));
  });
});

describe('add-private-name.mjs, adding a name', () => {
  const add = (list: string, args: string[], input: string) =>
    spawnSync(process.execPath, [ADD, ...args], { input, encoding: 'utf8', env: cleanEnv({ TARS_PRIVATE_NAMES: list }) });

  it('F24. reads the name on stdin, appends it to the private list at 0600, and prints none of it', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-add-name-'));
    made.push(base);
    const list = path.join(base, 'private', 'private-names.txt');

    const one = add(list, [], 'Quillon\n');
    const two = add(list, ['--warn-until', 'BAC-1'], 'Ada Lune\n');
    const again = add(list, [], 'quillon\n');

    for (const r of [one, two, again]) {
      expect(r.status, r.stderr).toBe(0);
      expect(`${r.stdout}${r.stderr}`.toLowerCase()).not.toMatch(/quillon|ada|lune/);
    }
    expect(fs.readFileSync(list, 'utf8')).toBe('Quillon\n[warn until BAC-1] Ada Lune\n');
    if (process.platform !== 'win32') {
      expect(fs.statSync(list).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(list)).mode & 0o777).toBe(0o700);
    }
    const t = tree({ 'src/a.ts': 'adaLune\n' });
    expect(check(t, { TARS_PRIVATE_NAMES: list }).status).toBe(0);
    expect(check(t, { TARS_PRIVATE_NAMES: list }).out).toMatch(/WARNING list line 2 \(until BAC-1\)/);
  });

  it('F24. a list that was readable by others is 0600 once a name is added (sharpened after the mutation bench: B12 survived)', () => {
    if (process.platform === 'win32') return;
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-add-name-'));
    made.push(base);
    const list = path.join(base, 'private-names.txt');
    fs.writeFileSync(list, 'zelda\n', { mode: 0o644 });
    fs.chmodSync(list, 0o644);

    expect(add(list, [], 'Quillon\n').status).toBe(0);
    expect(fs.statSync(list).mode & 0o777).toBe(0o600);
  });

  it('F24. refuses a name given as an argument, and an empty one', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-add-name-'));
    made.push(base);
    const list = path.join(base, 'private-names.txt');
    fs.writeFileSync(list, 'zelda\n', { mode: 0o600 });

    // A name on stdin as well, so the refusal is the argument's (sharpened after the mutation bench: C9 survived).
    expect(add(list, ['Quillon'], 'Zorbel\n').status).toBe(2);
    expect(add(list, [], '  \n').status).toBe(2);
    expect(add(list, ['--warn-until'], 'Quillon\n').status).toBe(2);
    expect(add(list, [], 'one\ntwo\n').status).toBe(2);
    expect(fs.readFileSync(list, 'utf8')).toBe('zelda\n');
  });
});
