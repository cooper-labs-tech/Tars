import type { AgentStatus } from '../types';
import { getProvider, isValidProvider } from '../providers';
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
 * The titles say "permission" and "waiting", which tell the two apart; the
 * sound is the caller's `waiting` kind (utils/index.ts), never read off them.
 */
export function waitingNotification(
  agent: Pick<AgentStatus, 'name' | 'provider'>,
  type: 'permission_prompt' | 'idle_prompt',
  cliMessage: unknown,
): { title: string; body: string } {
  const { called, who } = notifiedName(agent);
  if (type === 'idle_prompt') return { title: `${called} is waiting`, body: `${who} is waiting for you` };
  const tool = toolOf(cliMessage);
  return { title: `${called} needs permission`, body: tool ? `${who} asks permission to use ${tool}` : `${who} needs your permission to go on` };
}

/**
 * How a desktop notification calls an agent, here and in core/agent-manager.ts's
 * status notices: its name on one line (oneLine: no control, no bidi mark),
 * else its provider's name, else "An agent". An agent whose record names no
 * provider the registry knows is given none. `who` adds the provider to the
 * name when both are known, for a notification's body.
 */
export function notifiedName(agent: Pick<AgentStatus, 'name' | 'provider'>): { called: string; who: string } {
  const name = oneLine(typeof agent.name === 'string' ? agent.name : '');
  const provider = agent.provider && isValidProvider(agent.provider) ? getProvider(agent.provider).displayName : '';
  const called = name || provider || 'An agent';
  return { called, who: name && provider ? `${name}, on ${provider},` : called };
}

/** The tool a permission prompt ends on ("... permission to use Bash"), when it is a tool's name and nothing more. */
function toolOf(message: unknown): string | undefined {
  if (typeof message !== 'string') return undefined;
  return /\bpermission to use ([A-Za-z0-9_.:-]{1,80})$/.exec(message.trim())?.[1];
}
