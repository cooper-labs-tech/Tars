'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { BrandMark } from '@/components/Brand';
import NewChatModal from '@/components/NewChatModal';
import { ClaudeAccountLoginModal } from '@/components/Settings/ClaudeAccountLoginModal';
import { Button, StatusSquare, Textarea } from '@/components/ui';
import type { StatusTone } from '@/components/ui';
import { useClaudeAccounts } from '@/hooks/useClaudeAccounts';
import { useElectronAgents, useElectronFS } from '@/hooks/useElectron';
import { useElectronTeamTemplates } from '@/hooks/useElectronTeamTemplates';
import { lastPathPart } from '@/lib/display-path';
import { ipcReason } from '@/lib/ipc-error';
import type { TeamTemplateMember } from '@/types/electron';
import {
  claudeStepState, deployOutcome, githubLine, readinessLines, setupChoice, setupItems, setupLines, teamLine, teamSummary,
  type SetupFacts, type SetupLine, type SetupStep,
} from '@/lib/first-run';
import { GitHubSignInModal } from './GitHubSignInModal';
import { useFirstRunHold } from './hold';

type Api = NonNullable<typeof window.electronAPI>;
type Readiness = Extract<Awaited<ReturnType<NonNullable<Api['project']>['readiness']>>, { success: true }>;
type Offer = Extract<Awaited<ReturnType<NonNullable<Api['projectSetup']>['offer']>>, { success: true }>;
type Said = { tone: StatusTone; text: string; step?: SetupStep };

/** The list's facts, from main's readiness and offers. */
function factsOf(r: Readiness, offer: Offer | null, folder: string): SetupFacts {
  const ci = offer?.ci;
  return {
    git: { repository: r.git.repository, hasCommit: r.git.hasCommit, branch: r.git.branch },
    remote: r.remote ? { name: r.remote.name, github: r.remote.github } : null,
    gh: r.gh,
    ci: ci?.state === 'offer' ? { preview: { content: ci.content, checks: ci.checks } }
      : ci && (ci.state === 'not_a_repository' || ci.state === 'no_remote') && ci.preview ? { preview: ci.preview }
        : { why: ci && 'why' in ci ? ci.why : 'not read yet' },
    claudeMd: offer ? (offer.claudeMd.state === 'offer' ? { exists: false, preview: offer.claudeMd.content } : { exists: true }) : { exists: true },
    folder: lastPathPart(folder) || folder,
  };
}

/**
 * A new user's first run (2.0.7, then 2.0.8: FRO-868 to FRO-872; frames `First run (2.0.8)` and `· states`): sign in
 * to Claude, add a project folder, deploy its team with the orchestrator's first task. Shown by its hosts while no
 * project has an agent (the new interface's empty chats page, the classic Dashboard's empty grid), and held after its
 * own deploy until Continue.
 *
 * It does on its own what it can. The Claude step offers nothing to click until `claude auth status` answers. The
 * folder's setup is one list of the lines it needs (its repository, a private GitHub repository, its CI workflow, its
 * CLAUDE.md), every one ticked, sent with the deploy: main applies it in that order before any member is made, says
 * each step in one sentence, and gives the CI branch to the orchestrator's first task (teams.deploy's `setup`, #889).
 * GitHub's sign-in runs in a Tars terminal. The team deploys in one click, or from New team after Edit the team.
 */
