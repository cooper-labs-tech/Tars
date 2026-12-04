/**
 * An agent's name is one line. Tars writes it in lines others read: permissions.log, the line that says who a message
 * is from, the window. A control character (a line feed, a carriage return, a tab, DEL, a C1 control) or a line or
 * paragraph separator would start another line, or show as nothing. Refused by update_agent and the window's
 * agent:update (core/agent-update.ts), and by create_agent (POST /api/agents).
 */

const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Why the name cannot be an agent's, or null when it can. */
export function nameProblem(name: string): string | null {
  return NOT_ONE_LINE.test(name)
    ? "an agent's name is one line, with no line break, tab or other control character in it"
    : null;
}
