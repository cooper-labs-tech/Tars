import type * as pty from 'node-pty';
import { headerOf, type MessageSender, type MessageTrack, type WriteOrigin } from '../core/pty-manager';
import type { AgentInbox } from './agent-inbox';

/**
 * The agent inbox's recorder (services/agent-inbox.ts), set on writeProgrammaticInput by main.ts: each message with a
 * sender, as it is handed to an agent's terminal, becomes an inbox entry under the header Tars types before it, and
 * follows the message to its end. What it reads of the agent comes through `deps` (its session, whether a dialog
 * holds it), so pty-manager stays without the fleet.
 */
export interface RecorderDeps {
  /** The agent's current session, the one a typed message goes into. */
  sessionOf: (agentId: string) => string | undefined;
  /** Whether a dialog holds the agent's terminal (core/agent-launch.ts dialogShown). */
  dialogOn: (agentId: string, ptyProcess: pty.IPty) => boolean;
}

export function inboxRecorder(inbox: AgentInbox, deps: RecorderDeps) {
  return (origin: WriteOrigin & { sender: MessageSender }, data: string, ptyProcess: pty.IPty): MessageTrack => {
    const id = inbox.add(origin.agentId, {
      sender: origin.sender,
      header: headerOf(origin.sender, origin.taskRef, origin.mark),
      text: data,
      ...(origin.taskRef ? { taskRef: origin.taskRef } : {}),
      ...(origin.note ? { note: true } : {}),
    });
    return {
      written: () => inbox.typed(id, deps.sessionOf(origin.agentId)),
      held: () => inbox.held(id, deps.dialogOn(origin.agentId, ptyProcess) ? 'dialog' : 'field'),
      dropped: () => inbox.ended(id, 'dropped'),
      withdrawn: () => inbox.ended(id, 'withdrawn'),
      refused: () => inbox.ended(id, 'refused'),
    };
  };
}
