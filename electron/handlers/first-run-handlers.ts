import { ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { resolveWorktreePath } from '../utils/worktree-path';
import type { AppSettings } from '../types';
import { agents, saveAgents } from '../core/agent-manager';
import { removeAgent } from '../core/agent-remove';
import { launchAgent } from '../core/agent-launch';
import { setFirstTask } from '../core/first-task';
import { safeGit } from '../utils/safe-git';
import { deployTeam, type ClaudeSignIn, type MemberAgentConfig, type PlannedMember, type SetupOutcome, type SetupStepName, type TeamDeployParams } from '../services/team-deploy';
import { createGithubRepository, gitInit, projectReadiness } from '../services/project-git';
import { setupOffer, teamOf, writeCi, writeClaudeMd } from '../services/project-setup';
import { ghRun, registerGithubHandlers } from './github-handlers';
import { DEFAULT_ACCOUNT_ID, readAccountsSettings } from '../services/claude-accounts/registry';
import { setAuth } from '../services/claude-accounts/state';
import { markOnboardingDone } from '../services/claude-accounts/onboarding';
import { ClaudeCliMissing, claudeAuthStatus } from '../services/claude-accounts/auth';
import { newAgentSignIn, type SignInAnswer } from '../services/claude-accounts/launch';

/**
 * The first run's channels (2.0.7), from QA's fresh-install report (B3, B4, W4) and Tars-Frontend's request
 * (first-run-window.md): a project's git made (project:git-init), what PR delivery still lacks (project:readiness),
 * and a team deployed whole or not at all, its orchestrator started last (teams:deploy). Only the window reaches
 * them: no API route does. Since 2.0.8 the deploy applies the project's setup the user ticked (FRO-869, setupStep
 * below), and GitHub's sign-in and repository are the window's too (github-handlers.ts, FRO-870).
 */

export const FIRST_RUN_CHANNELS = ['project:git-init', 'project:readiness', 'teams:deploy'] as const;

export interface FirstRunDeps {
  /** agent:create's own creation (ipc-handlers.ts): a member is made exactly as an agent from the window is. */
  createAgent: (config: MemberAgentConfig) => Promise<{ id: string }>;
  /** projects.json, and every agent's project. */
  projectPaths: () => string[];
  getAppSettings: () => AppSettings;
}

/**
 * Claude Code's sign-in for the accounts a team's Claude members will start on (the Audit's I1 on #584: any one
 * account signed in was taken as enough). Every account a launch can give them is asked now (account 1 always, and
 * each enabled account with several on), the answers recorded as the launch reads them, then the accounts a new
 * agent may start on are the ones that count (claude-accounts/launch.ts newAgentSignIn).
 */
async function claudeSignIn(getAppSettings: () => AppSettings): Promise<ClaudeSignIn> {
  const settings = readAccountsSettings();
  const asked = settings.accounts.filter(a => a.id === DEFAULT_ACCOUNT_ID || (settings.enabled && a.enabled));
  const accounts = asked.some(a => a.id === DEFAULT_ACCOUNT_ID) ? asked : [{ id: DEFAULT_ACCOUNT_ID, configDir: null }, ...asked];
  const binary = getAppSettings().cliPaths?.claude || 'claude';
  const answers: Record<string, SignInAnswer> = {};
  await Promise.all(accounts.map(async a => {
    try {
      const info = await claudeAuthStatus(binary, a.configDir ?? null);
      setAuth(a.id, { signedIn: info.signedIn, email: info.email, subscriptionType: info.subscriptionType, error: null, code: null });
      // The team's terminals open on work, not on Claude Code's first screens (FRO-871).
      if (a.id === DEFAULT_ACCOUNT_ID) markOnboardingDone(info.signedIn);
      answers[a.id] = info.signedIn ? 'signed-in' : 'signed-out';
    } catch (err) {
      answers[a.id] = err instanceof ClaudeCliMissing ? 'cli-missing' : 'unknown';
    }
  }));
  return newAgentSignIn(settings, answers);
}

const gitOk = (cwd: string, args: string[]) => safeGit(cwd, args, { env: { LC_ALL: 'C' } }).then(() => true, () => false);

/** A sentence as the window shows it: one line, its own full stop. */
const sentence = (text: string) => `${text.split('\n').map(l => l.trim()).filter(Boolean).join(' ').replace(/[.:\s]+$/, '')}.`;

/** The folders agents work in, never pruned to write the CI (as project-setup-handlers.ts agentFolders). */
const agentFolders = () => [...agents.values()].flatMap(a => [a.worktreePath, a.ptyCwd]).filter((p): p is string => typeof p === 'string' && p.length > 0);

/**
 * One step of the project's setup, on the yes the deploy is (FRO-869). `done` says the step's end holds now: made by
 * it, or there already (a repository with its first commit, a remote, a workflow, a CLAUDE.md), the text saying which.
 * Every step is one Tars already offered on its own (project-git.ts, project-setup.ts): the same guards, the same
 * writes, never over what the project has.
 */
async function setupStep(step: SetupStepName, projectPath: string, planned: PlannedMember[], isProject: (p: string) => boolean, getAppSettings: () => AppSettings): Promise<SetupOutcome> {
  const project = path.resolve(projectPath);
  if (step === 'repository') {
    const made = await gitInit(project, { isProject });
    if (made.success) return { step, done: true, text: `Made it a git repository: ${made.branch}, ${made.files} file${made.files === 1 ? '' : 's'} in its first commit${made.identity === 'tars' ? ', signed Tars as git has no name of yours' : ''}.` };
    if (made.code === 'already-a-repository') {
      return (await gitOk(project, ['rev-parse', '--verify', '--quiet', 'HEAD']))
        ? { step, done: true, text: 'It is a git repository already, with its first commit.' }
        : { step, done: false, text: 'It is a git repository with no first commit yet: commit once, and the rest follows.' };
    }
    return { step, done: false, text: sentence(made.error) };
  }
  if (step === 'github') {
    const created = await createGithubRepository(project, { isProject, ...ghRun(getAppSettings()) });
    if (created.success) return { step, done: true, repository: created.repository, text: `Created the private repository ${created.repository} on GitHub, and pushed to it.` };
    // A remote there already is the step's end, unless its branch never reached it (`finish`, the command to run).
    return { step, done: created.code === 'has-remote' && !created.finish, text: sentence(created.error) };
  }
  if (step === 'ci') {
    const offer = (await setupOffer(project, [])).ci;
    if (offer.state === 'present') return { step, done: true, text: `It has a CI workflow already: ${path.relative(project, offer.path)}.` };
    const written = await writeCi(project, { protectedPaths: agentFolders() });
    if ('code' in written) return { step, done: false, text: sentence(written.error) };
    return { step, done: true, branch: written.branch, text: `Committed the CI workflow on ${written.branch}, not pushed.` };
  }
  // claudeMd: the team as it will be named, and the project's agents already there.
  const team = [...teamOf(project, agents.values()), ...planned.filter(m => !teamOf(project, agents.values()).some(a => a.name === m.name))];
  const written = await writeClaudeMd(project, team);
  if ('code' in written) return { step, done: written.code === 'exists', text: written.code === 'exists' ? 'It has its CLAUDE.md already: nothing was written over it.' : sentence(written.error) };
  return { step, done: true, text: 'Wrote CLAUDE.md: the checks, each agent\'s area, and how a change is delivered.' };
}

export function registerFirstRunHandlers(deps: FirstRunDeps): void {
  const isProject = (p: string) => {
    const wanted = path.resolve(p);
    return deps.projectPaths().some(known => typeof known === 'string' && known && path.resolve(known) === wanted);
  };

  ipcMain.handle('project:git-init', async (_event, projectPath: unknown) =>
    gitInit(typeof projectPath === 'string' ? projectPath : '', { isProject }));

  // gh as Settings names it (CLI paths), as the sign-in and the repository run it.
  ipcMain.handle('project:readiness', async (_event, projectPath: unknown) =>
    projectReadiness(typeof projectPath === 'string' ? projectPath : '', { isProject, ...ghRun(deps.getAppSettings()) }));

  registerGithubHandlers({ getAppSettings: deps.getAppSettings, isProject });

  ipcMain.handle('teams:deploy', async (_event, params: TeamDeployParams) => deployTeam(params, {
    isProject,
    takenNames: projectPath => new Set([...agents.values()]
      .filter(a => a.projectPath && path.resolve(a.projectPath) === path.resolve(projectPath))
      .map(a => a.name ?? '')),
    hasCommit: projectPath => gitOk(projectPath, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    branchExists: (projectPath, branch) => gitOk(projectPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]),
    worktreeExists: (projectPath, branch) => {
      const where = resolveWorktreePath(projectPath, branch);
      return !!where && fs.existsSync(where);
    },
    // Made by this deploy moments ago for a member that then failed, never used: --force takes the dependencies
    // cloned into it (ignored files) with it, as agent-remove.ts does for a member it removes.
    removeWorktree: async (projectPath, branch) => {
      const where = resolveWorktreePath(projectPath, branch);
      if (!where) return;
      try {
        await safeGit(projectPath, ['worktree', 'remove', where, '--force'], { env: { LC_ALL: 'C' } });
      } catch (err) {
        throw new Error(String((err as { stderr?: unknown }).stderr ?? (err as Error).message).trim().replace(/^(fatal|error): /, ''));
      }
    },
    deleteBranch: async (projectPath, branch) => {
      try {
        await safeGit(projectPath, ['branch', '-D', branch], { env: { LC_ALL: 'C' } });
      } catch (err) {
        throw new Error(String((err as { stderr?: unknown }).stderr ?? (err as Error).message).trim().replace(/^error: /, ''));
      }
    },
    claudeSignIn: () => claudeSignIn(deps.getAppSettings),
    create: config => deps.createAgent(config),
    remove: id => removeAgent(id),
    start: (id, prompt, options) => launchAgent(id, prompt, options),
    saveRole: (id, role) => {
      const agent = agents.get(id);
      if (!agent) return;
      agent.savedPrompt = role;
      saveAgents();
    },
    setFirstTask: (id, task) => {
      if (setFirstTask(agents.get(id), task).success) saveAgents();
    },
    setupStep: (step, projectPath, team) => setupStep(step, projectPath, team, isProject, deps.getAppSettings),
  }));
}
