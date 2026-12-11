import { describe, it, expect } from 'vitest';
import { claudeStepState, setupItems, setupChoice, githubLine, teamLine, firstTaskPreview, type SetupFacts } from '../../src/lib/first-run';

/**
 * The first run's window in 2.0.8 (FRO-868 to FRO-872; frames `First run (2.0.8)` and `First run (2.0.8) · states`),
 * written from the tickets before the window's code (QA, 11/12, t-9cfff393), on #889's facts: teams.deploy's `setup`
 * (repository, github, ci, claudeMd, in that order), electronAPI.github (GhStatus) and the readiness with its CI
 * preview. These functions give each fact its words and its way on; the window draws them.
 *
 * How it can fail, written before the code:
 * W1. (FRO-871) While `claude auth status` has not answered (up to 20 s), the Claude step offers Sign in, and a
 *     signed-in user signs in again for nothing. It must read "checking", with no Sign in.
 * W2. (FRO-871) A Claude Code signed out, or whose check failed, offers no Sign in; a missing Claude Code offers one,
 *     which cannot work.
 * W3. (FRO-869) The setup is not one list under the folder in main's order (repository, github, ci, claudeMd), or the
 *     list offers a line the folder does not need: a repository already there with its first commit, a remote already
 *     there, a CLAUDE.md already written, a CI for a stack Tars cannot test.
 * W4. (FRO-869) A line is not ticked by default, or a line that writes a file (the CI workflow, CLAUDE.md) has no
 *     "see it" with what it would write.
 * W5. (FRO-870, the owner's answer of 11/12) "Create a private GitHub repository and push" is not offered, or not
 *     ticked, when gh is signed in and the folder has no remote; or it is offered while gh is signed out, missing, or
 *     still being checked, where it could only fail.
 * W6. (FRO-869) A line the user unticked is still asked of the deploy: the choice handed to teams.deploy names the
 *     ticked lines alone, each as true.
 * W7. (FRO-870) gh signed out offers no "sign in to GitHub"; gh missing offers one that cannot work; gh still being
 *     checked offers one too early; a GitHub remote is not said as done, with its owner/name; a remote off GitHub is
 *     not said.
 * W8. (FRO-869) The orchestrator's first task does not say, after the brief, that it delivers the CI workflow as a
 *     pull request when the CI line is ticked; or says so when it is not; or loses the brief.
 * W9. (FRO-872) The team step needs two clicks to deploy (Deploy the team, then Deploy N agents) when nothing was
 *     edited, or does not say how many agents; editing the team is not offered.
 */

const PREVIEW_CI = { content: 'name: CI\non: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n', checks: ['npm ci', 'npm run test'] };
const PREVIEW_MD = '# harbor\n\nThe team: Orchestrator, Frontend.\n';

/** A plain folder, gh signed in as octocat, a Node stack, no CLAUDE.md: every line applies. */
function plain(over: Partial<SetupFacts> = {}): SetupFacts {
  return {
    git: { repository: false, hasCommit: false },
    remote: null,
    gh: { installed: true, signedIn: true, account: 'octocat', error: null },
    ci: { preview: PREVIEW_CI },
    claudeMd: { exists: false, preview: PREVIEW_MD },
    ...over,
  };
}

describe('W1, W2. the Claude step', () => {
  it('W1. reads checking, with no Sign in, while claude auth status has not answered', () => {
    for (const account of [null, { signedIn: null, email: null, subscriptionType: null, error: null }]) {
      const s = claudeStepState(account);
      expect(s.done).toBe(false);
      expect(s.word).toMatch(/^checking/);
      expect(s.canSignIn, JSON.stringify(account)).toBe(false);
    }
  });
  it('W2. offers Sign in once it answers signed out, or its check failed; never for a missing Claude Code', () => {
    expect(claudeStepState({ signedIn: false, email: null, subscriptionType: null, error: null }).canSignIn).toBe(true);
    expect(claudeStepState({ signedIn: null, email: null, subscriptionType: null, error: 'claude did not answer' }).canSignIn).toBe(true);
    expect(claudeStepState({ signedIn: null, email: null, subscriptionType: null, error: null, code: 'cli-missing' }).canSignIn).toBe(false);
    const signedIn = claudeStepState({ signedIn: true, email: 'new.user@example.com', subscriptionType: 'pro', error: null });
    expect(signedIn).toMatchObject({ done: true, canSignIn: false });
    expect(signedIn.word).toContain('new.user@example.com');
  });
});

