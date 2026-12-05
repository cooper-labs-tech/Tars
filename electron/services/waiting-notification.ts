import type { AgentStatus } from '../types';
import { getProvider } from '../providers';
import { oneLine } from '../utils/waiting-on';

/**
 * The desktop notification of an agent's permission prompt or idle prompt,
 * said from Tars's own record: the agent's name and the provider it runs on.
 *
 * Never the CLI's own sentence. Claude Code says "Claude needs your permission
 * to use Bash" and "Claude is waiting for your input" whoever runs it, and
 * every API-key provider runs the claude binary: a DeepSeek agent was
 * announced as Claude. Of that sentence only the tool's name is kept, and only
 * when it is nothing but a name.
 *
 * The titles keep "permission" and "waiting": utils/index.ts chooses the
 * notification's sound by them.
 */
export function waitingNotification(
  agent: Pick<AgentStatus, 'id' | 'name' | 'provider'>,
  type: 'permission_prompt' | 'idle_prompt',
  cliMessage: unknown,
): { title: string; body: string } {
  const name = notifiedName(agent);
  const who = `${name}, on ${getProvider(agent.provider).displayName},`;
  if (type === 'idle_prompt') return { title: `${name} is waiting`, body: `${who} is waiting for your answer` };
  const tool = toolOf(cliMessage);
  return { title: `${name} needs permission`, body: tool ? `${who} asks permission to use ${tool}` : `${who} asks your permission to continue` };
}

/** The agent's name made one line, as the permission log writes it; its id's head when nothing is left of it. */
function notifiedName(agent: Pick<AgentStatus, 'id' | 'name'>): string {
  return oneLine(typeof agent.name === 'string' ? agent.name : '') || `Agent ${agent.id.slice(0, 6)}`;
}

/** The tool a permission prompt ends on ("... permission to use Bash"), when it is a tool's name and nothing more. */
function toolOf(message: unknown): string | undefined {
  if (typeof message !== 'string') return undefined;
  return /\bpermission to use ([A-Za-z0-9_.:-]{1,80})$/.exec(message.trim())?.[1];
}
