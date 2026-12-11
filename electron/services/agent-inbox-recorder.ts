import type * as pty from 'node-pty';
import { headerOf, quoteSenderLookAlikes, type MessageSender, type MessageTrack, type WriteOrigin } from '../core/pty-manager';
import type { AgentInbox } from './agent-inbox';

/**
 * The agent inbox's recorder (services/agent-inbox.ts), set on writeProgrammaticInput by main.ts: each message with a
 * sender, as it is handed to an agent's terminal, becomes an inbox entry under the header Tars types before it, and
 * follows the message to its end. What it reads of the agent comes through `deps` (its session, its terminal, whether
 * a dialog holds it), so pty-manager stays without the fleet.
 *
 * The body is kept as the terminal gets it: writeBody quotes a body line shaped as a sender line before it types it, and
 * the inbox keeps that, so inbox_read never hands the model a sender line the terminal had quoted (the Audit's M3 on
 * #713).
 */
export interface RecorderDeps {
  /** The agent's current session, the one a typed message goes into. */
  sessionOf: (agentId: string) => string | undefined;
  /**
   * The agent's terminal, if it is the one written to: what finds a message again for a CLI that registers no session
   * (the Audit's M2 on #713).
   */
  terminalOf: (agentId: string, ptyProcess: pty.IPty) => string | undefined;
  /** Whether a dialog holds the agent's terminal (core/agent-launch.ts dialogShown). */
  dialogOn: (agentId: string, ptyProcess: pty.IPty) => boolean;
}

export function inboxRecorder(inbox: AgentInbox, deps: RecorderDeps) {
  return (origin: WriteOrigin & { sender: MessageSender }, data: string, ptyProcess: pty.IPty): MessageTrack => {
    const id = inbox.add(origin.agentId, {
      sender: origin.sender,
      header: headerOf(origin.sender, origin.taskRef, origin.mark),
      text: quoteSenderLookAlikes(data),
      ...(origin.taskRef ? { taskRef: origin.taskRef } : {}),
      ...(origin.note ? { note: true } : {}),
    });
    return {
      written: () => inbox.typed(id, deps.sessionOf(origin.agentId), deps.terminalOf(origin.agentId, ptyProcess)),
      held: () => inbox.held(id, deps.dialogOn(origin.agentId, ptyProcess) ? 'dialog' : 'field'),
      dropped: () => inbox.ended(id, 'dropped'),
      withdrawn: () => inbox.ended(id, 'withdrawn'),
      refused: () => inbox.ended(id, 'refused'),
    };
  };
}

/**
 * A message that starts or wakes a session: the API's start on a message (an asleep or stopped agent messaged), a
 * bot's start, a chat runner's launch. It is the launch's prompt, never typed through writeProgrammaticInput, so it is
 * recorded here, where each launch hands it over: under its sender's line, quoted as the prompt has it (launchPrompt,
 * withSenderLine), typed into the terminal the session starts in, before that session registers, and marked as the
 * session's prompt (the Audit's M1 on #713). Never stops the launch: a failure is said and the launch goes on.
 */
export function recordLaunched(
  inbox: AgentInbox,
  agentId: string,
  terminal: string | undefined,
  m: { sender: MessageSender; text: string; taskRef?: string },
): void {
  try {
    const id = inbox.add(agentId, {
      sender: m.sender,
      header: headerOf(m.sender),
      text: quoteSenderLookAlikes(m.text),
      ...(m.taskRef ? { taskRef: m.taskRef } : {}),
      launch: true,
    });
    inbox.typed(id, undefined, terminal);
  } catch (err) {
    console.error(`[agent-inbox] the message ${agentId}'s session started on could not be recorded:`, err);
  }
}
