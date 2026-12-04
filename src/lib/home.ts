import type { AgentStatus } from '@/types/electron';
import type { StatusTone } from '@/components/ui/StatusBadge';
import { permissionAskLine } from '@/lib/permission-ask';

/**
 * What Home says (direction B, PR 3): a project's agents, the one in front, the
 * question that waits longest, and a line for each of the others. Frames `B ·
 * Home`, `B · Home, nothing asks`, `B · Home, no agent at work` and `B · Home,
 * no agent yet` in design/modern-a.pen. The ways it can fail are listed, and
 * pinned, in __tests__/lib/home.test.ts.
 */

export type HomeAgent = Pick<
  AgentStatus,
  | 'id' | 'name' | 'status' | 'role' | 'kind' | 'projectPath' | 'provider' | 'model' | 'branchName'
  | 'permissionAsk' | 'checkpoint' | 'taskBanner' | 'currentTask' | 'asleepSince' | 'lastActivity' | 'stoppedBy'
>;

/** Running, or waiting on the person: what Home counts as at work. */
const atWork = (a: HomeAgent) => a.status === 'running' || a.status === 'waiting';
/** A question Tars holds for the agent, which the banner can answer. */
const holdsAsk = (a: HomeAgent) => permissionAskLine(a) !== null;
const time = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : NaN;
};
const latest = (a: HomeAgent) => time(a.lastActivity) || 0;
const label = (a: HomeAgent) => a.name || a.id;
/** An agent of a project, not a chat's runner, which the sidebar shows as its chat. */
const ownAgent = (a: HomeAgent) => a.kind !== 'chat' && !!a.projectPath;

/**
 * The agents Home lists: the project's own, the orchestrator first, then by name, the asleep last. The order
 * never follows the activity, which every repaint of a terminal moves.
 */
export function homeAgents<T extends HomeAgent>(agents: T[], project: string | null): T[] {
  const rank = (a: HomeAgent) => (a.role === 'orchestrator' ? 0 : a.status === 'asleep' ? 2 : 1);
  return agents
    .filter(a => ownAgent(a) && a.projectPath === project)
    .sort((a, b) => rank(a) - rank(b) || label(a).localeCompare(label(b)));
}

/**
 * The project Home shows. The one on screen while it has an agent, so that nothing elsewhere moves the page under
 * the person; otherwise the project where a question has waited longest, then where an agent works most recently,
 * then the latest active. None without an agent.
 */
