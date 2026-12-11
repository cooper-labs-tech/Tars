import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildFullPath } from '../utils/path-builder';
import { safeGit, safeGitEnv } from '../utils/safe-git';
import { probeVersion } from '../core/version-probe';
import { resolveCliBinary, withPath } from '../platform';
import { githubRepoOf } from './github-watch';

/**
 * A project's git, for the first run (QA's fresh-install report, B4 and W4; Tars-Frontend's first-run-window.md):
 * making a plain folder a repository (project:gitInit), and saying what PR delivery still lacks
 * (project:readiness). A new user's folder is usually not a repository: New team then failed every member that asks
 * for a worktree, and nothing checked a remote or whether `gh` is signed in, so the workflow's agents could not open
 * a PR.
 *
 * Every git command goes through safeGit (utils/safe-git.ts), as every other git call of the main process on a
 * project: an argv, never a shell string, and no program a configuration names (hooks, clean filters, commit signing:
 * the Audit's M2 on #584). gh is run by name, an argv too. The folder is one of Tars's projects, checked by the
 * caller's `isProject`, never the home folder or a filesystem root.
 */

export interface ProjectGitOptions {
  /** Whether the folder is one of Tars's projects (projects.json, or an agent's project). */
  isProject: (projectPath: string) => boolean;
  /** The gh to run: by name, found on the shell's PATH, unless a test names another. */
  gh?: string;
  /** Added to the environment the commands run with (PATH: the one gh and git are found on). */
  env?: Record<string, string | undefined>;
}

export type GitInitResult =
  /** `identity`: `yours` when git had one, `tars` when the first commit alone was signed "Tars", nothing written to a config. */
  | { success: true; branch: string; commit: string; files: number; identity: 'yours' | 'tars' }
  | { success: false; error: string; code: 'not-a-project' | 'already-a-repository' | 'git-missing' | 'failed' };

/** gh, from its own words, not its exit code alone. `account`: the GitHub login it names. */
export interface GhState { installed: boolean; signedIn: boolean | null; account: string | null; error: string | null }

/** What a project lacks for PR delivery, in the order the user fixes it. */
export type ProjectMissing = 'git' | 'repository' | 'commit' | 'remote' | 'gh' | 'gh-sign-in';

export type ProjectReadiness =
  | {
      success: true;
      projectPath: string;
      git: { installed: boolean; repository: boolean; hasCommit: boolean; branch: string | null };
      /** origin, else the first remote; `github`: its owner/repo when it is on GitHub, which gh's PRs need. */
      remote: { name: string; url: string; github: string | null } | null;
      gh: GhState;
      missing: ProjectMissing[];
    }
  | { success: false; error: string; code: 'not-a-project' };

/** The identity the first commit alone carries when git has none: never written to any config. */
const TARS_IDENTITY = ['-c', 'user.name=Tars', '-c', 'user.email=tars@localhost'];

interface Ran { code: number | null; stdout: string; stderr: string; missing: boolean }

/** The identity the user may have set in Tars's environment, which safeGit hands git only when named. */
function identityEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
    const v = process.env[k];
    if (v) out[k] = v;
  }
  return out;
}

/**
 * Whether git is there: its version asked through probeVersion (core/version-probe.ts), as every `--version` probe of
 * the main process, so the quit ends it (QA's gate of the 2.0.7 train, version-probe.test.ts case 6), with the PATH
 * safeGit hands git. Only git's absence counts, as it did through safeGit: one that answers late or badly is git all
 * the same, and the calls after it say what is wrong.
 */
