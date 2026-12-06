'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FolderPlus, MessageSquare, Plus } from 'lucide-react';
import { AgentMark, Button, ErrorState, StatusBadge, StatusSquare } from '@/components/ui';
import { useElectronAgents, useElectronFS } from '@/hooks/useElectron';
import { useAgentDialogTerminal } from '@/components/AgentWorld/useAgentDialogTerminal';
import { ADD_PROJECT_REQUEST } from '@/lib/add-project';
import {
  agentLine, dateLine, homeAgents, homeLabel, homeProject, homeView, stateOf, subOf,
} from '@/lib/home';
import { TERMINAL_SURFACE_CLASS } from '@/lib/terminal-theme';
import type { AgentStatus } from '@/types/electron';
import { HomeAsk } from './HomeAsk';

/** The word beside a name, with its square: hollow for an agent asleep. */
function State({ agent }: { agent: AgentStatus }) {
  const { word, tone, hollow } = stateOf(agent);
  return (
    <span className="flex items-center gap-1.5 shrink-0">
      <StatusSquare tone={tone} hollow={hollow} />
      <StatusBadge tone={tone} className={hollow ? 'text-text-muted' : ''}>{word}</StatusBadge>
    </span>
  );
}

/** One agent of a list (`agent <name>` in `The others` and `Your agents`): its mark, name, CLI and state, then its line. */
function AgentRow({ agent, now }: { agent: AgentStatus; now: Date }) {
  const name = agent.name || agent.id;
  return (
    <li data-home-agent={agent.id} className="flex flex-col gap-2 py-5 border-t border-border">
      <div className="flex items-center gap-2.5 min-w-0">
        <AgentMark name={name} orchestrator={agent.role === 'orchestrator'} />
        <span className="text-[16px] font-medium leading-[1.45] text-foreground truncate">{name}</span>
        <span className="font-mono text-[11.5px] leading-[1.45] text-text-muted truncate">{subOf(agent)}</span>
        <span className="flex-1" />
        <State agent={agent} />
      </div>
      <p className="text-[15px] leading-[1.45] text-text-secondary break-words">{agentLine(agent, now)}</p>
    </li>
  );
}

/** A list of agents under its caption, 13 in the muted ink, then a line above each. */
function AgentList({ caption, agents, now }: { caption: string; agents: AgentStatus[]; now: Date }) {
  return (
    <section aria-label={caption} className="flex flex-col">
      <h2 className="text-[13px] font-medium leading-[1.45] text-text-muted">{caption}</h2>
      <ul className="mt-2 flex flex-col">
        {agents.map(agent => <AgentRow key={agent.id} agent={agent} now={now} />)}
      </ul>
    </section>
  );
}

/**
 * The rows the terminal in front keeps at least: its box is 240 high whatever stands above it, and a box squeezed
 * under that is never fitted, so the agent's program is never resized to a row or two (the Audit's S1 on #766).
 */
const FOCUS_MIN_ROWS = 8;

/** The agent in front (`Focus`): its head on the raised surface, then its own terminal, live. */
function Focus({ agent }: { agent: AgentStatus }) {
  const { terminalRef } = useAgentDialogTerminal({
    open: true, agent, isFullscreen: false, skipHistoricalOutput: true, focusOnOpen: false, minRows: FOCUS_MIN_ROWS,
  });
  const name = agent.name || agent.id;
  return (
    <section aria-label={`${name}'s terminal`} data-home-focus={agent.id} className="w-[640px] max-w-[62%] shrink-0 flex flex-col min-h-[240px]">
      <div className="h-11 px-4 flex items-center gap-2.5 bg-card shrink-0 min-w-0">
        <AgentMark name={name} orchestrator={agent.role === 'orchestrator'} />
        <span className="text-[14.5px] font-medium leading-[1.45] text-foreground truncate">{name}</span>
        <span className="font-mono text-[11.5px] leading-[1.45] text-text-muted truncate">
          {[agent.branchName, agent.model].filter(Boolean).join(' · ')}
        </span>
        <span className="flex-1" />
        <State agent={agent} />
      </div>
      <div className={`flex-1 min-h-0 py-4 px-5 ${TERMINAL_SURFACE_CLASS}`}>
        <div ref={terminalRef} className="w-full h-full" />
      </div>
    </section>
  );
}

