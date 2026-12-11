/**
 * A private GitHub repository for a project, without leaving Tars (electron/services/project-git.ts
 * createGithubRepository and githubRepoName; FRO-870, the owner's 2.0.8). Until then the first run said "No remote:
 * add one, for instance gh repo create --source . --push" and sent the user to a shell.
 *
 * How it fails, written before the code:
 * 1. Any folder the window names is published: only one of Tars's projects, never the home folder or a root, else
 *    `not-a-project`, and gh is never run.
 * 2. A folder with no repository, or no first commit, reaches gh, which fails with its own words after creating an
 *    empty repository on GitHub: refused first, `not-a-repository`, gh never run.
 * 3. A project that already has a remote gets a second repository, or gh's "remote origin already exists" after the
 *    repository was created: refused first, `has-remote`, naming the remote.
 * 4. gh missing or signed out reads as any failure: `gh-missing` (saying how to install it on this system) and
 *    `gh-signed-out`, before anything is created.
 * 5. The name is whatever the folder is called: a name GitHub refuses ("My App (v2)"), a name gh reads as an option
 *    ("-rf", "--help"), one with nothing left ("..."). It is the folder's name cut to what GitHub takes
 *    (letters, digits, '.', '_', '-'; runs of anything else become one '-'; no '-' or '.' first or last; 100 at
 *    most), and refused as `invalid-name` when nothing is left.
 * 6. The command goes through a shell, or with a name a shell would split: execFile with an argv, exactly
 *    `repo create <name> --private --source . --push`, in the project's folder. Private, always.
 * 7. gh's failure is shown raw, several lines, or not at all: one sentence from its own words.
 * 8. Created but not pushed reads as success, or as nothing created: `push-failed`, naming the repository that
 *    exists now.
 * 9. Success says nothing the window can show: the repository (owner/name) and its URL, read back from the remote
 *    gh added.
 * And from the Audit's gate of #889 (at e07e56efa3), confirmed by the orchestrator, before the code:
 * 10. Created but not pushed leaves the user with no way to finish: the sentence gives the command that does,
 *     `git push -u <remote> <branch>`, with the project's real branch. And the next try, refused because the remote
 *     is there now, says the same while that branch was never pushed to it; once it was, it does not.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createGithubRepository, githubRepoName, type ProjectGitOptions } from '../../../electron/services/project-git';

vi.setConfig({ testTimeout: 60_000 });

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim();
let root: string;
let projects: Set<string>;
let opts: ProjectGitOptions;
let calls: string;

function folder(name: string): string {
  const p = path.join(root, name);
  fs.mkdirSync(p, { recursive: true });
  projects.add(p);
  return p;
}

function repository(name: string): string {
  const p = folder(name);
  git(p, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(p, 'index.js'), 'console.log(1)\n');
  git(p, 'add', '-A');
  git(p, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'one');
  return p;
}

/**
 * A stand-in gh: `auth status` as the real one words it (gh 2.88.1), and `repo create` as it behaves: a remote
 * origin on github.com added, then the push (to a bare repository standing in for GitHub). Each call recorded.
 * GH_AUTH: in | out. GH_CREATE: ok | exists | push-fails.
 */
