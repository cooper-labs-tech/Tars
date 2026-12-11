import type { ElectronAPI } from '@/types/electron';
import type { StatusTone } from '@/components/ui';
import { ciBranch } from '@/lib/project-setup';

/**
 * What the first run and New team say from main's answers (2.0.7, PR 584's channels; frame `First run (2.0.7) ·
 * states`). Main gives the facts and their order; these give each its words and its way on.
 */

type Readiness = Extract<Awaited<ReturnType<NonNullable<ElectronAPI['project']>['readiness']>>, { success: true }>;
type GitInitAnswer = Awaited<ReturnType<NonNullable<ElectronAPI['project']>['gitInit']>>;
type DeployAnswer = Awaited<ReturnType<NonNullable<ElectronAPI['teams']>['deploy']>>;

export type Lack = { key: string; text: string; action?: 'git-init' };

const LACK_TEXT: Record<Readiness['missing'][number], string> = {
  git: 'Git is not installed.',
  repository: 'Not a git repository.',
  commit: 'No first commit yet.',
  remote: 'No remote: add one, for instance gh repo create --source . --push',
  gh: 'The GitHub CLI is not installed.',
  'gh-sign-in': 'The GitHub CLI is not signed in: run gh auth login.',
};

/** Each lack in main's order, a folder with no repository or no first commit offered make it a repository. */
export function readinessLines(r: Readiness): Lack[] {
  const lines: Lack[] = r.missing.map(key => ({
    key, text: LACK_TEXT[key], ...(key === 'repository' || key === 'commit' ? { action: 'git-init' as const } : {}),
  }));
  if (r.remote && !r.remote.github) {
    lines.push({ key: 'remote-off-github', text: `The remote ${r.remote.name} is not on GitHub: pull requests go through GitHub.` });
  }
  return lines;
}

/** What a first commit made, and why it is signed Tars when it is. */
export function gitInitLine(a: GitInitAnswer): { tone: StatusTone; text: string } {
  if (!a.success) return { tone: 'error', text: a.error };
  const made = `Made a repository on ${a.branch}: ${a.files} file${a.files === 1 ? '' : 's'} in its first commit`;
  return a.identity === 'tars'
    ? { tone: 'running', text: `${made}, signed Tars, since git knows no name of yours. Set yours with git config --global user.name and user.email.` }
    : { tone: 'running', text: `${made}.` };
}

/**
 * What New team says of a deploy, whole or not at all, and the way on it offers. `brief` and `lead` (the team's
 * orchestrator member) say a brief that went to nobody: main gives it only to an orchestrator it made (team-deploy.ts),
 * so a skipped one, already on the project, does not get it.
 */
export function deployOutcome(a: DeployAnswer, opts: { brief?: string; lead?: string } = {}):
  { done: boolean; tone: StatusTone; offer: 'repository' | 'signed-out' | null; lines: string[] } {
  if (a.success) {
    const lost = !!opts.brief?.trim() && !!opts.lead && a.skipped.some(s => s.member === opts.lead);
    return {
      done: true, tone: lost ? 'waiting' : 'running', offer: null,
      lines: [
        ...a.skipped.map(s => `Skipped: ${s.member}, ${s.reason}.`),
        ...a.notStarted.map(s => `Not started: ${s.member}, ${s.reason}.`),
        ...(lost ? [`The brief went to nobody: ${opts.lead} was already on this project. Give it the task yourself, in its chat or its terminal.`] : []),
      ],
    };
  }
  if (a.code === 'not-a-repository') return { done: false, tone: 'waiting', offer: 'repository', lines: [a.error] };
  if (a.code === 'signed-out') {
    return { done: false, tone: 'waiting', offer: 'signed-out', lines: ['Claude Code is signed out: the team\'s agents cannot work until it is signed in.'] };
  }
  if (a.code === 'cli-missing') return { done: false, tone: 'waiting', offer: null, lines: ['Claude Code is not installed on this computer: install it, then deploy.'] };
  if (a.code === 'failed' && a.failed.length > 0) {
    return {
      done: false, tone: 'error', offer: null,
      lines: [
        `${a.failed[0].member} could not be made: ${a.failed[0].reason}. Nothing was kept.`,
        ...(a.left.length ? [`Left: ${a.left.join('; ')}.`] : []),
      ],
    };
  }
  return { done: false, tone: 'error', offer: null, lines: [a.error] };
}

/** The Claude step's state, from account 1's `claude auth status` (and `code: 'cli-missing'` when there is no claude). */
export function claudeStepState(account: { signedIn: boolean | null; email: string | null; subscriptionType: string | null; error: string | null; code?: 'cli-missing' | null } | null | undefined):
  { done: boolean; word: string; tone: StatusTone; canSignIn: boolean } {
  if (account?.signedIn === true) {
    return { done: true, word: ['signed in', account.email, account.subscriptionType].filter(Boolean).join(' · '), tone: 'running', canSignIn: false };
  }
  if (account?.code === 'cli-missing') return { done: false, word: 'not installed', tone: 'waiting', canSignIn: false };
  if (account?.signedIn === false) return { done: false, word: 'signed out', tone: 'waiting', canSignIn: true };
  if (account?.error) return { done: false, word: account.error, tone: 'error', canSignIn: true };
  // Until `claude auth status` answers (up to 20 s), nothing to click: a signed-in user would sign in again for nothing.
  return { done: false, word: 'checking claude', tone: 'idle', canSignIn: false };
}

