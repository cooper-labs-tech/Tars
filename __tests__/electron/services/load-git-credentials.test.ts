import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { gitCredentialKeys, includeTarget, gitConfigIncludes } from '../../../electron/services/load-git-credentials';
import { safeGit } from '../../../electron/utils/safe-git';

/**
 * A project's git config read for a credential a load session could read (the sandbox plan's I-6, the Audit's second
 * read): the session's sandbox reads the project's `.git` whole, its config included, so a project whose config holds
 * a URL with credentials in it, or any http.*.extraHeader, is refused at the window's start, the key named and never
 * its value. Real git, through Tars's own runner (safeGit), on repositories made here.
 *
 * How it fails, written before the code:
 *  K1. A remote's url with a user and a password (https://user:secret@host/..., ssh://user:secret@host/...) is not found.
 *  K2. A remote's url with a token alone (https://token@host/...) is not found, nor a pushurl.
 *  K3. A credential in an insteadOf's or a pushInsteadOf's base, which git keeps in the key itself
 *      ([url "https://token@host/"] insteadOf = ...), is not found.
 *  K4. An http.<url>.extraHeader, or an http.extraHeader for every URL, is not found, or only when written in git's
 *      own case (`[HTTP "..."] ExtraHeader` is the same key).
 *  K5. A URL with credentials in any other value (an http.proxy, a submodule's url) is not found.
 *  K6. One in the project's own config.worktree, in another worktree's (.git/worktrees/<name>/config.worktree, which
 *      the session reads too), or in a file the config includes (include.path) is not found.
 *  K7. The project is itself a linked worktree: its common dir's config, where its remotes are, is not read.
 *  K8. A secret is named: the key shown carries a value, a subsection holding a URL (the credential may be in it), or a
 *      control character. A key is named as its section, its subsection only when plain (letters, digits, dot, dash,
 *      underscore, at most 64), else `*`, and its name: `remote.origin.url`, `url.*.insteadof`, `http.*.extraheader`.
 *  K9. A URL with no credential is taken for one (https://host/..., ssh://git@host/..., git@host:o/r, a path, a
 *      file:// URL): every project with an ssh remote would be refused. Or a usual repository (no config.worktree, no
 *      worktrees folder) throws.
 *  K10. A config git cannot parse is read as holding none: it must throw, and the caller refuses the project.
 *  K11. A key found twice (two extraHeaders, the same key in two files) is named twice; the keys out of the order git
 *      lists them.
 *  K12. (Added by QA after the code, at #733's gate: a mutant that read any error at a file's stat as "no file"
 *      passed K1 to K11.) A config file that cannot even be looked at (a link to itself) is read as holding none: it
 *      must throw, as K10's does, and the caller refuses the project.
 * (The Audit's M1 and M2 on #733, written before their code.)
 *  K12. A credential helper the config names inline (`!f() { echo password=...; }; f`), for every URL or for one, holds
 *      its secret as text in the config: not found.
 *  K13. A helper that keeps its credentials in a file or a socket the session can read (`store --file`, `cache
 *      --socket`), or a script of its own, is let through: only the stores outside the repository are (osxkeychain,
 *      manager, manager-core, wincred, libsecret, with no argument).
 *  K14. One of those stores, or the empty value that resets the list, is refused: every project of an owner who keeps
 *      git's credentials in the system's store would be.
 *  K15. git's own keys for a password in clear (sendemail.smtpPass, an identity's too, imap.pass) are not found.
 *  K16. A key whose name holds pass, token, secret or apikey, which tools write into a repository's config, is not
 *      found; or one that only says yes or no (http.sslCertPasswordProtected) is taken for a secret.
 *  K17. A submodule's own config, where its remote is kept (.git/modules/<path>/config, a nested one's under its
 *      modules, a linked worktree's under worktrees/<name>/modules), is not read.
 *  K18. A file under the common dir named by an includeIf whose condition is false where Tars reads it (git's
 *      --includes skips it), or by an include of an include, is not read; or a target that is not there throws.
 * (The Audit's C1 and I-4 on #733, written before their code.)
 *  K19. An include named from the account's own home by its name (`~<name>/x.inc`), which git expands, is taken for a
 *      relative path, found nowhere and passed.
 *  K20. An include Tars cannot resolve as git does (another account's `~<name>/`, git's `%(prefix)/`) is passed in
 *      silence: it must be refused, as a file that cannot be read is.
 *  K21. A key named the way tools name a secret with a dash (api-key, access-key, private-key) or as pwd is not
 *      found; or a value that starts as a known token does (ghp_, github_pat_, glpat-, xoxb-, AKIA, AIza), under any
 *      key, is passed; or a plain value under a plain key is taken for one.
 * (The Audit's I-5 and I-6 on #733, written before their code.)
 *  K22. A value that starts as an Anthropic or OpenAI key (sk-ant-, sk-proj-, sk-), an npm or Hugging Face token (npm_,
 *      hf_) or an AWS temporary key (ASIA) is passed under a neutral key; or a word with sk- inside is taken for one.
 *  K23. On Windows, where git takes `~\x.inc` from the home, the backslash is not read as a separator, and the project
 *      is refused for nothing; or, elsewhere, a backslash is taken for one (git reads `~\x.inc` as an account's name).
 * (The Audit's C2 on #733, written before its code.)
 *  K24. An ordinary value that holds sk- (a tracked branch's refs/heads/sk-..., origin/sk-..., refs/heads/task-sk-...,
 *      a repository named sk-...) is taken for a key, and every project of an owner who names branches so is refused;
 *      or a key of Anthropic's or OpenAI's own shapes (sk-ant-<kind>-, sk-proj-, sk-svcacct-, sk-admin-, an older
 *      sk- with no dash) passes.
 */

