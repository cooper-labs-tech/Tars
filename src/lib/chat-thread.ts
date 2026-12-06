import type { ChatItem } from '@/types/electron';

/**
 * The words of a chat's page in direction B (`B · Chats, a thread at work` and its states in design/modern-a.pen):
 * a tool call as a step, how long each took, how long an ask has been open, the page's head, and the line under
 * the runner's name. Pure, so __tests__/lib/chat-thread.test.ts holds every way it can fail.
 */

export type StepIcon = 'run' | 'read' | 'edit' | 'search' | 'delegate' | 'other';

/** A file by its own name, whatever the separator its path was written with. */
const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

const FILE_VERBS: Record<string, { icon: StepIcon; verb: string }> = {
  Read: { icon: 'read', verb: 'Read' },
  Edit: { icon: 'edit', verb: 'Edited' },
  MultiEdit: { icon: 'edit', verb: 'Edited' },
  NotebookEdit: { icon: 'edit', verb: 'Edited' },
  Write: { icon: 'edit', verb: 'Wrote' },
};

const AGENT_VERBS: Record<string, string> = {
  delegate_task: 'Delegated to',
  send_message: 'Wrote to',
  start_agent: 'Started',
  stop_agent: 'Stopped',
  wait_for_agent: 'Waited for',
  get_agent: 'Checked on',
  get_agent_output: 'Read the output of',
  remove_agent: 'Removed',
};

/**
 * One tool call of the runner's, as services/chat-transcript.ts writes it, said as a step: `Bash: <command>`,
 * `<file tool> <path>`, `Grep: <pattern>`, `<agent tool> -> <name>`. Anything else is shown as Tars wrote it.
 */
export function stepOf(text: string): { icon: StepIcon; text: string } {
  const run = /^Bash: ([\s\S]+)$/.exec(text);
  if (run) return { icon: 'run', text: `Ran ${run[1]}` };
  const file = /^(\w+) (.+)$/.exec(text);
  if (file && FILE_VERBS[file[1]]) return { icon: FILE_VERBS[file[1]].icon, text: `${FILE_VERBS[file[1]].verb} ${fileName(file[2])}` };
  const search = /^(Grep|Glob): (.+)$/.exec(text);
  if (search) return { icon: 'search', text: `Searched for ${search[2]}` };
  const agent = /^(\w+) -> (.+)$/.exec(text);
  if (agent && AGENT_VERBS[agent[1]]) return { icon: 'delegate', text: `${AGENT_VERBS[agent[1]]} ${agent[2]}` };
  return { icon: 'other', text };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A span as B writes it: 2s, 2m 14s, 1h 05m; nothing for a negative or unknown one. */
export function durationWord(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${pad(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

/** How long a step took: until the next line of the same session. Nothing when that is not known. */
export function stepTime(item: ChatItem, next: ChatItem | undefined): string {
  if (!next || next.sessionId !== item.sessionId || !item.at || !next.at) return '';
  const span = Date.parse(next.at) - Date.parse(item.at);
  return Number.isNaN(span) ? '' : durationWord(span);
}

/** How long an ask has been open: 0:42, 12:05, then 1h 06m. A clock a little ahead reads 0:00. */
export function openFor(askedAt: string | undefined, now: Date): string {
  const at = askedAt ? Date.parse(askedAt) : Number.NaN;
  if (Number.isNaN(at)) return '';
  const seconds = Math.max(0, Math.floor((now.getTime() - at) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${pad(seconds % 60)}`;
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

const projectOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * The page's head. With a runner: its name as the title, the chat's title under it, and its project, CLI, model and
 * branch above. Without one, a chat before its first message: the chat's own title, and nobody working in it.
 */
export function chatHead(
  chat: { title: string; projectPath: string; number: number },
  runner: { name: string; provider?: string; model?: string; branchName?: string } | null,
): { meta: string; title: string; subtitle: string } {
  const project = projectOf(chat.projectPath);
  if (!runner) return { meta: `${project} · chat #${chat.number}`, title: chat.title, subtitle: 'A new chat. Nobody works in it yet.' };
  return {
    meta: [project, runner.provider, runner.model, runner.branchName].filter(Boolean).join(' · '),
    title: runner.name,
    subtitle: chat.title === runner.name ? '' : chat.title,
  };
}

const MODES: Record<string, string> = {
  plan: 'plans, edits nothing',
  normal: 'asks before each tool',
  auto: 'edits allowed',
  bypass: 'every tool allowed',
};

/** The line under the runner's name in the side panel: its model and its permission mode in words. */
export function whoLine(agent: { model?: string; permissionMode?: string }): string {
  return [agent.model, agent.permissionMode && MODES[agent.permissionMode]].filter(Boolean).join(' · ');
}