async function gitThere(opts: ProjectGitOptions): Promise<boolean> {
  const env = safeGitEnv(process.env, { LC_ALL: 'C', ...(opts.env as Record<string, string> | undefined) });
  // Windows resolves the binary before it starts (platform/cli-binary.ts): none on the PATH is git's absence.
  if (process.platform === 'win32' && !resolveCliBinary('git', env, process.platform).ok) return false;
  try {
    await probeVersion('git', env, 30_000);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** git through safeGit, its answer read as run() reads one: the exit code, the outputs, and whether git is missing. */
function runGit(args: string[], cwd: string, opts: ProjectGitOptions, timeout = 30_000): Promise<Ran> {
  const env = { LC_ALL: 'C', ...identityEnv(), ...(opts.env as Record<string, string> | undefined) };
  return safeGit(cwd, args, { env, timeout }).then(
    r => ({ code: 0, stdout: r.stdout, stderr: r.stderr, missing: false }),
    (err: NodeJS.ErrnoException & { stdout?: string; stderr?: string }) => ({
      code: typeof err.code === 'number' ? err.code : null, stdout: err.stdout ?? '', stderr: err.stderr ?? '', missing: err.code === 'ENOENT',
    }),
  );
}

/**
 * gh, by name on the shell's PATH or the path Settings names (it is not git: safeGit's rules are git's). On Windows
 * the name is resolved first (platform/cli-binary.ts): a gh.exe, or an npm shim's node and script; none is gh's
 * absence, as ENOENT is elsewhere.
 */
function run(binary: string, args: string[], cwd: string, opts: ProjectGitOptions, timeout = 30_000): Promise<Ran> {
  // One PATH under one spelling (Windows reads whichever of Path and PATH it meets first): Settings' or Tars's.
  const { PATH: wanted, ...rest } = opts.env ?? {};
  const env = withPath({ ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', ...rest }, wanted ?? buildFullPath(), process.platform) as NodeJS.ProcessEnv;
  // The folder is the one named, never a repository an inherited variable points at.
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  const resolved = resolveCliBinary(binary, env, process.platform);
  if (!resolved.ok) return Promise.resolve({ code: null, stdout: '', stderr: '', missing: true });
  return new Promise(resolve => {
    execFile(resolved.file, [...resolved.prefixArgs, ...args], { cwd, env, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), missing: (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' });
    });
  });
}

/** The folder as a project: a directory Tars knows, never the home folder or a filesystem root. Null when it is not. */
function projectFolder(projectPath: string, opts: ProjectGitOptions): string | null {
  if (typeof projectPath !== 'string' || !projectPath.trim()) return null;
  const p = path.resolve(projectPath);
  if (!opts.isProject(p) && !opts.isProject(projectPath)) return null;
  if (p === path.resolve(os.homedir()) || p === path.parse(p).root) return null;
  try {
    return fs.statSync(p).isDirectory() ? p : null;
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  return text.trim().split('\n').map(l => l.replace(/^(fatal|error): /, '').trim()).find(Boolean) ?? '';
}

/** Whether the user set a git identity: name and e-mail in their config, or in the environment git reads. */
async function hasIdentity(cwd: string, opts: ProjectGitOptions): Promise<boolean> {
  const env = { ...process.env, ...opts.env };
  const fromEnv = (who: 'AUTHOR' | 'COMMITTER') => !!env[`GIT_${who}_NAME`]?.trim() && !!env[`GIT_${who}_EMAIL`]?.trim();
  if (fromEnv('AUTHOR') && fromEnv('COMMITTER')) return true;
  const name = await runGit(['config', '--get', 'user.name'], cwd, opts);
  const email = await runGit(['config', '--get', 'user.email'], cwd, opts);
  return name.code === 0 && !!name.stdout.trim() && email.code === 0 && !!email.stdout.trim();
}

/**
 * The folder made a repository: `main`, its files added (its own .gitignore applies), and a first commit, allowed
 * empty, so that a worktree can be made from it. When the user set no git identity the first commit alone is signed
 * "Tars" (`-c`, nothing written to a config). A failure after `git init` takes the new .git away again.
 */
export async function gitInit(projectPath: string, opts: ProjectGitOptions): Promise<GitInitResult> {
  const p = projectFolder(projectPath, opts);
  if (!p) return { success: false, code: 'not-a-project', error: `${projectPath} is not one of Tars's projects` };
  if (!(await gitThere(opts))) return { success: false, code: 'git-missing', error: 'git is not installed, or not on the PATH Tars reads' };
  // A .git there, file or directory, even one git cannot read: never initialised again, never undone (the Audit's L2).
  const dotGit = path.join(p, '.git');
  let hasDotGit = false;
  try { fs.lstatSync(dotGit); hasDotGit = true; } catch { /* none */ }
  const inside = hasDotGit ? null : await runGit(['rev-parse', '--is-inside-work-tree'], p, opts);
  if (hasDotGit || (inside && inside.code === 0 && inside.stdout.trim() === 'true')) {
    return { success: false, code: 'already-a-repository', error: `${p} is already in a git repository` };
  }
  const undo = (why: string): GitInitResult => {
    try { fs.rmSync(dotGit, { recursive: true, force: true }); } catch { /* said below */ }
    return { success: false, code: 'failed', error: why };
  };
  const init = await runGit(['-c', 'init.defaultBranch=main', 'init', '-q'], p, opts);
  if (init.code !== 0) return { success: false, code: 'failed', error: `git init failed: ${firstLine(init.stderr) || `exit ${init.code}`}` };
  // An older git ignores init.defaultBranch: the unborn HEAD is pointed at main all the same.
  const head = await runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], p, opts);
  if (head.code !== 0) return undo(`git could not name the branch main: ${firstLine(head.stderr)}`);
  const add = await runGit(['add', '-A'], p, opts, 120_000);
  if (add.code !== 0) return undo(`git add failed: ${firstLine(add.stderr) || `exit ${add.code}`}`);
  // The user's own identity only when they set one (their git config, or GIT_AUTHOR_* and GIT_COMMITTER_*): git
  // would otherwise make one up from the machine's name (measured on macOS), and sign as nobody the user chose.
  const identity: 'yours' | 'tars' = (await hasIdentity(p, opts)) ? 'yours' : 'tars';
  const commitArgs = ['commit', '-q', '--allow-empty', '-m', 'Initial commit'];
  const commit = await runGit(identity === 'tars' ? [...TARS_IDENTITY, ...commitArgs] : commitArgs, p, opts, 120_000);
  if (commit.code !== 0) return undo(`git commit failed: ${firstLine(commit.stderr) || `exit ${commit.code}`}`);
  const sha = (await runGit(['rev-parse', 'HEAD'], p, opts)).stdout.trim();
  const files = (await runGit(['ls-tree', '-r', '--name-only', 'HEAD'], p, opts)).stdout.split('\n').filter(Boolean).length;
  console.log(`[project] ${p} made a git repository: main, ${files} file${files === 1 ? '' : 's'} in its first commit (${identity === 'tars' ? 'signed Tars' : 'your identity'})`);
  return { success: true, branch: 'main', commit: sha, files, identity };
}

/** gh's own words about github.com: signed in (and as whom), signed out, or a sign-in that no longer works. */
function readGh(out: Ran): GhState {
  if (out.missing) return { installed: false, signedIn: null, account: null, error: null };
  const text = `${out.stdout}\n${out.stderr}`;
  const ok = text.match(/Logged in to github\.com (?:account|as) ([A-Za-z0-9-]+)/);
  if (ok) return { installed: true, signedIn: true, account: ok[1], error: null };
  const failed = text.match(/Failed to log in to github\.com (?:account|as) ([A-Za-z0-9-]+)[^\n]*\n?([\s\S]*)/);
  if (failed) {
    const why = failed[2].split('\n').map(l => l.replace(/^[\s\-X✓]+/, '').trim()).filter(Boolean).join(' ');
    return { installed: true, signedIn: false, account: failed[1], error: why || null };
  }
  if (/not logged in/i.test(text)) return { installed: true, signedIn: false, account: null, error: null };
  return { installed: true, signedIn: null, account: null, error: firstLine(text) || `gh auth status: exit ${out.code}` };
}

/** What gh says of github.com now: installed, signed in, and as whom. Run in `cwd` (the home folder by default). */
export async function ghState(opts: Pick<ProjectGitOptions, 'gh' | 'env'>, cwd: string = os.homedir()): Promise<GhState> {
  return readGh(await run(opts.gh ?? 'gh', ['auth', 'status', '--hostname', 'github.com'], cwd, { isProject: () => false, ...opts }, 15_000));
}

/** What PR delivery needs, read for one project: git, the repository and its first commit, a remote, and gh signed in. */
export async function projectReadiness(projectPath: string, opts: ProjectGitOptions): Promise<ProjectReadiness> {
  const p = projectFolder(projectPath, opts);
  if (!p) return { success: false, code: 'not-a-project', error: `${projectPath} is not one of Tars's projects` };
  const gh = await ghState(opts, p);
  if (!(await gitThere(opts))) {
    return { success: true, projectPath: p, git: { installed: false, repository: false, hasCommit: false, branch: null }, remote: null, gh, missing: ['git'] };
  }
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], p, opts);
  const repository = inside.code === 0 && inside.stdout.trim() === 'true';
  let hasCommit = false;
  let branch: string | null = null;
  let remote: { name: string; url: string; github: string | null } | null = null;
  if (repository) {
    hasCommit = (await runGit(['rev-parse', '--verify', '--quiet', 'HEAD'], p, opts)).code === 0;
    const named = await runGit(['symbolic-ref', '--short', '-q', 'HEAD'], p, opts);
    branch = named.code === 0 ? named.stdout.trim() || null : null;
    const names = (await runGit(['remote'], p, opts)).stdout.split('\n').map(s => s.trim()).filter(Boolean);
    const name = names.includes('origin') ? 'origin' : names[0];
    if (name) {
      const url = (await runGit(['remote', 'get-url', name], p, opts)).stdout.trim();
      remote = { name, url, github: githubRepoOf(url) ?? null };
    }
  }
  const missing: ProjectMissing[] = [];
  if (!repository) missing.push('repository');
  if (!hasCommit) missing.push('commit');
  if (!remote) missing.push('remote');
  if (!gh.installed) missing.push('gh');
  else if (gh.signedIn === false) missing.push('gh-sign-in');
  return { success: true, projectPath: p, git: { installed: true, repository, hasCommit, branch }, remote, gh, missing };
}

/**
 * The repository name GitHub takes for a folder: letters, digits, '.', '_' and '-', any run of anything else one '-',
 * never a '-' or a '.' first (gh would read "-rf" as an option) or last, 100 at most. Null when nothing is left.
 */
export function githubRepoName(folderName: string): string | null {
  const name = String(folderName ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .slice(0, 100)
    .replace(/[-.]+$/, '');
  return name ? name : null;
}

export type CreateGithubRepositoryResult =
  | { success: true; repository: string; url: string }
  | {
      success: false;
      error: string;
      code: 'not-a-project' | 'not-a-repository' | 'has-remote' | 'gh-missing' | 'gh-signed-out' | 'invalid-name' | 'push-failed' | 'failed';
      /** push-failed, or has-remote on a GitHub remote the branch never reached: the command that finishes the work. */
      finish?: string;
    };

/** The branch checked out, or null when HEAD is detached. */
async function currentBranch(p: string, opts: ProjectGitOptions): Promise<string | null> {
  const named = await runGit(['symbolic-ref', '--short', '-q', 'HEAD'], p, opts);
  return named.code === 0 ? named.stdout.trim() || null : null;
}

/** `git push -u <remote> <branch>` when the branch checked out was never pushed to that remote, else null. */
async function unpushed(p: string, remote: string, opts: ProjectGitOptions): Promise<string | null> {
  const branch = await currentBranch(p, opts);
  if (!branch) return null;
  const tracked = await runGit(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`], p, opts);
  return tracked.code === 0 ? null : `git push -u ${remote} ${branch}`;
}

/** How to install gh, on this system, in one clause. */
function installGh(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'brew install gh';
  if (platform === 'win32') return 'winget install GitHub.cli';
  return 'your distribution\'s gh package, or cli.github.com';
}

/** gh's words as one sentence: its first line that says something, without its prefixes and the call it names. */
function ghSentence(out: Ran): string {
  const line = `${out.stderr}\n${out.stdout}`.split('\n')
    .map(l => l.replace(/^(?:[\s!✗✓-]|X(?=\s))+/, '').replace(/^(GraphQL|HTTP \d+|error|fatal): /i, '').replace(/\s*\([a-zA-Z]+\)\s*$/, '').trim())
    .find(Boolean) ?? '';
  return line.replace(/[.:]+$/, '');
}

/**
 * The project published as a private GitHub repository, on the user's yes in the window (FRO-870): `gh repo create
 * <folder name> --private --source . --push`, by argv in the project's folder, never a shell. Only a project with a
 * first commit and no remote, gh installed and signed in, all checked before gh runs: gh would otherwise create an
 * empty repository on GitHub, then fail. What went wrong is one sentence, in gh's own words.
 */
export async function createGithubRepository(projectPath: string, opts: ProjectGitOptions): Promise<CreateGithubRepositoryResult> {
  const refuse = (code: Exclude<CreateGithubRepositoryResult, { success: true }>['code'], error: string, finish?: string | null): CreateGithubRepositoryResult =>
    ({ success: false, code, error, ...(finish ? { finish } : {}) });
  const p = projectFolder(projectPath, opts);
  if (!p) return refuse('not-a-project', `${projectPath} is not one of Tars's projects.`);
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], p, opts);
  if (inside.missing) return refuse('not-a-repository', 'git is not installed, or not on the PATH Tars reads.');
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return refuse('not-a-repository', 'The folder is not a git repository yet: make it one first, then publish it.');
  if ((await runGit(['rev-parse', '--verify', '--quiet', 'HEAD'], p, opts)).code !== 0) {
    return refuse('not-a-repository', 'The repository has no first commit yet: GitHub would get an empty repository.');
  }
  const remotes = (await runGit(['remote'], p, opts)).stdout.split('\n').map(r => r.trim()).filter(Boolean);
  if (remotes.length) {
    const remote = remotes.includes('origin') ? 'origin' : remotes[0];
    const url = (await runGit(['remote', 'get-url', remote], p, opts)).stdout.trim();
    // A GitHub remote the branch never reached: a first push that failed (the Audit's gate of #889), said with its end.
    const finish = githubRepoOf(url) ? await unpushed(p, remote, opts) : null;
    return refuse('has-remote', `The project has a remote already, ${remote} (${url}): Tars creates no second repository${finish ? `, and its branch was never pushed to it: finish it with ${finish}` : ''}.`, finish);
  }
  const name = githubRepoName(path.basename(p));
  if (!name) return refuse('invalid-name', `GitHub takes no repository name from the folder's name, ${path.basename(p)}: rename the folder, or create the repository with gh yourself.`);
  const gh = await ghState(opts, p);
  if (!gh.installed) return refuse('gh-missing', `The GitHub CLI is not installed: install it (${installGh()}), then sign in to GitHub.`);
  if (gh.signedIn !== true) return refuse('gh-signed-out', `The GitHub CLI is not signed in${gh.error ? ` (${gh.error.replace(/[.:]+$/, '')})` : ''}: sign in to GitHub first.`);

  const created = await run(opts.gh ?? 'gh', ['repo', 'create', name, '--private', '--source', '.', '--push'], p, opts, 180_000);
  // What gh left, read back from the repository: the remote it added and where it points.
  const origin = (await runGit(['remote', 'get-url', 'origin'], p, opts)).stdout.trim();
  const repository = origin ? githubRepoOf(origin) : undefined;
  if (created.code === 0 && repository) {
    console.log(`[project] ${p} published as the private GitHub repository ${repository}`);
    return { success: true, repository, url: `https://github.com/${repository}` };
  }
  const why = ghSentence(created) || (created.code === null ? 'gh did not finish in 3 minutes' : `gh exited with ${created.code}`);
  if (repository) {
    const branch = await currentBranch(p, opts);
    const finish = branch ? `git push -u origin ${branch}` : null;
    return refuse('push-failed', `The private repository ${repository} was created on GitHub, but the push failed: ${why}.${finish ? ` Finish it with ${finish}.` : ''}`, finish);
  }
  return refuse('failed', `GitHub did not create the repository: ${why}.`);
}