function standInGh(auth: 'in' | 'out', create: 'ok' | 'exists' | 'push-fails' = 'ok'): string {
  const file = path.join(root, `gh-${auth}-${create}`);
  const remotes = path.join(root, 'github');
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
if (args[0] === 'auth' && args[1] === 'status') {
  if (${JSON.stringify(auth)} === 'in') { process.stderr.write('github.com\\n  ✓ Logged in to github.com account octocat (keyring)\\n'); process.exit(0); }
  process.stderr.write('You are not logged into any GitHub hosts. To log in, run: gh auth login\\n'); process.exit(1);
}
if (args[0] === 'repo' && args[1] === 'create') {
  const name = args[2];
  if (${JSON.stringify(create)} === 'exists') { process.stderr.write('GraphQL: Name already exists on this account (createRepository)\\n'); process.exit(1); }
  const bare = path.join(${JSON.stringify(remotes)}, name + '.git');
  fs.mkdirSync(bare, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', bare]);
  process.stdout.write('✓ Created repository octocat/' + name + ' on github.com\\n  https://github.com/octocat/' + name + '\\n');
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/octocat/' + name + '.git']);
  process.stdout.write('✓ Added remote https://github.com/octocat/' + name + '.git\\n');
  if (${JSON.stringify(create)} === 'push-fails') { process.stderr.write('error: failed to push some refs to \\'https://github.com/octocat/' + name + '.git\\'\\nfailed to run git: exit status 1\\n'); process.exit(1); }
  execFileSync('git', ['config', 'remote.origin.pushurl', bare]);
  execFileSync('git', ['push', '-q', '-u', 'origin', 'HEAD']);
  process.stdout.write('✓ Pushed commits to https://github.com/octocat/' + name + '.git\\n');
  process.exit(0);
}
process.exit(2);
`, { mode: 0o755 });
  return file;
}

const ghCalls = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const creates = () => ghCalls().filter(c => c.args[0] === 'repo');

beforeEach(() => {
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-project-github-')));
  calls = path.join(root, 'gh-calls.jsonl');
  projects = new Set();
  opts = { isProject: p => projects.has(p), gh: path.join(root, 'no-gh-here', 'gh') };
});

describe('the repository name', () => {
  it('5. is the folder\'s, cut to what GitHub takes, and never an option', () => {
    expect(githubRepoName('my-app')).toBe('my-app');
    expect(githubRepoName('My App (v2)')).toBe('My-App-v2');
    expect(githubRepoName('-rf')).toBe('rf');
    expect(githubRepoName('--help')).toBe('help');
    expect(githubRepoName('.hidden')).toBe('hidden');
    expect(githubRepoName('café')).toBe('caf');
    expect(githubRepoName('a_b.c')).toBe('a_b.c');
    expect(githubRepoName('x'.repeat(150))).toBe('x'.repeat(100));
    expect(githubRepoName('...')).toBeNull();
    expect(githubRepoName('')).toBeNull();
    expect(githubRepoName('日本')).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('a private GitHub repository for a project', () => {
  it('1. refuses a folder that is not a project, the home folder, and runs no gh', async () => {
    const stranger = path.join(root, 'stranger');
    fs.mkdirSync(stranger);
    const gh = standInGh('in');
    expect(await createGithubRepository(stranger, { ...opts, gh })).toMatchObject({ success: false, code: 'not-a-project' });
    expect(await createGithubRepository(os.homedir(), { ...opts, gh, isProject: () => true })).toMatchObject({ success: false, code: 'not-a-project' });
    expect(ghCalls()).toEqual([]);
  });

  it('2. refuses a plain folder and a repository with no commit, and runs no gh', async () => {
    const gh = standInGh('in');
    const plain = folder('plain');
    expect(await createGithubRepository(plain, { ...opts, gh })).toMatchObject({ success: false, code: 'not-a-repository', error: expect.stringMatching(/repository/) });
    const empty = folder('empty');
    git(empty, 'init', '-q', '-b', 'main');
    expect(await createGithubRepository(empty, { ...opts, gh })).toMatchObject({ success: false, code: 'not-a-repository', error: expect.stringMatching(/first commit/) });
    expect(creates()).toEqual([]);
  });

  it('3. refuses a project that has a remote, naming it', async () => {
    const gh = standInGh('in');
    const p = repository('remoted');
    git(p, 'remote', 'add', 'upstream', 'https://gitlab.example.com/a/b.git');
    const r = await createGithubRepository(p, { ...opts, gh });
    expect(r).toMatchObject({ success: false, code: 'has-remote', error: expect.stringContaining('upstream') });
    expect(creates()).toEqual([]);
  });

  it('4. says gh is missing, with how to install it, or signed out, before anything is created', async () => {
    const p = repository('app');
    const missing = await createGithubRepository(p, opts);
    expect(missing).toMatchObject({ success: false, code: 'gh-missing' });
    expect(!missing.success && missing.error).toMatch(process.platform === 'darwin' ? /brew install gh/ : /GitHub CLI/);
    expect(await createGithubRepository(p, { ...opts, gh: standInGh('out') })).toMatchObject({ success: false, code: 'gh-signed-out', error: expect.stringMatching(/not signed in/) });
    expect(creates()).toEqual([]);
  });

  it('5. refuses a folder whose name leaves nothing GitHub takes', async () => {
    const p = repository('...');
    expect(await createGithubRepository(p, { ...opts, gh: standInGh('in') })).toMatchObject({ success: false, code: 'invalid-name' });
    expect(creates()).toEqual([]);
  });

  it('6, 9. runs gh repo create, private, by argv in the project, and says the repository and its URL', async () => {
    const p = repository('My App (v2)');
    const r = await createGithubRepository(p, { ...opts, gh: standInGh('in') });
    expect(r).toEqual({ success: true, repository: 'octocat/My-App-v2', url: 'https://github.com/octocat/My-App-v2' });
    expect(creates()).toEqual([{ args: ['repo', 'create', 'My-App-v2', '--private', '--source', '.', '--push'], cwd: p }]);
    expect(git(p, 'remote', 'get-url', 'origin')).toBe('https://github.com/octocat/My-App-v2.git');
    expect(git(path.join(root, 'github', 'My-App-v2.git'), 'rev-parse', 'main')).toBe(git(p, 'rev-parse', 'HEAD'));
  });

  it('7. gh\'s refusal in one sentence of its own words', async () => {
    const p = repository('taken');
    const r = await createGithubRepository(p, { ...opts, gh: standInGh('in', 'exists') });
    expect(r).toMatchObject({ success: false, code: 'failed' });
    expect(!r.success && r.error).toBe('GitHub did not create the repository: Name already exists on this account.');
  });

  it('8. created but not pushed: push-failed, naming the repository that exists now', async () => {
    const p = repository('half');
    const r = await createGithubRepository(p, { ...opts, gh: standInGh('in', 'push-fails') });
    expect(r).toMatchObject({ success: false, code: 'push-failed' });
    expect(!r.success && r.error).toMatch(/^The private repository octocat\/half was created on GitHub, but the push failed: failed to push some refs/);
    expect(!r.success && r.error.split('\n')).toHaveLength(1);
  });

  it('10. a push that failed: the command that finishes it, now and at the next try, with the real branch', async () => {
    const p = repository('half2');
    git(p, 'branch', '-m', 'main', 'trunk');
    const r = await createGithubRepository(p, { ...opts, gh: standInGh('in', 'push-fails') });
    expect(r).toMatchObject({ success: false, code: 'push-failed', finish: 'git push -u origin trunk' });
    expect(!r.success && r.error).toMatch(/Finish it with git push -u origin trunk\.$/);
    const again = await createGithubRepository(p, { ...opts, gh: standInGh('in') });
    expect(again).toMatchObject({ success: false, code: 'has-remote', finish: 'git push -u origin trunk' });
    expect(!again.success && again.error).toContain('origin (https://github.com/octocat/half2.git)');
    expect(!again.success && again.error).toMatch(/never pushed to it: finish it with git push -u origin trunk\.$/);
    expect(!again.success && again.error.split('\n')).toHaveLength(1);
  });

  it('10. a remote its branch was pushed to, or one off GitHub: no push command', async () => {
    const p = repository('whole');
    expect(await createGithubRepository(p, { ...opts, gh: standInGh('in') })).toMatchObject({ success: true });
    const again = await createGithubRepository(p, { ...opts, gh: standInGh('in') });
    expect(again).toMatchObject({ success: false, code: 'has-remote' });
    expect(!again.success && again.error).not.toMatch(/git push/);
    expect(again).not.toHaveProperty('finish');
    const off = repository('elsewhere');
    git(off, 'remote', 'add', 'origin', 'https://gitlab.example.com/a/b.git');
    const r = await createGithubRepository(off, { ...opts, gh: standInGh('in') });
    expect(!r.success && r.error).not.toMatch(/git push/);
  });
});