export default function FirstRun() {
  const { view } = useClaudeAccounts();
  const account = view?.accounts.find(a => a.id === 'default');
  const claude = claudeStepState(account);
  const { projects, openFolderDialog, refresh } = useElectronFS();
  const { createAgent, startAgent } = useElectronAgents();
  const { teams } = useElectronTeamTemplates();
  const team = teams[0] ?? null;
  const { held, hold } = useFirstRunHold();
  const [added, setAdded] = useState<string | null>(null);
  // The folder this run works on: the one added here, else one added to Tars before. Never a folder Claude Code has
  // only seen: Tars's channels refuse it as not one of its projects (the Audit's M1 on PR 580).
  const folder = added ?? projects.find(p => p.custom)?.path ?? null;
  const [ready, setReady] = useState<{ of: string; is: Readiness | null; error?: string } | null>(null);
  const [offer, setOffer] = useState<{ of: string; team: string; is: Offer | null; error?: string } | null>(null);
  // The members New team would deploy while Edit the team is open; else the default team, as the one click deploys it.
  const [edited, setEdited] = useState<TeamTemplateMember[] | null>(null);
  const [unticked, setUnticked] = useState<{ of: string; steps: SetupStep[] }>({ of: '', steps: [] });
  const [shown, setShown] = useState<SetupStep | null>(null);
  const [brief, setBrief] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [ghSigningIn, setGhSigningIn] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [said, setSaid] = useState<{ lines: Said[]; deployed: boolean; signedOut?: boolean } | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [reread, setReread] = useState(0);
  const planned = (editing && edited) || team?.members || [];
  // The offer is asked for the team the next deploy writes CLAUDE.md with (the Audit on #888): asked again whenever it changes.
  const plannedKey = JSON.stringify(planned);

  // What the folder has and lacks, read again after a sign-in or a deploy.
  useEffect(() => {
    if (!folder) return;
    let live = true;
    void window.electronAPI?.project?.readiness(folder).then(r => {
      if (live) setReady(r.success ? { of: folder, is: r } : { of: folder, is: null, error: r.error });
    }).catch((err: unknown) => { if (live) setReady({ of: folder, is: null, error: ipcReason(err, 'Tars could not read the folder.') }); });
    return () => { live = false; };
  }, [folder, reread]);

  // What it is offered, for the planned team: read again after a sign-in, a deploy, or a change of the team.
  useEffect(() => {
    if (!folder) return;
    let live = true;
    const members = JSON.parse(plannedKey) as TeamTemplateMember[];
    void window.electronAPI?.projectSetup?.offer(folder, members).then(r => {
      if (live) setOffer(r.success ? { of: folder, team: plannedKey, is: r } : { of: folder, team: plannedKey, is: null, error: r.error });
    }).catch((err: unknown) => { if (live) setOffer({ of: folder, team: plannedKey, is: null, error: ipcReason(err, 'Tars could not read what this folder is offered.') }); });
    return () => { live = false; };
  }, [folder, reread, plannedKey]);

  const addFolder = async () => {
    setAddError(null);
    try {
      const picked = await openFolderDialog();
      if (!picked) return;
      await window.electronAPI?.fs?.addCustomProject(picked);
      await refresh();
      setAdded(picked);
      setSaid(null);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    }
  };

  const known = folder && ready?.of === folder ? ready : null;
  const offered = folder && offer?.of === folder ? offer : null;
  const off = unticked.of === folder ? unticked.steps : [];
  // An offer read for another team keeps its lines, never its CLAUDE.md: "see it" waits for the planned team's.
  const stale = !!offered && offered.team !== plannedKey;
  const lines: SetupLine[] = folder && known?.is && offered
    ? setupItems(factsOf(known.is, offered.is, folder))
      .map(l => ({ ...l, checked: !off.includes(l.step), seeIt: stale && l.step === 'claudeMd' ? undefined : l.seeIt }))
    : [];
  const choice = setupChoice(lines);
  const github = known?.is ? githubLine(known.is.gh, known.is.remote, window.electronAPI?.platform ?? '') : null;
  const gitMissing = known?.is ? readinessLines(known.is).filter(l => l.key === 'git') : [];
  const branch = known?.is?.git.repository && known.is.git.hasCommit ? known.is.git.branch : null;
  const folderWord = folder
    ? [lastPathPart(folder) || folder, !known ? 'reading the folder' : known.error ?? (branch ? `a git repository on ${branch}` : 'not a git repository')].join(' · ')
    : null;
  const buttons = teamLine(team?.members.length ?? 0);

  const toggle = (step: SetupStep) => setUnticked(u => {
    const steps = u.of === folder ? u.steps : [];
    return { of: folder ?? '', steps: steps.includes(step) ? steps.filter(s => s !== step) : [...steps, step] };
  });

  // One click: the default team, untouched, as New team would deploy it, with the ticked list. The panel is held
  // until Continue, so each step's sentence is read before the agents' page takes its place.
  const deploy = async (opts?: { signedOutOk?: boolean }) => {
    const deployTeam = window.electronAPI?.teams?.deploy;
    if (!folder || !team || !deployTeam) return;
    hold(true);
    setDeploying(true);
    setSaid(null);
    try {
      const words = brief.trim() || undefined;
      const answer = await deployTeam({ projectPath: folder, members: team.members, brief: words, startOnDeploy: true, signedOutOk: opts?.signedOutOk, setup: choice });
      const outcome = deployOutcome(answer, { brief: words, lead: team.members.find(m => m.role === 'orchestrator')?.name });
      const out: Said[] = setupLines(answer.setup);
      if (answer.success) out.push({ tone: 'running', text: `Deployed ${answer.agentIds.length} agent${answer.agentIds.length === 1 ? '' : 's'}.` });
      out.push(...outcome.lines.map(text => ({ tone: outcome.tone, text })));
      setSaid({ lines: out, deployed: answer.success && answer.agentIds.length > 0, signedOut: outcome.offer === 'signed-out' });
      if (!answer.success) hold(false);
    } catch (err) {
      setSaid({ lines: [{ tone: 'error', text: ipcReason(err, 'The team could not be deployed.') }], deployed: false });
      hold(false);
    } finally {
      setDeploying(false);
      setReread(n => n + 1);
    }
  };

  const deployed = !!said?.deployed && held;

  return (
    <section role="region" aria-label="First run" className="h-full overflow-y-auto flex flex-col items-center gap-3 px-6 py-6">
      <BrandMark className="w-2.5 h-2.5 mt-auto" />
      <h2 className="font-serif text-[22px] leading-[1.15] text-foreground">Set up your first project</h2>
      <p className="max-w-[560px] text-center text-[12.5px] leading-[1.45] text-text-secondary">
        Three steps, and your project&apos;s orchestrator takes its first task. It hands the work to its team and reports back here.
      </p>
      <ol className="w-full max-w-[620px] flex flex-col gap-2 mb-auto">
        <Step
          name="claude" n={1} done={claude.done}
          title="Sign in to Claude"
          detail={claude.done
            ? 'Claude Code is signed in on this computer.'
            : account?.code === 'cli-missing'
              ? 'Claude Code is not installed on this computer, or not where Settings says it is. Install it, then come back.'
              : claude.canSignIn
                ? 'Claude Code is not signed in on this computer. Every agent runs on it.'
                : 'Tars is asking Claude Code whether it is signed in on this computer.'}
          state={{ word: claude.word, tone: claude.tone }}
          action={claude.canSignIn ? <Button variant="primary" onClick={() => setSigningIn(true)}>Sign in</Button> : null}
        />
        <Step
          name="project" n={2} done={!!folder}
          title="Add a project folder"
          detail={folder ?? 'The folder your agents work in. In a git repository, they work in worktrees of their own.'}
          state={folderWord ? { word: folderWord, tone: known?.error ? 'error' : branch ? 'running' : 'waiting' } : addError ? { word: addError, tone: 'error' } : null}
          action={deployed ? null : <Button size={folder ? 'sm' : undefined} onClick={() => { void addFolder(); }}>{folder ? 'Add another' : 'Add a folder'}</Button>}
        >
          {gitMissing.map(lack => <Line key={lack.key} data={`lack-${lack.key}`} line={{ tone: 'waiting', text: lack.text }} />)}
          {folder && lines.length > 0 && !deployed && (
            // One list, every line ticked, written when the team is deployed (frame `First run (2.0.8) · states`).
            <div data-setup-list={folder} className="flex flex-col gap-2">
              <p className="text-[13px] text-foreground">Set up {lastPathPart(folder) || folder} when the team is deployed</p>
              {lines.map(line => (
                <SetupRow
                  key={line.step} line={line} onToggle={() => toggle(line.step)}
                  open={shown === line.step} onSee={() => setShown(s => s === line.step ? null : line.step)}
                  disabled={deploying}
                />
              ))}
            </div>
          )}
          {offered?.error && <Line line={{ tone: 'error', text: offered.error }} />}
          {github && !deployed && (
            <div data-github-line={github.done ? 'done' : github.action ?? 'none'}>
              <Line line={{ tone: github.done ? 'running' : github.action ? 'waiting' : 'idle', text: github.text }}>
                {github.action === 'sign-in' && window.electronAPI?.github && (
                  <Button size="sm" className="font-mono" onClick={() => setGhSigningIn(true)}>sign in to GitHub</Button>
                )}
              </Line>
            </div>
          )}
        </Step>
        <Step
          name="team" n={3} done={deployed} dim={!folder}
          title="Deploy its team, then give the orchestrator its first task"
          detail="An orchestrator and its members, made for this folder."
          state={null}
          action={deployed
            ? <Button variant="primary" onClick={() => hold(false)}>Continue</Button>
            : (
              <Button variant={folder && team ? 'primary' : undefined} disabled={!folder || !team || deploying} onClick={() => { void deploy(); }}>
                {deploying ? 'Deploying…' : buttons.deploy}
              </Button>
            )}
        >
          {team && !deployed && (
            <Line data="team" line={{ tone: 'idle', text: teamSummary(team) }}>
              <Button size="sm" disabled={!folder || deploying} onClick={() => setEditing(true)}>{buttons.edit}</Button>
            </Line>
          )}
          {folder && !deployed && (
            <label className="flex flex-col gap-1.5">
              <span className="text-[10.5px] uppercase tracking-[0.06em] text-text-muted">The orchestrator&apos;s first task, if you have one</span>
              <Textarea
                value={brief}
                onChange={e => setBrief(e.target.value)}
                placeholder="What should this team ship? The orchestrator starts on it and splits the work."
                className="h-[64px]"
              />
            </label>
          )}
          {said && (
            <div data-first-run-answer className="flex flex-col gap-1.5">
              {said.lines.map((l, i) => (
                <div key={i} data-setup-outcome={l.step}><Line line={l} /></div>
              ))}
              {said.signedOut && (
                <div className="flex items-center gap-1.5">
                  <Button size="sm" className="font-mono lowercase" onClick={() => setSigningIn(true)}>sign in</Button>
                  <Button size="sm" className="font-mono lowercase" disabled={deploying} onClick={() => { void deploy({ signedOutOk: true }); }}>deploy anyway</Button>
                </div>
              )}
            </div>
          )}
        </Step>
      </ol>
      {signingIn && <ClaudeAccountLoginModal accountId="default" onClose={() => setSigningIn(false)} />}
      {ghSigningIn && <GitHubSignInModal onClose={() => { setGhSigningIn(false); setReread(n => n + 1); }} />}
      {folder && (
        <NewChatModal
          open={editing}
          onClose={() => { setEditing(false); setEdited(null); }}
          // Unreachable with teamOnly; kept whole all the same: started with its task, as New agent does, a refusal said.
          onSubmit={async (projectPath, skills, prompt, model, worktree, character, name, secondaryProjectPath, permissionMode, provider, localModel, obsidianVaultPaths, effort, role, cliPath) => {
            try {
              const agent = await createAgent({ projectPath, skills, model, worktree, character, name, secondaryProjectPath, permissionMode, provider, localModel, obsidianVaultPaths, effort, role, cliPath });
              if (prompt) await startAgent(agent.id, prompt, { model, provider, localModel });
            } catch (err) {
              return { error: ipcReason(err, 'The agent could not be made.') };
            }
          }}
          projects={projects.map(p => ({ path: p.path, name: p.name }))}
          onBrowseFolder={openFolderDialog}
          initialMode="team"
          teamOnly
          initialProjectPath={folder}
          setup={choice}
          onMembers={setEdited}
        />
      )}
    </section>
  );
}

