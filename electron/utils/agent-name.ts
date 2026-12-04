/**
 * An agent's name is one line. Tars writes it in lines others read: permissions.log, the line that says who a message
 * is from, the window. A control character (a line feed, a carriage return, a tab, DEL, a C1 control) or a line or
 * paragraph separator would start another line, or show as nothing; and it holds no task id (", task t-"), which Tars
 * types after it in the line that says who a message is from. Refused wherever an agent is named: update_agent
 * and the window's agent:update (core/agent-update.ts), create_agent (POST /api/agents) and the window's agent:create
 * (handlers/ipc-handlers.ts). A chat's runner is named after its orchestrator and the chat's title, which
 * services/chats.ts keeps to one line (titleOf).
 */

const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** The task id Tars types after the name in that line (core/task-requests.ts): a name holding one would read as Tars's. */
const TASK_ID = /,\s*task\s+t-/i;

/** Why the name cannot be an agent's, or null when it can. */
export function nameProblem(name: string): string | null {
  if (NOT_ONE_LINE.test(name)) return "an agent's name is one line, with no line break, tab or other control character in it";
  if (TASK_ID.test(name)) return 'an agent\'s name cannot contain ", task t-": Tars types the task id after the name in the line that says who a message is from';
  return null;
}
