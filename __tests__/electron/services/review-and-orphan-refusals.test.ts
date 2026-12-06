import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { repoSummary, reviewDiff, fileDiff, resetReviewCache } from '../../../electron/services/git-review';
import { removeOrphanFolders } from '../../../electron/services/orphan-folders';
import { Refusal } from '../../../electron/utils/answer-error';
import { cannotSymlink } from '../../setup/symlink-privilege';

/**
 * The sentences git-review.ts and orphan-folders.ts mean, thrown so that the channels answering them pass them word
 * for word (a Refusal, utils/answer-error.ts), where a machine's error gets the channel's own sentence.
 *
 * How this can fail, written before the code:
 * 1. a sentence of theirs thrown as a plain error: the channel then answers its own sentence instead, and the Review
 *    page loses "not a git repository", "invalid path" or "invalid base branch", Settings loses "a removal is already
 *    under way";
 * 2. its words changed on the way: the Review page and the tests of git-review read them as they are.
 *
 * Real git, a real repository, a plain folder and a link in a temporary folder; the real services.
 */

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-review-refusals-')));
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

const repo = path.join(tmp, 'repo');
const plain = path.join(tmp, 'plain');
const nowhere = path.join(tmp, 'nowhere');

beforeAll(() => {
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, 'file.txt'), 'hello\n');
  fs.mkdirSync(path.join(tmp, 'outside'));
  fs.writeFileSync(path.join(tmp, 'outside', 'secret.txt'), 'outside\n');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  if (!cannotSymlink()) fs.symlinkSync('../outside', path.join(repo, 'dir-out'));
});

afterAll(async () => {
  await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(() => {
  resetReviewCache();
});

/** The words of what `run` threw, which must be a Refusal. */
async function refusalOf(run: () => Promise<unknown>): Promise<string> {
  const thrown = await run().then(() => undefined, (err: unknown) => err);
  expect(thrown).toBeInstanceOf(Refusal);
  return (thrown as Error).message;
}

/** [what is asked, the call, the words it must refuse in]. */
const REVIEW: Array<[string, () => Promise<unknown>, string]> = [
  ['a summary of a folder that is not there', () => repoSummary(nowhere), 'no such directory'],
  ['a summary of a folder that is no repository', () => repoSummary(plain), 'not a git repository'],
  ['the changes of a folder that is not there', () => reviewDiff(nowhere), `path does not exist: ${nowhere}`],
  ['the changes against a base branch git could read as an option', () => reviewDiff(repo, { baseBranch: '--output=/tmp/x' }), 'invalid base branch: --output=/tmp/x'],
  ['the changes of a folder that is no repository', () => reviewDiff(plain), 'not a git repository'],
  ['a file whose name git could read as an option', () => fileDiff(repo, '-x'), 'invalid path'],
  ['a file outside the repository', () => fileDiff(repo, '../outside/secret.txt'), 'invalid path'],
  ['a file of a folder that is no repository', () => fileDiff(plain, 'file.txt'), 'not a git repository'],
];

describe('1, 2. what git-review means, thrown as a Refusal in its own words', () => {
  it.each(REVIEW)('%s', async (_what, run, words) => {
    expect(await refusalOf(run)).toBe(words);
  });

  it.skipIf(cannotSymlink())('a file reached through a linked folder that points out of the repository', async () => {
    expect(await refusalOf(() => fileDiff(repo, 'dir-out/secret.txt'))).toBe('invalid path');
  });
});

describe('1, 2. a second removal of the folders no agent owns, while one is under way', () => {
  it('is refused with a Refusal in the same words, and the first one ends', async () => {
    const scope = { projects: [], owned: [], paths: [path.join(tmp, 'gone')], processCwds: async () => [] };
    const first = removeOrphanFolders(scope);
    expect(await refusalOf(() => removeOrphanFolders(scope))).toBe('a removal is already under way');
    await expect(first).resolves.toMatchObject({ removed: 0 });
  });
});