let dir: string;
const run = (cwd: string, args: string[]) => safeGit(cwd, args, { timeout: 10_000 }).then(r => r.stdout);
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();
/** Every value written here holds this, so a key that carries one shows it. */
const FAKE = 'fake-secret-0451';

/** A repository with one commit: the project. */
function repo(name = 'p'): string {
  const p = path.join(dir, name);
  fs.mkdirSync(p);
  git(p, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(p, 'a.txt'), 'a\n');
  git(p, 'add', 'a.txt');
  git(p, 'commit', '-q', '-m', 'a');
  return p;
}

async function keysOf(project: string): Promise<string[]> {
  const keys = await gitCredentialKeys(project, run);
  for (const k of keys) expect(k, 'a key named, never a value').not.toContain(FAKE);
  return keys;
}

beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'load-git-cred-'))); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('gitCredentialKeys', () => {
  it('K1: a remote\'s url with a user and a password, https or ssh', async () => {
    const p = repo();
    git(p, 'remote', 'add', 'origin', `https://user:${FAKE}@example.invalid/o/r.git`);
    git(p, 'remote', 'add', 'mirror', `ssh://git:${FAKE}@example.invalid/o/r.git`);
    expect(await keysOf(p)).toEqual(['remote.origin.url', 'remote.mirror.url']);
  });

  it('K2: a token alone in a remote\'s url, and in its pushurl', async () => {
    const p = repo();
    git(p, 'remote', 'add', 'origin', `https://${FAKE}@example.invalid/o/r.git`);
    git(p, 'config', 'remote.origin.pushurl', `https://${FAKE}@example.invalid/o/r.git`);
    expect(await keysOf(p)).toEqual(['remote.origin.url', 'remote.origin.pushurl']);
  });

  it('K3: a credential in an insteadOf\'s or a pushInsteadOf\'s base, kept in the key itself', async () => {
    const p = repo();
    git(p, 'config', `url.https://${FAKE}@example.invalid/.insteadOf`, 'https://example.invalid/');
    git(p, 'config', `url.https://user:${FAKE}@example.invalid/.pushInsteadOf`, 'https://example.invalid/');
    expect(await keysOf(p)).toEqual(['url.*.insteadof', 'url.*.pushinsteadof']);
  });

  it('K4: an extraHeader, for one URL or for all, in any case it was written in', async () => {
    const p = repo();
    fs.appendFileSync(path.join(p, '.git', 'config'), `[HTTP "https://Example.invalid/"]\n\tExtraHeader = Authorization: Bearer ${FAKE}\n`);
    git(p, 'config', 'http.extraHeader', `Authorization: Basic ${FAKE}`);
    expect(await keysOf(p)).toEqual(['http.*.extraheader', 'http.extraheader']);
  });

  it('K5: a URL with credentials in any other value: a proxy, a submodule\'s url', async () => {
    const p = repo();
    git(p, 'config', 'http.proxy', `http://user:${FAKE}@proxy.example.invalid:3128`);
    git(p, 'config', 'submodule.lib.url', `https://${FAKE}@example.invalid/lib.git`);
    expect(await keysOf(p)).toEqual(['http.proxy', 'submodule.lib.url']);
  });

  it('K6: in the project\'s config.worktree, in another worktree\'s, and in a file the config includes', async () => {
    const p = repo();
    git(p, 'config', 'extensions.worktreeConfig', 'true');
    git(p, 'config', '--worktree', 'http.extraHeader', `Authorization: ${FAKE}`);
    expect(fs.existsSync(path.join(p, '.git', 'config.worktree'))).toBe(true);
    expect(await keysOf(p)).toEqual(['http.extraheader']);

    const q = repo('q');
    git(q, 'config', 'extensions.worktreeConfig', 'true');
    git(q, 'worktree', 'add', '-q', path.join(dir, 'q-wt'));
    git(path.join(dir, 'q-wt'), 'config', '--worktree', 'http.https://example.invalid/.extraHeader', `Authorization: ${FAKE}`);
    expect(fs.existsSync(path.join(q, '.git', 'worktrees', 'q-wt', 'config.worktree'))).toBe(true);
    expect(await keysOf(q)).toEqual(['http.*.extraheader']);

    const r = repo('r');
    fs.writeFileSync(path.join(r, '.git', 'extra.inc'), `[url "https://${FAKE}@example.invalid/"]\n\tinsteadOf = https://example.invalid/\n`);
    git(r, 'config', 'include.path', 'extra.inc');
    expect(await keysOf(r)).toEqual(['url.*.insteadof']);
  });

  it('K7: a project that is itself a linked worktree: its common dir\'s config is read', async () => {
    const p = repo();
    git(p, 'remote', 'add', 'origin', `https://${FAKE}@example.invalid/o/r.git`);
    const wt = path.join(dir, 'linked');
    git(p, 'worktree', 'add', '-q', wt);
    expect(await keysOf(wt)).toEqual(['remote.origin.url']);
  });

  it('K8: a subsection named only when plain; a control character or a URL in it is never shown', async () => {
    const p = repo();
    const esc = String.fromCodePoint(0x1b);
    fs.appendFileSync(path.join(p, '.git', 'config'), `[remote "odd${esc}[31m"]\n\turl = https://${FAKE}@example.invalid/r.git\n`);
    git(p, 'remote', 'add', 'up_stream-2.x', `https://u:${FAKE}@example.invalid/r.git`);
    const keys = await keysOf(p);
    expect(keys).toEqual(['remote.*.url', 'remote.up_stream-2.x.url']);
    expect(keys.join('')).not.toContain(esc);
  });

  it('K9: a URL with no credential is none, and a usual repository has none', async () => {
    const p = repo();
    expect(await keysOf(p)).toEqual([]);
    git(p, 'remote', 'add', 'origin', 'https://example.invalid/o/r.git');
    git(p, 'remote', 'add', 'ssh1', 'ssh://git@example.invalid/o/r.git');
    git(p, 'remote', 'add', 'ssh2', 'git@example.invalid:o/r.git');
    git(p, 'remote', 'add', 'local', path.join(dir, 'elsewhere.git'));
    git(p, 'remote', 'add', 'file', 'file:///srv/repos/r.git');
    git(p, 'config', 'user.email', 'someone@example.invalid');
    git(p, 'config', 'http.https://example.invalid/.sslVerify', 'true');
    expect(await keysOf(p)).toEqual([]);
  });

  it('K10: a config git cannot parse throws', async () => {
    const p = repo();
    fs.appendFileSync(path.join(p, '.git', 'config'), '[broken\n');
    await expect(gitCredentialKeys(p, run)).rejects.toThrow();
    const q = repo('q');
    git(q, 'config', 'extensions.worktreeConfig', 'true');
    fs.writeFileSync(path.join(q, '.git', 'config.worktree'), '[broken\n');
    await expect(gitCredentialKeys(q, run)).rejects.toThrow();
    // (Added after the code: a mutant that read a broken file as empty survived, since git's own rev-parse fails on
    // the two above first.) One git never reads in the project, another worktree's, which the session reads.
    const r = repo('r');
    git(r, 'worktree', 'add', '-q', path.join(dir, 'r-wt'));
    fs.writeFileSync(path.join(r, '.git', 'worktrees', 'r-wt', 'config.worktree'), '[broken\n');
    expect(git(r, 'rev-parse', '--git-dir'), 'git itself reads the project as usual').toBe('.git');
    await expect(gitCredentialKeys(r, run)).rejects.toThrow();
  });

  it('K12: a config file that cannot be looked at throws, as one git cannot parse does', async () => {
    // The project's own config.worktree, a link to itself: looking at it fails (ELOOP), so nothing tells it holds no
    // credential. git reads that file only with extensions.worktreeConfig, so git itself goes on as usual. Windows
    // makes such a link only with a privilege: skipped there.
    if (process.platform === 'win32') return;
    const p = repo();
    const file = path.join(p, '.git', 'config.worktree');
    fs.symlinkSync(file, file);
    expect(git(p, 'rev-parse', '--git-dir'), 'git itself reads the project as usual').toBe('.git');
    await expect(gitCredentialKeys(p, run)).rejects.toThrow();
  });

  it('K11: each key named once, in the order git lists them', async () => {
    const p = repo();
    git(p, 'config', '--add', 'http.extraHeader', `A: ${FAKE}`);
    git(p, 'config', '--add', 'http.extraHeader', `B: ${FAKE}`);
    git(p, 'remote', 'add', 'origin', `https://${FAKE}@example.invalid/o/r.git`);
    fs.writeFileSync(path.join(p, '.git', 'extra.inc'), `[http]\n\textraHeader = C: ${FAKE}\n`);
    git(p, 'config', 'include.path', 'extra.inc');
    expect(await keysOf(p)).toEqual(['http.extraheader', 'remote.origin.url']);
  });

  it('K12: a credential helper named inline, for every URL and for one', async () => {
    const p = repo();
    git(p, 'config', 'credential.helper', `!f() { echo username=u; echo password=${FAKE}; }; f`);
    git(p, 'config', 'credential.https://example.invalid.helper', `!f() { echo password=${FAKE}; }; f`);
    expect(await keysOf(p)).toEqual(['credential.helper', 'credential.*.helper']);
  });

  it('K13: a helper keeping its credentials in a file or a socket under .git, or a script of its own', async () => {
    const p = repo();
    fs.writeFileSync(path.join(p, '.git', 'creds'), `https://user:${FAKE}@example.invalid\n`);
    git(p, 'config', 'credential.helper', `store --file ${path.join(p, '.git', 'creds')}`);
    git(p, 'config', 'credential.https://other.example.invalid.helper', `cache --socket ${path.join(p, '.git', 'sock')}`);
    expect(await keysOf(p)).toEqual(['credential.helper', 'credential.*.helper']);
    const q = repo('q');
    git(q, 'config', 'credential.helper', '/usr/local/bin/my-helper');
    expect(await keysOf(q)).toEqual(['credential.helper']);
  });

  it('K14: the stores outside the repository, with no argument, and the empty value that resets the list, pass', async () => {
    const p = repo();
    git(p, 'config', '--add', 'credential.helper', '');
    for (const store of ['osxkeychain', 'manager', 'manager-core', 'wincred', 'libsecret']) git(p, 'config', '--add', 'credential.helper', store);
    git(p, 'config', 'credential.https://example.invalid.helper', 'osxkeychain');
    git(p, 'config', 'credential.https://example.invalid.username', 'someone');
    git(p, 'config', 'credential.useHttpPath', 'true');
    expect(await keysOf(p)).toEqual([]);
  });

  it('K15: git\'s own keys for a password in clear: sendemail\'s, an identity\'s too, and imap\'s', async () => {
    const p = repo();
    git(p, 'config', 'sendemail.smtpPass', FAKE);
    git(p, 'config', 'sendemail.work.smtpPass', FAKE);
    git(p, 'config', 'imap.pass', FAKE);
    expect(await keysOf(p)).toEqual(['sendemail.smtppass', 'sendemail.work.smtppass', 'imap.pass']);
  });

  it('K16: a key whose name holds pass, token, secret or apikey, unless it only says yes or no', async () => {
    const p = repo();
    git(p, 'config', 'gitlab.token', FAKE);
    git(p, 'config', 'deploy.clientSecret', FAKE);
    git(p, 'config', 'tool.apiKey', FAKE);
    git(p, 'config', 'user.password', FAKE);
    git(p, 'config', 'http.sslCertPasswordProtected', 'true');
    git(p, 'config', 'review.tokenRequired', 'no');
    git(p, 'config', 'user.signingKey', 'ABCDEF0123');
    expect(await keysOf(p)).toEqual(['gitlab.token', 'deploy.clientsecret', 'tool.apikey', 'user.password']);
  });

  it('K17: a submodule\'s own config, where its remote is kept, and a nested one\'s', async () => {
    const inner = repo('inner');
    const sub = repo('sub');
    git(sub, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'deep/inner');
    git(sub, 'commit', '-q', '-m', 'inner');
    const p = repo();
    git(p, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/sub');
    git(p, 'commit', '-q', '-m', 'sub');
    git(p, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init', '--recursive');
    git(path.join(p, 'vendor', 'sub'), 'remote', 'set-url', 'origin', `https://user:${FAKE}@example.invalid/o/sub.git`);
    expect(fs.existsSync(path.join(p, '.git', 'modules', 'vendor', 'sub', 'config')), 'where git keeps it').toBe(true);
    expect(await keysOf(p)).toEqual(['remote.origin.url']);
    git(path.join(p, 'vendor', 'sub'), 'remote', 'set-url', 'origin', sub);
    expect(await keysOf(p)).toEqual([]);
    git(path.join(p, 'vendor', 'sub', 'deep', 'inner'), 'remote', 'set-url', 'origin', `https://${FAKE}@example.invalid/o/inner.git`);
    expect(fs.existsSync(path.join(p, '.git', 'modules', 'vendor', 'sub', 'modules', 'deep', 'inner', 'config')), 'the nested one').toBe(true);
    expect(await keysOf(p)).toEqual(['remote.origin.url']);
  });

  it('K17: a submodule a linked worktree initialized, kept under that worktree\'s folder', async () => {
    const sub = repo('sub');
    const p = repo();
    git(p, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/sub');
    git(p, 'commit', '-q', '-m', 'sub');
    fs.rmSync(path.join(p, '.git', 'modules'), { recursive: true, force: true });
    const wt = path.join(dir, 'p-wt');
    git(p, 'worktree', 'add', '-q', wt);
    git(wt, '-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init');
    git(path.join(wt, 'vendor', 'sub'), 'remote', 'set-url', 'origin', `https://${FAKE}@example.invalid/o/sub.git`);
    expect(fs.existsSync(path.join(p, '.git', 'worktrees', 'p-wt', 'modules', 'vendor', 'sub', 'config')), 'where git keeps it').toBe(true);
    expect(await keysOf(p)).toEqual(['remote.origin.url']);
  });

  it('K17: a submodule\'s own config.worktree (added after the code: its mutant survived)', async () => {
    const sub = repo('sub');
    const p = repo();
    git(p, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/sub');
    const inside = path.join(p, 'vendor', 'sub');
    git(inside, 'config', 'extensions.worktreeConfig', 'true');
    git(inside, 'config', '--worktree', 'http.extraHeader', `Authorization: ${FAKE}`);
    expect(fs.existsSync(path.join(p, '.git', 'modules', 'vendor', 'sub', 'config.worktree')), 'where git keeps it').toBe(true);
    expect(await keysOf(p)).toEqual(['http.extraheader']);
  });

  it('K18: a file under the common dir named by an includeIf false here, or by an include of an include; one not there is no error', async () => {
    const p = repo();
    fs.writeFileSync(path.join(p, '.git', 'secret.inc'), `[http]\n\textraHeader = Authorization: Bearer ${FAKE}\n`);
    git(p, 'config', 'includeIf.gitdir:/nowhere/.path', 'secret.inc');
    const applied = spawnSync('git', ['config', '--includes', '--get-all', 'http.extraHeader'], { cwd: p, env: ENV, encoding: 'utf8' });
    expect(applied.status, 'git itself skips it here').toBe(1);
    expect(await keysOf(p)).toEqual(['http.extraheader']);
    const q = repo('q');
    fs.writeFileSync(path.join(q, '.git', 'one.inc'), '[include]\n\tpath = two.inc\n');
    fs.writeFileSync(path.join(q, '.git', 'two.inc'), `[remote "origin"]\n\turl = https://${FAKE}@example.invalid/o/r.git\n`);
    git(q, 'config', 'include.path', 'one.inc');
    git(q, 'config', '--add', 'include.path', 'missing.inc');
    expect(await keysOf(q)).toEqual(['remote.origin.url']);
  });

  it('K19: an include named from the account\'s own home by its name', async () => {
    const p = repo();
    const file = path.join(os.homedir(), `load-git-cred-${path.basename(dir)}.inc`);
    fs.writeFileSync(file, `[http]\n\textraHeader = Authorization: Bearer ${FAKE}\n`);
    try {
      git(p, 'config', 'include.path', `~${os.userInfo().username}/${path.basename(file)}`);
      expect(await keysOf(p)).toEqual(['http.extraheader']);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it('K20: an include from another account\'s home, or from one that does not exist, is refused', async () => {
    const p = repo();
    git(p, 'config', 'include.path', '~nobody/x.inc');
    await expect(gitCredentialKeys(p, run)).rejects.toThrow();
    const q = repo('q');
    git(q, 'config', 'includeIf.gitdir:/nowhere/.path', '~tars-no-such-account-0451/x.inc');
    await expect(gitCredentialKeys(q, run)).rejects.toThrow();
  });

  it('K20: an include from git\'s prefix is refused', async () => {
    const p = repo();
    git(p, 'config', 'include.path', '%(prefix)/etc/x.inc');
    await expect(gitCredentialKeys(p, run)).rejects.toThrow();
  });

  it('K21: a secret named with a dash, or as pwd', async () => {
    const p = repo();
    git(p, 'config', 'myapp.api-key', FAKE);
    git(p, 'config', 'myapp.access-key', FAKE);
    git(p, 'config', 'myapp.private-key', FAKE);
    git(p, 'config', 'myapp.pwd', FAKE);
    expect(await keysOf(p)).toEqual(['myapp.api-key', 'myapp.access-key', 'myapp.private-key', 'myapp.pwd']);
  });

  it('K21: a value that starts as a known token, under any key; a plain value under a plain key passes', async () => {
    const q = repo('q');
    const tokens: Array<[string, string]> = [
      ['myapp.key', `ghp_${'a1B2'.repeat(9)}`], ['ci.auth', `github_pat_${'Z9y8'.repeat(6)}`], ['lab.value', `glpat-${'x7Y6'.repeat(5)}`],
      ['chat.hook', `xoxb-${'1234'.repeat(4)}`], ['cloud.id', 'AKIAABCDEFGHIJKLMNOP'], ['maps.k', `AIza${'Sy0_'.repeat(9)}`],
    ];
    for (const [key, value] of tokens) git(q, 'config', key, value);
    expect(await keysOf(q)).toEqual(['myapp.key', 'ci.auth', 'lab.value', 'chat.hook', 'cloud.id', 'maps.k']);
    const r = repo('r');
    git(r, 'config', 'myapp.key', 'a-plain-value');
    git(r, 'config', 'myapp.name', 'ghp is a word here');
    expect(await keysOf(r)).toEqual([]);
  });

  it('K22: an Anthropic, OpenAI, npm, Hugging Face or AWS temporary key\'s value under a neutral key', async () => {
    const p = repo();
    const tokens: Array<[string, string]> = [
      ['ai.one', `sk-ant-api03-${'Ab1_'.repeat(12)}`], ['ai.two', `sk-proj-${'Cd2-'.repeat(12)}`], ['ai.three', `sk-${'Ef3g'.repeat(12)}`],
      ['pkg.reg', `npm_${'Gh4i'.repeat(9)}`], ['hub.model', `hf_${'Jk5l'.repeat(9)}`], ['cloud.session', 'ASIAQRSTUVWXYZABCDEF'],
    ];
    for (const [key, value] of tokens) git(p, 'config', key, value);
    expect(await keysOf(p)).toEqual(['ai.one', 'ai.two', 'ai.three', 'pkg.reg', 'hub.model', 'cloud.session']);
    const q = repo('q');
    git(q, 'config', 'myapp.job', 'task-runner-for-the-nightly-build');
    git(q, 'config', 'myapp.short', 'sk-short');
    expect(await keysOf(q)).toEqual([]);
  });

  it('K24: ordinary values that hold sk-, a branch or a repository named so, pass', async () => {
    const p = repo();
    git(p, 'config', 'branch.sk-feature-improvements-v2.remote', 'origin');
    git(p, 'config', 'branch.sk-feature-improvements-v2.merge', 'refs/heads/sk-feature-improvements-v2');
    git(p, 'config', 'myapp.base', 'origin/sk-refactor-the-whole-module-today');
    git(p, 'config', 'branch.other.merge', 'refs/heads/task-sk-something-long-enough-to-match');
    git(p, 'remote', 'add', 'origin', 'https://example.invalid/o/sk-long-repository-name-here.git');
    expect(await keysOf(p)).toEqual([]);
  });

  it('K24: Anthropic\'s and OpenAI\'s keys in their own shapes are refused under a neutral key', async () => {
    const p = repo();
    const tail = (unit: string) => unit.repeat(12);
    const keys: Array<[string, string]> = [
      ['ai.anthropic', `sk-ant-api03-${tail('Q1w_')}`], ['ai.admin', `sk-ant-admin01-${tail('E2r-')}`],
      ['ai.project', `sk-proj-${tail('T3y_')}`], ['ai.service', `sk-svcacct-${tail('U4i-')}`], ['ai.org', `sk-admin-${tail('O5p_')}`],
      ['ai.older', `sk-${tail('A6sD')}`],
    ];
    for (const [key, value] of keys) git(p, 'config', key, value);
    expect(await keysOf(p)).toEqual(keys.map(([key]) => key));
  });

  it('K24: a key\'s prefix inside a word is no key (added after the code: its mutant survived)', async () => {
    const p = repo();
    git(p, 'config', 'myapp.job', `mask-${'A6sD'.repeat(12)}`);
    git(p, 'config', 'myapp.tag', `xghp_${'a1B2'.repeat(9)}`);
    expect(await keysOf(p)).toEqual([]);
  });

  it('K23: on Windows a backslash after ~ is a separator, as git there reads it; elsewhere it is not', () => {
    const win = { platform: 'win32' as const, home: 'C:\\Users\\someone', user: 'someone' };
    const file = 'C:\\work\\atlas\\.git\\config';
    expect(includeTarget('~\\x.inc', file, win)).toBe('C:\\Users\\someone\\x.inc');
    expect(includeTarget('~someone\\x.inc', file, win)).toBe('C:\\Users\\someone\\x.inc');
    expect(includeTarget('~/x.inc', file, win)).toBe('C:\\Users\\someone\\x.inc');
    expect(includeTarget('sub\\x.inc', file, win)).toBe('C:\\work\\atlas\\.git\\sub\\x.inc');
    expect(() => includeTarget('~other\\x.inc', file, win)).toThrow();
    const posix = { platform: 'darwin' as const, home: '/Users/someone', user: 'someone' };
    expect(includeTarget('~/x.inc', '/work/atlas/.git/config', posix)).toBe('/Users/someone/x.inc');
    expect(() => includeTarget('~\\x.inc', '/work/atlas/.git/config', posix)).toThrow();
  });
});

/**
 * The files git applies as includes of an arrival's config (the sandbox plan's C1 and gap 3, written before the code):
 * its sandbox reads the project's `config` and those files alone, and git stops on an include it is refused to read.
 *  K25. An include.path relative to its file, an includeIf's whatever its condition, one from `~/`, one a found file
 *       includes in turn, or one whose file is not there (git looks it up, so the sandbox must let it see the file is
 *       not there) is missing from the list; a cycle does not end.
 *  K26. An include Tars cannot resolve as git does (git's `%(prefix)/`) is passed over: it must throw.
 */
describe.skipIf(process.platform === 'win32')('the includes an arrival\'s sandbox reads (K25, K26)', () => {
  let root: string;
  beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'incl-'))); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const run = (args: string[]) => execFileSync('git', args, { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
  const write = (f: string, body: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };

  it('K25: relative, conditional, from home and nested, a missing one too, and a cycle ends', () => {
    const home = path.join(root, 'home');
    const config = write(path.join(root, 'proj', '.git', 'config'), '[include]\n\tpath = ../shared.inc\n\tpath = ../missing.inc\n[includeIf "gitdir:/nowhere/"]\n\tpath = ~/cond.inc\n');
    const shared = write(path.join(root, 'proj', 'shared.inc'), '[include]\n\tpath = nested.inc\n');
    const nested = write(path.join(root, 'proj', 'nested.inc'), '[include]\n\tpath = shared.inc\n');
    const cond = write(path.join(home, 'cond.inc'), '[user]\n\tname = x\n');
    const got = gitConfigIncludes([config, path.join(root, 'proj', '.git', 'worktrees', 't-1', 'config.worktree')], run, { home, user: os.userInfo().username });
    expect([...got].sort()).toEqual([shared, path.join(root, 'proj', 'missing.inc'), cond, nested].sort());
  });

  it('K26: an include from git\'s prefix throws', () => {
    const config = write(path.join(root, 'proj', '.git', 'config'), '[include]\n\tpath = %(prefix)/etc/x.inc\n');
    expect(() => gitConfigIncludes([config], run)).toThrow();
  });
});
