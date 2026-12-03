import { createHmac, randomBytes } from 'crypto';
import * as path from 'path';
import type { AgentStatus } from '../../types';
import { redactSecrets } from '../../utils/redact-secrets';
import { hiddenRemoved, reveal, withoutHidden } from '../../utils/reveal';

/**
 * What a paired phone reads of the asks Tars holds and of the questions agents ask the owner, `GET /asks` and
 * `GET /questions` (reports/mobile/PLAN.md § 3.1, PR 3; the Audit's M5, N6 and N23). An agent writes most of it, and
 * the owner decides on it from the phone (PR 4), so every text is cleaned of what does not show, as a phone's own name
 * is (N23), then masked as the window's readers mask a secret, then cut; and the asker is named from Tars's record.
 *
 * - Cleaned before it is masked: a secret split by a character that does not show escapes the mask, and the cleaning
 *   would then join it up again (measured on 03/12).
 * - A name, and a text of one line (the tool, a reason, a rule, a choice), is one line, as a phone's name is. A text
 *   of several lines (the subject, a field, a question, its context) is cleaned line by line and keeps its line ends,
 *   each one the window reads (`linesOf`, src/lib/permission-ask.ts), its indentation and its runs of spaces: run
 *   into one line, a command's second line would read as an argument of its first (the Audit's M1 on 3c). For Bash
 *   the subject is the command itself.
 * - An ask whose subject or fields were cut says so (`cut`): what an answer rests on was not shown whole.
 * - An ask whose subject, a field's name or its value held what the phone does not show as it runs (a character that
 *   does not show, a space a shell reads as part of a word, a line break a shell does not read as one) is marked
 *   `hidden` (S2): an app may refuse it, never allow it, as the window does a withheld one. A field's name is written
 *   out as reveal() writes it, so no two names clean into one; two cut to the same 64 characters keep the first.
 * - What an answer will name is a handle of what was asked, keyed for the run (`askHandle`), never the fingerprint:
 *   with every other field known, the fingerprint checks a guess at the few characters a mask hides of a short secret
 *   (S1).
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

/** A line break as the window reads one (`BREAKS`, src/lib/permission-ask.ts): \r\n, \r, \n, U+0085, U+2028, U+2029. */
const BREAKS = /\r\n|[\n\r\u0085\u{2028}\u{2029}]/u;
/** The three of them a shell reads as part of a line: the phone breaks the line there, as the window does, and says so. */
const NO_BREAK_TO_A_SHELL = /[\u0085\u{2028}\u{2029}]/u;
/** Any space but U+0020 (no-break, thin, ideographic...): a shell reads it as part of a word. */
const OTHER_SPACE = /(?! )\p{Zs}/gu;

/**
 * A text of several lines, cleaned line by line: what does not show removed, any other space made a space, the rest
 * kept as it is, indentation included (N34). `changed`: whether that changed anything but a line end.
 */
function cleanLines(s: string): { text: string; changed: boolean } {
  const raw = s.split(BREAKS);
  const clean = raw.map((l) => hiddenRemoved(l).replace(OTHER_SPACE, ' '));
  return { text: clean.join('\n'), changed: NO_BREAK_TO_A_SHELL.test(s) || clean.some((l, i) => l !== raw[i]) };
}

/** A text an agent may have written: cleaned (on one line, or line by line), then masked, then cut. */
function text(s: string, max: number, lines: boolean): { text: string; cut: boolean; changed: boolean } {
  const clean = lines ? cleanLines(s) : { text: withoutHidden(s), changed: false };
  return { ...cut(redactSecrets(clean.text), max), changed: clean.changed };
}

/** `[U+00A0]`, as reveal() writes a character out. */
const writtenOut = (ch: string) => `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;

/**
 * A field's name: written out as reveal() writes it, its newlines, tabs and other spaces too, never cleaned, so that
 * no two names become one on the phone (S2); then masked and cut.
 */
function fieldName(k: string): { text: string; cut: boolean; changed: boolean } {
  const out = reveal(k).text.replace(/[\n\t]|(?! )\p{Zs}/gu, writtenOut);
  return { ...cut(redactSecrets(out), PHONE_CUTS.key), changed: out !== k };
}

/** This run's key for the handles: a held ask does not outlive the run, and neither does its handle (S1). */
const HANDLE_KEY = randomBytes(32);

/**
 * What a phone names an ask by, and what an answer will name (PR 4): the fingerprint of what was asked, keyed with
 * this run's key, so the same ask has the same handle and another ask another, and no guess at a masked secret can
 * be checked against it.
 */
export const askHandle = (fingerprint: string): string => createHmac('sha256', HANDLE_KEY).update(fingerprint).digest('hex');

/** The same, for the fleet and the threads a phone reads (phone-state.ts). */
export const phoneText = text;

type PermissionAsk = NonNullable<AgentStatus['permissionAsk']>;

/** A question Tars holds, with what an answer must name: the call, and the fingerprint of what was asked (M5), which a phone gets as its handle. */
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
    const subject = text(ask.subject, PHONE_CUTS.subject, true);
    let wasCut = subject.cut;
    let hidden = subject.changed;
    const seen = new Set<string>();
    const entries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(ask.fields)) {
      const key = fieldName(k);
      const value = text(v, PHONE_CUTS.field, true);
      wasCut ||= key.cut || value.cut;
      hidden ||= key.changed || value.changed;
      // Two names cut to the same 64 characters: the first stays, never replaced by the later, and the ask is marked.
      if (seen.has(key.text)) { hidden = true; continue; }
      seen.add(key.text);
      entries.push([key.text, value.text]);
    }
    const until = Date.parse(ask.until);
    return [{
      agent: { id: agent.id, name: name(agent.name || agent.id) },
      project: project(agent.projectPath),
      tool: text(ask.tool, PHONE_CUTS.tool, false).text,
      subject: subject.text,
      fields: Object.fromEntries(entries),
      ...(ask.reason ? { reason: text(ask.reason, PHONE_CUTS.reason, false).text } : {}),
      ...(ask.rule ? { rule: text(ask.rule, PHONE_CUTS.rule, false).text } : {}),
      ...(ask.withheld ? { withheld: true as const, ...(ask.withheldWhy ? { withheldWhy: text(ask.withheldWhy, PHONE_CUTS.why, false).text } : {}) } : {}),
      askedAt: ask.askedAt,
      until: ask.until,
      leftMs: Number.isFinite(until) ? Math.max(0, until - now) : 0,
      toolUseId: held.toolUseId,
      handle: askHandle(held.fingerprint),
      ...(wasCut ? { cut: true as const } : {}),
      ...(hidden ? { hidden: true as const } : {}),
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