/*
 * 2.0.8 (FRO-868 to FRO-872; frames `First run (2.0.8)` and `· states`; QA's __tests__/lib/first-run-window.test.ts):
 * the first run does on its own what it can. The folder's setup is one list of the lines it needs, every one ticked,
 * sent with the deploy (teams.deploy's `setup`, #889), which applies it in order before any member is made and says
 * each step in one sentence. The team deploys in one click.
 */

type Setup = NonNullable<Parameters<NonNullable<ElectronAPI['teams']>['deploy']>[0]['setup']>;
export type SetupStep = 'repository' | 'github' | 'ci' | 'claudeMd';
type Gh = { installed: boolean; signedIn: boolean | null; account: string | null; error: string | null };
type Remote = { name: string; github: string | null } | null;

/** What the list is read from: main's readiness (git, remote, gh) and offers (the CI's preview, CLAUDE.md's). */
export interface SetupFacts {
  git: { repository: boolean; hasCommit: boolean; branch?: string | null };
  remote: Remote;
  /** null while gh is still being asked. */
  gh: Gh | null;
  /** The workflow main would write, or why it offers none (or why the folder needs none). */
  ci: { preview: { content: string; checks: string[] } } | { why: string };
  claudeMd: { exists: boolean; preview?: string };
  /** The folder's last part: the GitHub repository is named after it. */
  folder?: string;
}

/** One line of the list: ticked by default; `seeIt`, what it would write or publish, read-only. */
export interface SetupLine { step: SetupStep; label: string; checked: boolean; seeIt?: string }

export const GITHUB_LABEL = 'Create a private GitHub repository and push';

/** The lines the folder needs, in the order main applies them, each ticked. A line for what it has is never offered. */
export function setupItems(f: SetupFacts): SetupLine[] {
  const lines: SetupLine[] = [];
  if (!(f.git.repository && f.git.hasCommit)) {
    lines.push({ step: 'repository', label: 'Make it a git repository on main, with a first commit of what it holds.', checked: true });
  }
  // The owner's answer of 11/12: ticked when gh is signed in and the folder has no remote; never offered otherwise.
  if (!f.remote && f.gh?.installed && f.gh.signedIn === true) {
    const owner = f.gh.account ?? 'your account';
    lines.push({
      step: 'github', label: GITHUB_LABEL, checked: true,
      seeIt: [
        `Repository  ${owner}/${f.folder ?? 'this folder'}, private`,
        `Account     ${owner}, the one gh is signed in with`,
        `Pushes      ${f.git.branch ?? 'main'}, as it is once the lines above are applied`,
      ].join('\n'),
    });
  }
  if ('preview' in f.ci) {
    const into = ciBranch(f.ci.preview.content);
    lines.push({ step: 'ci', label: `A CI workflow for GitHub: ${f.ci.preview.checks.join(', ')} on each pull request${into ? ` into ${into}` : ''}.`, checked: true, seeIt: f.ci.preview.content });
  }
  if (!f.claudeMd.exists) {
    lines.push({ step: 'claudeMd', label: 'A short CLAUDE.md: the checks, each agent\'s area, and how a change is delivered.', checked: true, seeIt: f.claudeMd.preview });
  }
  return lines;
}

/** What the deploy is asked: the ticked lines alone, each as true. */
export function setupChoice(lines: readonly SetupLine[]): Setup {
  return Object.fromEntries(lines.filter(l => l.checked).map(l => [l.step, true])) as Setup;
}

/** Where the folder stands with GitHub, and the one way on it offers. */
export function githubLine(gh: Gh | null, remote: Remote, platform = ''):
  { text: string; action: 'sign-in' | null; done: boolean } {
  if (remote?.github) return { text: `On GitHub: ${remote.github}.`, action: null, done: true };
  if (remote) return { text: `The remote ${remote.name} is not on GitHub: pull requests go through GitHub.`, action: null, done: false };
  if (!gh) return { text: 'checking gh', action: null, done: false };
  if (!gh.installed) {
    const how = platform === 'darwin' ? 'brew install gh' : platform === 'win32' ? 'winget install GitHub.cli' : 'install the gh package of your distribution';
    return { text: `The GitHub CLI is not installed: ${how}, then come back.`, action: null, done: false };
  }
  if (gh.signedIn === false) return { text: 'The GitHub CLI is not signed in.', action: 'sign-in', done: false };
  if (gh.signedIn !== true) return { text: gh.error ?? 'checking gh', action: gh.error ? 'sign-in' : null, done: false };
  return { text: `Signed in to GitHub as ${gh.account ?? 'your account'}.`, action: null, done: false };
}

/** The orchestrator's first task as main will give it: the user's words, then the CI's pull request when ticked. */
export function firstTaskPreview(brief: string, choice: Setup): string {
  return [brief.trim(), choice.ci ? 'Then deliver the CI workflow Tars commits as a pull request.' : ''].filter(Boolean).join('\n\n');
}

/** The team step's two buttons. */
export function teamLine(n: number): { deploy: string; edit: string } {
  return { deploy: `Deploy ${n} agent${n === 1 ? '' : 's'}`, edit: 'Edit the team' };
}

/** "Full Project Team · 6 agents: Orchestrator, Frontend, Backend, QA, Audit, Database" */
export function teamSummary(team: { name: string; members: { name: string }[] }): string {
  const n = team.members.length;
  return `${team.name} · ${n} agent${n === 1 ? '' : 's'}: ${team.members.map(m => m.name).join(', ')}`;
}

/** Each step the deploy applied, in its order, as main words it. */
export function setupLines(setup: ReadonlyArray<{ step: SetupStep; done: boolean; text: string }> | undefined):
  Array<{ step: SetupStep; tone: StatusTone; text: string }> {
  return (setup ?? []).map(s => ({ step: s.step, tone: s.done ? 'running' : 'error', text: s.text }));
}
