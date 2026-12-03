import * as path from 'path';
import type { AgentStatus } from '../../types';
import { redactSecrets } from '../../utils/redact-secrets';
import { withoutHidden } from '../../utils/reveal';

/**
 * What a paired phone reads of the asks Tars holds and of the questions agents ask the owner, `GET /asks` and
 * `GET /questions` (reports/mobile/PLAN.md § 3.1, PR 3; the Audit's M5, N6 and N23). An agent writes most of it, and
 * the owner decides on it from the phone (PR 4), so every text is cleaned of what does not show, as a phone's own name
 * is (N23), then masked as the window's readers mask a secret, then cut; and the asker is named from Tars's record.
 *
 * - Cleaned before it is masked: a secret split by a character that does not show escapes the mask, and the cleaning
 *   would then join it up again (measured on 03/12).
 * - A name, and a text of one line (the tool, the subject, a reason, a rule, a choice), is one line, as a phone's name
 *   is. A text of several lines (a field, a question, its context) is cleaned line by line and keeps its line ends:
 *   run into one line, a command's second line would read as an argument of its first.
 * - An ask whose fields were cut says so (`cut`): what an answer rests on was not shown whole.
 */

export const PHONE_CUTS = {
  name: 64, tool: 64, key: 64, subject: 500, field: 2_000, reason: 500, rule: 200, why: 500,
  question: 2_000, context: 4_000, label: 60, line: 200,
} as const;

const ELLIPSIS = '…';

function cut(text: string, max: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  return chars.length <= max ? { text, cut: false } : { text: `${chars.slice(0, max - 1).join('')}${ELLIPSIS}`, cut: true };
}

/** A name from Tars's record: cleaned and cut as a phone's name is. */
const name = (s: string) => cut(withoutHidden(s), PHONE_CUTS.name).text;

/** A text an agent may have written: cleaned (on one line, or line by line), then masked, then cut. */
function text(s: string, max: number, lines: boolean): { text: string; cut: boolean } {
  const clean = lines ? s.replace(/\r\n?/g, '\n').split('\n').map(withoutHidden).join('\n') : withoutHidden(s);
  return cut(redactSecrets(clean), max);
}

/** The same, for the fleet and the threads a phone reads (phone-state.ts). */
export const phoneText = text;

type PermissionAsk = NonNullable<AgentStatus['permissionAsk']>;

/** A question Tars holds, with what an answer must name: the call, and the fingerprint of what was asked (M5). */
export interface AskRow {
  agent: (Pick<AgentStatus, 'id' | 'name' | 'projectPath'> & { permissionAsk?: PermissionAsk }) | undefined;
  held: { agentId: string; toolUseId: string; fingerprint: string };
}

/** A question an agent asked the owner, as user-questions.ts records it. */
export interface QuestionRow {
  id: string;
  agentId: string;
  agentName: string;
  projectPath: string;
  question: string;
  context?: string;
  options?: Array<{ label: string; line?: string }>;
  askedAt: number;
  expiresAt: number;
  state: 'open' | 'answered' | 'expired';
  chat?: { id: string; tag: string };
}

const project = (projectPath: string) => name(path.basename(projectPath) || projectPath);

export function asksForPhone(rows: AskRow[], now: number) {
  const asks = rows.flatMap(({ agent, held }) => {
    const ask = agent?.permissionAsk;
    if (!agent || !ask) return [];
    let wasCut = false;
    const fields = Object.fromEntries(Object.entries(ask.fields).map(([k, v]) => {
      const value = text(v, PHONE_CUTS.field, true);
      wasCut ||= value.cut;
      return [text(k, PHONE_CUTS.key, false).text, value.text];
    }));
    const until = Date.parse(ask.until);
    return [{
      agent: { id: agent.id, name: name(agent.name || agent.id) },
      project: project(agent.projectPath),
      tool: text(ask.tool, PHONE_CUTS.tool, false).text,
      subject: text(ask.subject, PHONE_CUTS.subject, false).text,
      fields,
      ...(ask.reason ? { reason: text(ask.reason, PHONE_CUTS.reason, false).text } : {}),
      ...(ask.rule ? { rule: text(ask.rule, PHONE_CUTS.rule, false).text } : {}),
      ...(ask.withheld ? { withheld: true as const, ...(ask.withheldWhy ? { withheldWhy: text(ask.withheldWhy, PHONE_CUTS.why, false).text } : {}) } : {}),
      askedAt: ask.askedAt,
      until: ask.until,
      leftMs: Number.isFinite(until) ? Math.max(0, until - now) : 0,
      toolUseId: held.toolUseId,
      fingerprint: held.fingerprint,
      ...(wasCut ? { cut: true as const } : {}),
    }];
  });
  return asks.sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt));
}

export function questionsForPhone(list: QuestionRow[], now: number) {
  return list
    .filter((q) => q.state === 'open' && q.expiresAt > now)
    .sort((a, b) => a.askedAt - b.askedAt)
    .map((q) => {
      const question = text(q.question, PHONE_CUTS.question, true);
      const context = q.context ? text(q.context, PHONE_CUTS.context, true) : undefined;
      let wasCut = question.cut || !!context?.cut;
      const options = q.options?.map((o, index) => {
        const label = text(o.label, PHONE_CUTS.label, false);
        const line = o.line ? text(o.line, PHONE_CUTS.line, false) : undefined;
        wasCut ||= label.cut || !!line?.cut;
        return { index, label: label.text, ...(line ? { line: line.text } : {}) };
      });
      return {
        id: q.id,
        agent: { id: q.agentId, name: name(q.agentName || q.agentId) },
        project: project(q.projectPath),
        ...(q.chat ? { chat: name(q.chat.tag) } : {}),
        question: question.text,
        ...(context ? { context: context.text } : {}),
        ...(options?.length ? { options } : {}),
        askedAt: new Date(q.askedAt).toISOString(),
        expiresAt: new Date(q.expiresAt).toISOString(),
        leftMs: q.expiresAt - now,
        ...(wasCut ? { cut: true as const } : {}),
      };
    });
}
