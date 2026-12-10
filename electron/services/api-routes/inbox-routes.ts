import { agents } from '../../core/agent-manager';
import { agentInbox, type InboxEntry } from '../agent-inbox';
import type { RouteApp, RouteRequest } from './types';

/**
 * GET /api/agents/:id/inbox, what the orchestrator server's inbox_read calls (the agent inbox, PR 1;
 * services/agent-inbox.ts): the messages Tars handed this agent, each under the line Tars typed before it.
 *
 * Read by the agent itself, with its own terminal's token, and by nothing else (the Audit's C9): the shared token names
 * nobody, Tars's own pass and a Hermes gateway are no agent, a delegated run's token is not the terminal's, and another
 * agent, a chat's lead or its runner included, reads its own inbox only. A refusal reads the same whatever the id
 * names, so it says nothing of who exists.
 *
 * Reading never erases (the Audit's C6, and its M2 on #713): the agent gets back every message typed into its current
 * session, or into its current terminal when it has no session, and every one not typed yet or dropped, each time it
 * reads; every read is recorded with that session, which the window shows.
 */

const NOT_YOURS = {
  error: "An agent reads its own inbox, with its own terminal's token: this one is not yours to read.",
  code: 'inbox_not_yours',
};

/** What the agent is handed of a message: never its sender rebuilt from the text, always the header Tars typed. */
function shown(e: InboxEntry) {
  return {
    id: e.id, header: e.header, text: e.text, state: e.state, createdAt: e.createdAt,
    ...(e.typedAt ? { typedAt: e.typedAt } : {}),
    ...(e.heldBy ? { heldBy: e.heldBy } : {}),
    ...(e.taskRef ? { taskRef: e.taskRef } : {}),
    ...(e.note ? { note: true } : {}),
    ...(e.cut ? { cut: true } : {}),
    ...(e.launch ? { launch: true } : {}),
    readBefore: e.reads.length > 1,
  };
}

function mayRead(req: RouteRequest, id: string): boolean {
  return !!req.callerAgentId && req.callerAgentId === id && req.callerTerminal === true && !req.internal && !req.hermes;
}

export function registerInboxRoutes(app: RouteApp): void {
  app.get(/^\/api\/agents\/([^/]+)\/inbox$/, (req, sendJson) => {
    const id = req.params.id;
    const agent = agents.get(id);
    if (!mayRead(req, id) || !agent) {
      sendJson(NOT_YOURS, 403);
      return;
    }
    // By its terminal too: a CLI that registers no session has only that (the Audit's M2 on #713).
    const messages = agentInbox().read(id, agent.currentSessionId ?? '', agent.ptyId ?? '').map(shown);
    sendJson({ messages });
  });
}