function SetupRow({ line, onToggle, open, onSee, disabled }: {
  line: SetupLine; onToggle: () => void; open: boolean; onSee: () => void; disabled: boolean;
}) {
  return (
    <div data-setup-item={line.step} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 text-xs">
        <button
          type="button" role="checkbox" aria-checked={line.checked} aria-label={line.label} disabled={disabled} onClick={onToggle}
          className={`w-3.5 h-3.5 shrink-0 flex items-center justify-center border ${line.checked ? 'bg-primary border-primary' : 'border-border-accent'} disabled:opacity-40`}
        >
          {line.checked && <Check className="w-2.5 h-2.5 text-primary-foreground" />}
        </button>
        <span className="min-w-0 flex-1 break-words text-foreground">{line.label}</span>
        {line.seeIt && (
          <Button size="sm" className="font-mono lowercase shrink-0" onClick={onSee}>{open ? 'hide it' : 'see it'}</Button>
        )}
      </div>
      {open && line.seeIt && (
        <pre className="ml-5 max-h-[240px] overflow-auto px-3 py-2.5 bg-background border border-border font-mono text-[11px] leading-[1.45] text-text-secondary whitespace-pre">{line.seeIt}</pre>
      )}
    </div>
  );
}

function Line({ line, data, children }: { line: Said; data?: string; children?: ReactNode }) {
  return (
    <div data-setup={data} className="flex items-center gap-2 text-xs">
      <StatusSquare tone={line.tone} />
      <span className={`min-w-0 flex-1 break-words ${line.tone === 'idle' ? 'text-text-muted' : 'text-foreground'}`}>{line.text}</span>
      {children && <span className="flex shrink-0 items-center gap-1.5">{children}</span>}
    </div>
  );
}

