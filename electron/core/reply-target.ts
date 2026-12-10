import { hasOrchestratorPowers } from './agent-role';

/**
 * Who a message reaches when an agent names whoever asked it rather than an id
 * (ORCHESTRATOR-PER-CHAT.md v2.2, 4.3 "Replies"; the Audit's R5; PR D of 2.0.0).
 *
 * With several chats, whoever asked a worker for its current task may be a
 * chat's runner rather than the project's orchestrator. A worker that writes
 * to "requester", to "orchestrator" or to the orchestrator's name means
 * whoever asked it; an explicit id always means that id, the persistent
 * orchestrator's included: Tars never second-guesses an id. Read by /dispatch
 * and /message, which say where the message went.
 *
 * - **"requester"** is the agent the caller's current task came from
 *   (`requestedBy`, recorded by Tars from that agent's own token when it handed
 *   the task over), in whatever project it works: an orchestrator of another
 *   project hands work across projects with allowCrossProject, and its answer
 *   goes back to it (2.0.7: it went to the caller's own project's orchestrator,
 *   the caller itself when it was that orchestrator, Kotsna's report). With no
 *   agent behind the current task (the user typed it, or Tars handed it: a bot,
 *   the relay, the window, a notice), a worker's "requester" is its project's
 *   orchestrator, and an orchestrator's is nobody (`self`).
 * - **"orchestrator" and the orchestrator's name** stay in the caller's project:
 *   the agent that asked when it has the orchestrator's powers there (a chat's
 *   runner), else the project's own orchestrator.
 * - **Never the caller itself:** a word that would resolve to the caller answers
 *   `self`, which the routes refuse with a sentence saying there is nobody to
 *   send it to, rather than typing the message into the caller's own terminal.
 */

export interface ReplyAgent {
  id: string;
  name?: string;
  projectPath: string;
  role?: string;
  kind?: string;
  requestedBy?: { agentId: string };
}

export type ReplyTarget = { agentId: string; how: 'id' | 'requester' | 'orchestrator' | 'self' };

/** The agent `raw` names for `callerId`, or null when it names none (the route then answers as before). */
export function replyTargetOf(raw: string, callerId: string | undefined, fleet: ReadonlyMap<string, ReplyAgent>): ReplyTarget | null {
  if (fleet.has(raw)) return { agentId: raw, how: 'id' };
  const caller = callerId ? fleet.get(callerId) : undefined;
  if (!caller) return null;
  const said = raw.trim().toLowerCase();
  if (!said) return null;
  // The project's own orchestrator: never a chat's runner, never another project's.
  const lead = [...fleet.values()].find((a) => a.role === 'orchestrator' && a.kind !== 'chat' && a.projectPath === caller.projectPath);
  const toRequester = said === 'requester';
  const toOrchestrator = said === 'orchestrator' || (!!lead?.name && lead.name.trim().toLowerCase() === said);
  if (!toRequester && !toOrchestrator) return null;
  const askerId = caller.requestedBy?.agentId;
  const asker = askerId && askerId !== caller.id ? fleet.get(askerId) : undefined;
  if (asker && (toRequester || (asker.projectPath === caller.projectPath && hasOrchestratorPowers(asker)))) {
    return { agentId: asker.id, how: 'requester' };
  }
  if (!lead) return null;
  return lead.id === caller.id ? { agentId: caller.id, how: 'self' } : { agentId: lead.id, how: 'orchestrator' };
}
