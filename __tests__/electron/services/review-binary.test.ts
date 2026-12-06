import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { reviewDiff, fileDiff, resetReviewCache, countsFrom, type ReviewDiff } from '../../../electron/services/git-review';

/**
 * A binary file in the Review page: no lines to count, no text to show, and its size change when git gives one.
 *
 * The Design Reviewer's Review board (2026-12-06): a binary was listed +0 -0, like a file that did not change, and
 * its pane showed git's own line, "Binary files /dev/null and b/x differ", as if it were the patch.
 *
 * How this can fail, written before the code:
 * 1. a binary changed since the base is listed +0 -0 with nothing saying it is binary, so it reads as unchanged;
 * 2. its size change, which git gives ("Bin 1024 -> 1027 bytes" in --stat), is lost, or read the wrong way round;
 * 3. an added or a deleted binary loses the side it does not have: 0 -> 64, 1024 -> 0;
 * 4. a binary renamed unchanged, for which git gives no size ("Bin" alone), is given a made-up one, or is not said
 *    to be binary;
 * 5. an untracked binary is listed +0 -0 without saying so, and one over 512 KB is not even looked at;
 * 6. the pane of a binary, tracked or not, carries git's line as its patch;
 * 7. the pane of an untracked binary over 400 KB says it is "too large to show", which is not why it has no text;
 * 8. in a repository whose configuration asks for colour (color.ui=always), the sizes come wrapped in escape codes
 *    and are lost;
 * 9. a name that holds " | Bin 9 -> 9 bytes", or a line break, moves the sizes onto other files or fakes its own;
 *    and should git's two lists ever disagree in length, a file is given another's size rather than none;
 * 10. a text file is said to be binary, or loses its counts;
 * 11. (the orchestrator, on this PR's finding) in a repository whose configuration asks for colour, the patch of
 *     the whole tree and of one file come back with escape codes around their lines: the pane shows them as text,
 *     and reads no line as added or removed.
 *
 * Real git, real repositories in a temporary folder, the real reviewDiff and fileDiff; and, for the second half of
 * 9, the parser on an output git does not produce.
 */

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-review-binary-')));
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const write = (repo: string, file: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
};
/** Bytes git reads as binary: a NUL in the first 8000. */
const bytes = (n: number, seed = 0) => Buffer.from(Array.from({ length: n }, (_, i) => (i % 7 === 0 ? 0 : 65 + ((i + seed) % 26))));

/** A branch with binaries changed, added, deleted and renamed since main, a text file, and two untracked binaries. */
const repo = path.join(tmp, 'repo');
/** On main, color.ui=always, one binary grown since HEAD. */
const coloured = path.join(tmp, 'coloured');
/** Windows takes neither "|" nor a line break in a file's name. */
const oddNames = process.platform !== 'win32';
const STAT_LIKE = 'x | Bin 9 -> 9 bytes.bin';
const TWO_LINES = 'line\nbreak.bin';

beforeAll(() => {
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'grown.bin', bytes(1024));
  write(repo, 'gone.bin', bytes(1024, 1));
  write(repo, 'moved.bin', bytes(512, 2));
  write(repo, 'notes.txt', 'a\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'checkout', '-qb', 'feat');
  write(repo, 'grown.bin', Buffer.concat([bytes(1024), Buffer.from([0, 1, 2])]));
  git(repo, 'rm', '-q', 'gone.bin');
  git(repo, 'mv', 'moved.bin', 'moved again.bin');
  write(repo, 'added.bin', bytes(64, 3));
  write(repo, 'notes.txt', 'a\nb\n');
  if (oddNames) {
    write(repo, STAT_LIKE, bytes(32, 4));
    write(repo, TWO_LINES, bytes(48, 5));
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'work');
  // Never added: a small binary, and one over the list's 512 KB and the pane's 400 KB.
  write(repo, 'loose.bin', bytes(100, 6));
  write(repo, 'big.bin', bytes(600_000, 7));

  fs.mkdirSync(coloured);
  git(coloured, 'init', '-q', '-b', 'main');
  git(coloured, 'config', 'color.ui', 'always');
  write(coloured, 'grown.bin', bytes(1024));
  write(coloured, 'notes.txt', 'a\n');
  git(coloured, 'add', '-A');
  git(coloured, 'commit', '-qm', 'base');
  write(coloured, 'grown.bin', bytes(2048));
  write(coloured, 'notes.txt', 'a\nb\n');
});

/** The escape character that starts a colour code. */
const ESC = String.fromCharCode(27);

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => resetReviewCache());

const byPath = (diff: ReviewDiff) => new Map(diff.files.map((f) => [f.path, f]));