function Step({ name, n, done, dim, title, detail, state, action, children }: {
  name: string; n: number; done: boolean; dim?: boolean; title: string; detail: string;
  state: { word: string; tone: StatusTone } | null; action: ReactNode; children?: ReactNode;
}) {
  return (
    <li data-first-run-step={name} className={`flex ${children ? 'items-start' : 'items-center'} gap-3.5 px-4 py-3.5 border border-border bg-secondary`}>
      <span className={`w-[22px] h-[22px] shrink-0 flex items-center justify-center border border-border font-mono text-[11px] ${done ? 'bg-accent-dim text-accent' : 'bg-card text-text-muted'}`}>
        {done ? <Check className="w-3 h-3" /> : n}
      </span>
      <div className="min-w-0 flex-1 flex flex-col gap-[3px]">
        <p className={`text-[13.5px] ${dim ? 'text-text-muted' : 'text-foreground'}`}>{title}</p>
        <p className="text-[11.5px] leading-[1.45] text-text-muted break-words">{detail}</p>
        {state && (
          <p className="flex items-center gap-1.5 font-mono text-[11px]">
            <StatusSquare tone={state.tone} />
            <span className={state.tone === 'running' ? 'text-status-running' : state.tone === 'waiting' ? 'text-status-waiting' : state.tone === 'error' ? 'text-danger' : 'text-text-muted'}>{state.word}</span>
          </p>
        )}
        {children && <div className="mt-1.5 flex flex-col gap-1.5">{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </li>
  );
}