export function homeProject(agents: HomeAgent[], previous: string | null): string | null {
  const own = agents.filter(ownAgent);
  if (!own.length) return null;
  if (previous && own.some(a => a.projectPath === previous)) return previous;
  const asking = own.filter(holdsAsk).sort((a, b) => time(a.permissionAsk?.askedAt) - time(b.permissionAsk?.askedAt));
  if (asking.length) return asking[0].projectPath;
  const byLatest = (list: HomeAgent[]) => [...list].sort((a, b) => latest(b) - latest(a));
  const working = byLatest(own.filter(atWork));
  return (working[0] ?? byLatest(own)[0]).projectPath;
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

/** "One" to "Nine", then the figure. */
export function countWord(count: number): string {
  return WORDS[count] ?? String(count);
}

/** The folder's name, as the sidebar heads a project. */
const nameOf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/** What the date line names: the project, or why there is none. */
export function homeLabel(project: string | null, projectCount: number): string {
  if (project) return nameOf(project);
  return projectCount === 0 ? 'no project yet' : 'no agent yet';
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "atlas-api · friday 4 december", in the person's own time, lower case as B writes it. */
export function dateLine(name: string, now: Date): string {
  return `${name} · ${DAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}`;
}

export interface HomeView {
  /** busy: at least one agent at work; idle: agents, none at work; empty: no agent. */
  state: 'busy' | 'idle' | 'empty';
  title: string;
  subtitle: string;
  /** The agent whose question the banner shows: the one waiting longest. */
  ask: string | null;
  /** The agent whose terminal is in front. */
  focus: string | null;
  /** The rest, in homeAgents's order. */
  others: string[];
}

/** The page, from the project's agents in homeAgents's order. */
export function homeView(agents: HomeAgent[], projectCount: number): HomeView {
  if (!agents.length) {
    return {
      state: 'empty',
      title: 'No agent yet.',
      subtitle: projectCount === 0
        ? 'Add a project, then give it an orchestrator: its chat opens here.'
        : 'Give a project an orchestrator: its chat opens here.',
      ask: null, focus: null, others: [],
    };
  }
  const working = agents.filter(atWork);
  if (!working.length) {
    return {
      state: 'idle', title: 'No agent at work.', subtitle: 'They wait for a task: give one in a chat.',
      ask: null, focus: null, others: agents.map(a => a.id),
    };
  }
  const asking = working.filter(a => a.status === 'waiting').length;
  const subtitle = asking === 0
    ? 'Nothing asks you anything.'
    : `${countWord(asking)} ${asking === 1 ? 'asks' : 'ask'} you something.${asking < working.length ? ' The rest can wait.' : ''}`;
  const focus = (working.find(a => a.role === 'orchestrator') ?? working[0]).id;
  const held = agents.filter(holdsAsk).sort((a, b) => time(a.permissionAsk?.askedAt) - time(b.permissionAsk?.askedAt));
  return {
    state: 'busy',
    title: `${countWord(working.length)} ${working.length === 1 ? 'agent' : 'agents'} at work.`,
    subtitle,
    ask: held[0]?.id ?? null,
    focus,
    others: agents.filter(a => a.id !== focus).map(a => a.id),
  };
}

/** The word beside an agent's name, its tone, and whether its square is hollow (asleep). */
export function stateOf(a: Pick<HomeAgent, 'status'>): { word: string; tone: StatusTone; hollow: boolean } {
  switch (a.status) {
    case 'running': return { word: 'working', tone: 'running', hollow: false };
    case 'waiting': return { word: 'asks you', tone: 'waiting', hollow: false };
    case 'asleep': return { word: 'asleep', tone: 'idle', hollow: true };
    case 'error': return { word: 'error', tone: 'error', hollow: false };
    case 'stopped': return { word: 'stopped', tone: 'idle', hollow: false };
    default: return { word: 'idle', tone: 'idle', hollow: false };
  }
}

/** What names the agent's CLI beside its name: a claude agent's model, any other CLI's own name. */
export function subOf(a: Pick<HomeAgent, 'provider' | 'model'>): string {
  const provider = a.provider ?? 'claude';
  return provider === 'claude' ? a.model || 'claude' : provider;
}

const pad = (v: number) => String(v).padStart(2, '0');
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** How long ago: just now, 12m ago, 2h ago (under a day), yesterday, 3d ago; '' for a date that does not parse. */
export function ageOf(iso: string, now: Date): string {
  const at = time(iso);
  if (Number.isNaN(at)) return '';
  const minutes = Math.max(0, Math.floor((now.getTime() - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  const days = Math.round((startOfDay(now) - startOfDay(new Date(at))) / 86_400_000);
  return days <= 1 ? 'yesterday' : `${days}d ago`;
}

/** A sentence's first letter in lower case, unless the word is an acronym (QA, PR); its final full stop dropped. */
function inSentence(line: string): string {
  const text = line.trim().replace(/\.$/, '');
  return /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
}

/** The line under an agent's name: what it does, asks, did last, or how it sleeps. */
export function agentLine(a: HomeAgent, now: Date): string {
  switch (a.status) {
    case 'asleep': {
      const since = time(a.asleepSince);
      if (Number.isNaN(since)) return 'Asleep. It wakes when it is given a task.';
      const at = new Date(since);
      return `Asleep since ${at.getHours()}:${pad(at.getMinutes())}. It wakes when it is given a task.`;
    }
    case 'waiting': {
      if (!a.permissionAsk) return 'Waits on you in its terminal.';
      // Its own words, said since its task began; else what it asks, which the banner shows whole.
      const task = a.taskBanner?.task;
      if (a.checkpoint && (!task || time(a.checkpoint.at) >= time(task.startedAt))) return a.checkpoint.line;
      return a.permissionAsk.tool === 'Bash' ? 'Asks to run a command.' : `Asks to use ${a.permissionAsk.tool}.`;
    }
    case 'running': {
      const task = a.taskBanner?.task;
      const own = a.checkpoint;
      if (own && (!task || time(own.at) >= time(task.startedAt))) return own.line;
      return task?.firstLine || a.currentTask || 'At work.';
    }
    case 'error': return 'Stopped on an error.';
    case 'stopped': return a.stoppedBy ? `Stopped by ${a.stoppedBy}.` : 'Stopped.';
    default: {
      if (!a.checkpoint) return 'Waits for a task.';
      const age = ageOf(a.checkpoint.at, now);
      return `Last: ${inSentence(a.checkpoint.line)}${age ? `, ${age}` : ''}.`;
    }
  }
}

/**
 * Under a call that overflows its block (`B · Home, a long call`: 160 high, then it scrolls): how many lines it
 * holds, so the person scrolls before allowing it. Whether it overflows is measured, not counted: a single line
 * wraps past the block as surely as forty do.
 */
export function callCaption(lineCount: number, overflows: boolean): string {
  if (!overflows) return '';
  return `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}. The call scrolls here; the answers stay.`;
}

const WITHHELD_SENTENCE = 'Tars was not shown what it would write, so it cannot be allowed here: decline it, or answer in its terminal.';

/** Under a withheld call (`B · Home, a call withheld`): why it was withheld, then why there is only Decline. */
export function withheldLines(ask: { withheld?: true; withheldWhy?: string }): string[] {
  return ask.withheld ? [ask.withheldWhy || 'content withheld', WITHHELD_SENTENCE] : [];
}