describe('a binary in the list of what changed', () => {
  it('1, 2. a binary changed since the base is binary, with the sizes git gives', async () => {
    const files = byPath(await reviewDiff(repo));

    expect(files.get('grown.bin')).toEqual({
      path: 'grown.bin', status: 'modified', additions: 0, deletions: 0, binary: { bytes: { before: 1024, after: 1027 } },
    });
  });

  it('3. an added and a deleted binary have 0 on the side they do not have', async () => {
    const files = byPath(await reviewDiff(repo));

    expect(files.get('added.bin')).toEqual({
      path: 'added.bin', status: 'added', additions: 0, deletions: 0, binary: { bytes: { before: 0, after: 64 } },
    });
    expect(files.get('gone.bin')).toEqual({
      path: 'gone.bin', status: 'deleted', additions: 0, deletions: 0, binary: { bytes: { before: 1024, after: 0 } },
    });
  });

  it('4. a binary renamed unchanged is binary, with no size git did not give', async () => {
    const files = byPath(await reviewDiff(repo));

    expect(files.get('moved again.bin')).toEqual({
      path: 'moved again.bin', status: 'renamed', additions: 0, deletions: 0, binary: {},
    });
  });

  it('5. an untracked binary is binary, whatever its size', async () => {
    const files = byPath(await reviewDiff(repo));

    expect(files.get('loose.bin')).toEqual({
      path: 'loose.bin', status: 'untracked', additions: 0, deletions: 0, binary: { bytes: { before: 0, after: 100 } },
    });
    expect(files.get('big.bin')).toEqual({
      path: 'big.bin', status: 'untracked', additions: 0, deletions: 0, binary: { bytes: { before: 0, after: 600_000 } },
    });
  });

  it('8. a repository that asks for colour keeps the sizes', async () => {
    const files = byPath(await reviewDiff(coloured));

    expect(files.get('grown.bin')?.binary).toEqual({ bytes: { before: 1024, after: 2048 } });
  });

  it.skipIf(!oddNames)('9. a name that holds a stat line or a line break keeps its own size, and moves no other', async () => {
    const files = byPath(await reviewDiff(repo));

    expect(files.get(STAT_LIKE)?.binary).toEqual({ bytes: { before: 0, after: 32 } });
    expect(files.get(TWO_LINES)?.binary).toEqual({ bytes: { before: 0, after: 48 } });
    expect(files.get('grown.bin')?.binary).toEqual({ bytes: { before: 1024, after: 1027 } });
    expect(files.get('added.bin')?.binary).toEqual({ bytes: { before: 0, after: 64 } });
  });

  it('9. when git\'s two lists disagree in length, no file is given another\'s size', () => {
    // Two numstat records, one --stat line, then the summary.
    const out = '-\t-\ta.bin\0-\t-\tb.bin\0 b.bin | Bin 1 -> 2 bytes\n 2 files changed, 0 insertions(+), 0 deletions(-)\n';

    expect(countsFrom(out)).toEqual([
      { path: 'a.bin', additions: 0, deletions: 0, binary: {} },
      { path: 'b.bin', additions: 0, deletions: 0, binary: {} },
    ]);
  });

  it('10. a text file is not binary, and keeps its counts', async () => {
    const files = byPath(await reviewDiff(repo));

    expect(files.get('notes.txt')).toEqual({ path: 'notes.txt', status: 'modified', additions: 1, deletions: 0 });
  });
});

describe('the pane of a binary', () => {
  it('6. a tracked binary is said to be binary, with its sizes, and no patch', async () => {
    expect(await fileDiff(repo, 'grown.bin', 'main')).toEqual({ patch: '', binary: { bytes: { before: 1024, after: 1027 } } });
    expect(await fileDiff(repo, 'gone.bin', 'main')).toEqual({ patch: '', binary: { bytes: { before: 1024, after: 0 } } });
  });

  it('4, 6. a binary renamed unchanged is binary, with no size', async () => {
    expect(await fileDiff(repo, 'moved again.bin', 'main')).toEqual({ patch: '', binary: {} });
  });

  it('6. an untracked binary is said to be binary, with its size, and no patch', async () => {
    expect(await fileDiff(repo, 'loose.bin', 'main')).toEqual({ patch: '', binary: { bytes: { before: 0, after: 100 } } });
  });

  it('7. an untracked binary over 400 KB is binary, not too large to show', async () => {
    expect(await fileDiff(repo, 'big.bin', 'main')).toEqual({ patch: '', binary: { bytes: { before: 0, after: 600_000 } } });
  });

  it('8. a repository that asks for colour keeps the sizes', async () => {
    expect(await fileDiff(coloured, 'grown.bin')).toEqual({ patch: '', binary: { bytes: { before: 1024, after: 2048 } } });
  });
});

describe('a patch in a repository that asks for colour', () => {
  it('11. the patch of one file has no colour code, and its added line reads as one', async () => {
    const { patch } = await fileDiff(coloured, 'notes.txt');

    expect(patch).not.toContain(ESC);
    expect(patch.split('\n')).toContain('+b');
  });

  it('11. the patch of the whole tree has no colour code, and its added line reads as one', async () => {
    const { patch } = await reviewDiff(coloured);

    expect(patch).not.toContain(ESC);
    expect(patch.split('\n')).toContain('+b');
  });
});
