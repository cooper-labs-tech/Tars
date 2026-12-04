/**
 * What the window's inbox (the mobile plan's S12, `Shell · chats · Inbox card`) reads out of an item of #750's
 * `inbox.list()`. The text is what Tars kept of what it sent, split at a line feed only (#750's `ownLines` made every
 * other break a space): in a question, the agent's words quoted ("> ") and Tars's own lines bare. The page shows every
 * part as text; nothing here makes markup. Its ways to fail are listed in __tests__/lib/owner-inbox.test.ts.
 */

export type InboxChoice = { n: number; label: string; line?: string };
export type InboxPart = { type: 'line'; text: string } | { type: 'choices'; choices: InboxChoice[] };

/** The line only Tars writes above a question's choices (compose, electron/services/user-questions.ts). */
const CHOICES = 'Choices:';
/** Tars writes 2 to 4 choices, each "> N. label" or "> N. label: line". */
const MIN_CHOICES = 2;
const MAX_CHOICES = 4;
const CHOICE = /^> (\d+)\. (.*)$/;

/**
 * An item's text as parts: its lines, and for a question, the choices under Tars's own "Choices:" line, numbered from
 * 1 in order, 2 to 4 of them. Anything else stays a line, so every character of the text is in the parts, once, in
 * order. A label holding ": " splits at its first: what follows is shown as its line.
 */
export function inboxParts(kind: string, text: string): InboxPart[] {
  if (text === '') return [];
  const all = text.split('\n');
  const asLines = (from: string[]): InboxPart[] => from.map(t => ({ type: 'line', text: t }));
  if (kind !== 'question') return asLines(all);
  const at = all.indexOf(CHOICES);
  if (at < 0) return asLines(all);
  const choices: InboxChoice[] = [];
  for (let i = at + 1; i < all.length && choices.length < MAX_CHOICES; i++) {
    const m = CHOICE.exec(all[i]);
    if (!m || m[1] !== String(choices.length + 1)) break;
    const split = m[2].indexOf(': ');
    choices.push(split < 0 ? { n: choices.length + 1, label: m[2] } : { n: choices.length + 1, label: m[2].slice(0, split), line: m[2].slice(split + 2) });
  }
  if (choices.length < MIN_CHOICES) return asLines(all);
  return [...asLines(all.slice(0, at)), { type: 'choices', choices }, ...asLines(all.slice(at + 1 + choices.length))];
}

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** When an item was sent: the time of day for today, the day before it otherwise, the year when it is not this one. */
export function inboxWhen(at: string, now: Date = new Date()): string {
  const t = new Date(at);
  if (!at || Number.isNaN(t.getTime())) return at;
  const clock = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  if (t.toDateString() === now.toDateString()) return clock;
  const year = t.getFullYear() === now.getFullYear() ? '' : ` ${t.getFullYear()}`;
  return `${t.getDate()} ${MONTHS[t.getMonth()]}${year} ${clock}`;
}

/** How many items came after the newest one seen; all of them when none was seen. A time that does not parse counts nothing. */
export function unseenCount(items: ReadonlyArray<{ at: string }>, seenAt: string | null): number {
  const seen = seenAt === null ? Number.NaN : Date.parse(seenAt);
  return items.filter(i => {
    const t = Date.parse(i.at);
    return !Number.isNaN(t) && (Number.isNaN(seen) || t > seen);
  }).length;
}