describe('W3, W4, W5. the setup list under the folder', () => {
  it('W3, W4. a plain folder: the four lines, in main\'s order, every one ticked', () => {
    const items = setupItems(plain());
    expect(items.map(i => i.step)).toEqual(['repository', 'github', 'ci', 'claudeMd']);
    expect(items.every(i => i.checked)).toBe(true);
    expect(items.find(i => i.step === 'repository')!.label).toMatch(/repository/i);
    expect(items.find(i => i.step === 'ci')!.label).toMatch(/CI workflow/i);
    expect(items.find(i => i.step === 'claudeMd')!.label).toMatch(/CLAUDE\.md/);
  });
  it('W4. the lines that write a file show it: the CI workflow and CLAUDE.md, as main would write them', () => {
    const items = setupItems(plain());
    expect(items.find(i => i.step === 'ci')!.seeIt).toBe(PREVIEW_CI.content);
    expect(items.find(i => i.step === 'claudeMd')!.seeIt).toBe(PREVIEW_MD);
  });
  it('W5. the GitHub line, as the owner chose it: offered and ticked when gh is signed in and there is no remote', () => {
    const github = setupItems(plain()).find(i => i.step === 'github')!;
    expect(github.label).toBe('Create a private GitHub repository and push');
    expect(github.checked).toBe(true);
  });
  it('W5. no GitHub line while gh is signed out, missing or still being checked', () => {
    for (const gh of [
      { installed: true, signedIn: false, account: null, error: null },
      { installed: false, signedIn: null, account: null, error: null },
      null,
    ]) {
      expect(setupItems(plain({ gh })).map(i => i.step), JSON.stringify(gh)).toEqual(['repository', 'ci', 'claudeMd']);
    }
  });
  it('W3. no line the folder does not need', () => {
    const made = plain({ git: { repository: true, hasCommit: true }, remote: { name: 'origin', github: 'octocat/harbor' } });
    expect(setupItems(made).map(i => i.step)).toEqual(['ci', 'claudeMd']);
    // A repository with no first commit still needs one: the line stays.
    expect(setupItems(plain({ git: { repository: true, hasCommit: false } })).map(i => i.step)[0]).toBe('repository');
    expect(setupItems(plain({ claudeMd: { exists: true } })).map(i => i.step)).not.toContain('claudeMd');
    expect(setupItems(plain({ ci: { why: 'no test command Tars knows for this stack' } })).map(i => i.step)).not.toContain('ci');
    // A remote off GitHub: no repository to create there.
    expect(setupItems(plain({ git: { repository: true, hasCommit: true }, remote: { name: 'origin', github: null } })).map(i => i.step)).not.toContain('github');
  });
});

describe('W6. what the deploy is asked', () => {
  it('names the ticked lines alone, each as true', () => {
    const items = setupItems(plain()).map(i => (i.step === 'claudeMd' || i.step === 'github' ? { ...i, checked: false } : i));
    expect(setupChoice(items)).toEqual({ repository: true, ci: true });
  });
  it('asks nothing of a list all unticked, or empty', () => {
    expect(setupChoice(setupItems(plain()).map(i => ({ ...i, checked: false })))).toEqual({});
    expect(setupChoice([])).toEqual({});
  });
});

describe('W7. the GitHub line of the project step', () => {
  it('offers sign in to GitHub when gh is signed out, and only then', () => {
    expect(githubLine({ installed: true, signedIn: false, account: null, error: null }, null)).toMatchObject({ action: 'sign-in', done: false });
    expect(githubLine({ installed: false, signedIn: null, account: null, error: null }, null)).toMatchObject({ action: null, done: false });
    expect(githubLine({ installed: false, signedIn: null, account: null, error: null }, null).text).toMatch(/not installed/i);
    expect(githubLine(null, null)).toMatchObject({ action: null, done: false });
    expect(githubLine(null, null).text).toMatch(/checking/i);
  });
  it('says a GitHub remote done, with its owner and name', () => {
    const line = githubLine({ installed: true, signedIn: true, account: 'octocat', error: null }, { name: 'origin', github: 'octocat/harbor' });
    expect(line).toMatchObject({ action: null, done: true });
    expect(line.text).toContain('octocat/harbor');
  });
  it('says a remote off GitHub, by its name', () => {
    const line = githubLine({ installed: true, signedIn: true, account: 'octocat', error: null }, { name: 'gitlab', github: null });
    expect(line.done).toBe(false);
    expect(line.text).toMatch(/gitlab/);
    expect(line.text).toMatch(/not on GitHub/i);
  });
  it('signed in with no remote: says who, and leaves the repository to the list', () => {
    const line = githubLine({ installed: true, signedIn: true, account: 'octocat', error: null }, null);
    expect(line).toMatchObject({ action: null, done: false });
    expect(line.text).toContain('octocat');
  });
});

describe('W8. the orchestrator\'s first task', () => {
  it('the brief, then the CI workflow to deliver as a pull request when the CI line is ticked', () => {
    const task = firstTaskPreview('Build the landing page.', { ci: true });
    expect(task.startsWith('Build the landing page.')).toBe(true);
    expect(task).toMatch(/CI workflow/i);
    expect(task).toMatch(/pull request/i);
  });
  it('the brief alone when the CI line is not ticked', () => {
    expect(firstTaskPreview('Build the landing page.', { repository: true })).toBe('Build the landing page.');
  });
  it('the CI delivery alone when there is no brief', () => {
    expect(firstTaskPreview('  ', { ci: true })).toMatch(/pull request/i);
    expect(firstTaskPreview('', {})).toBe('');
  });
});

describe('W9. the team step', () => {
  it('one click deploys the team as drawn, naming how many agents, and editing stays one click away', () => {
    expect(teamLine(6)).toEqual({ deploy: 'Deploy 6 agents', edit: 'Edit the team' });
    expect(teamLine(1).deploy).toBe('Deploy 1 agent');
  });
});