/**
 * Home (direction B, PR 3), the first icon at the sidebar's foot: a project's agents. Frames `B · Home` and its
 * states in design/modern-a.pen. Its date line names the project; its title counts the agents at work; the
 * question waiting longest is on top, answered here; the orchestrator's terminal is in front while it works, the
 * others listed beside it. With none at work, they are listed alone; with no agent, Add a project and Talk to
 * Tars; with none read because the read failed, that it could not read them, and Retry, and the same when it has no
 * agent and the projects could not be read. What it says is src/lib/home.ts's.
 */
export default function HomePage() {
  const router = useRouter();
  const { agents, isLoading, readFailed, refresh } = useElectronAgents();
  const { projects, isLoading: projectsLoading, readFailed: projectsReadFailed, refresh: refreshProjects } = useElectronFS();
  // The project on screen stays while it has an agent: nothing elsewhere moves the page.
  const [kept, setKept] = useState<string | null>(null);
  const project = homeProject(agents, kept);
  useEffect(() => { setKept(project); }, [project]);
  // The ages and the date follow the clock, a minute at a time.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  if (isLoading || projectsLoading) return null;
  // A list that could not be read is not an empty one: "No agent yet" would ask
  // someone to make again the projects they have. Agents read earlier stay.
  if (readFailed && agents.length === 0) {
    return <ErrorState title="Tars could not read your agents" onRetry={refresh} />;
  }
  // The same for the projects, which only the page with no agent counts: "no project yet" and Add a project would
  // ask for them again. With agents, or projects an earlier read brought, the page shows them: an error only when
  // there is nothing to show (as for the agents above). Tars's sentence alone:
  // what main rejected with is in the console.
  if (projectsReadFailed && agents.length === 0 && projects.length === 0) {
    return <ErrorState title="Tars could not read your projects" onRetry={refreshProjects} />;
  }

  const list = homeAgents(agents, project);
  const view = homeView(list, projects.length);
  const byId = new Map(list.map(agent => [agent.id, agent]));
  const focus = view.focus ? byId.get(view.focus) : undefined;
  const asker = view.ask ? byId.get(view.ask) : undefined;
  const others = view.others.map(id => byId.get(id)).filter((a): a is AgentStatus => !!a);
  const canMakeChat = agents.some(agent => agent.role === 'orchestrator' && !!agent.projectPath);

  return (
    <div className={`flex flex-col gap-8 ${view.state === 'busy' ? 'h-[calc(100vh-92px)]' : ''}`}>
      <header className="flex items-end gap-4 shrink-0">
        <div className="min-w-0 flex flex-col gap-2.5">
          <p className="font-mono text-[12px] leading-[1.45] text-text-muted">{dateLine(homeLabel(project, projects.length), now)}</p>
          <h1 className="text-[44px] font-semibold leading-[1.1] tracking-[-1.32px] text-foreground">{view.title}</h1>
          <p className="text-[17px] leading-[1.4] text-text-secondary">{view.subtitle}</p>
        </div>
        <span className="flex-1" />
        {view.state !== 'empty' && (
          <Button
            variant="secondary"
            disabled={!canMakeChat}
            title={canMakeChat ? 'New chat' : 'A chat is with the orchestrator of a project, and no project has one yet.'}
            onClick={() => router.push('/chats?new=1')}
            className="shrink-0"
          >
            <Plus className="w-[15px] h-[15px]" />
            New chat
          </Button>
        )}
      </header>

      {asker && <HomeAsk agent={asker} />}

      {view.state === 'busy' && focus && (
        <div className="flex-1 min-h-[240px] flex gap-10">
          <Focus agent={focus} />
          <div className="flex-1 min-w-0 overflow-y-auto">
            {others.length > 0 && <AgentList caption="The others" agents={others} now={now} />}
          </div>
        </div>
      )}

      {view.state === 'idle' && (
        <div className="w-[760px] max-w-full">
          <AgentList caption="Your agents" agents={others} now={now} />
        </div>
      )}

      {view.state === 'empty' && (
        <div className="w-[760px] max-w-full flex flex-col gap-5 pt-2">
          <div className="flex gap-2.5">
            <Button variant="primary" onClick={() => window.dispatchEvent(new Event(ADD_PROJECT_REQUEST))}>
              <FolderPlus className="w-[15px] h-[15px]" />
              Add a project
            </Button>
            <Button variant="secondary" onClick={() => router.push('/chat')}>
              <MessageSquare className="w-[15px] h-[15px]" />
              Talk to Tars
            </Button>
          </div>
          <p className="w-[600px] max-w-full text-[15px] leading-[1.45] text-text-muted">
            Tars, all projects, answers about every project at once, even before the first agent.
          </p>
        </div>
      )}
    </div>
  );
}
