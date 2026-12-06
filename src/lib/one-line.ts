import { flat } from '@/lib/stop-line';

/** Long enough to tell one name from another, short enough that the question around it stays in view. */
const MAX_NAME = 80;

/**
 * A name someone else wrote, made fit for one line of a question: a Hermes
 * task's title or a schedule's name (whoever writes to the gateway wrote it),
 * an agent's or a template's. The same rule as main's oneLine
 * (electron/utils/waiting-on.ts): what breaks a line, hides text or turns its
 * direction around becomes a space (`flat`), runs of space become one, and a
 * long name is cut at `max` code points with an ellipsis. Put raw into a
 * confirm, a title holding two newlines wrote a paragraph of its own after
 * the quote, and the question's own end dangled below it.
 */
export function oneLine(text: string | undefined, max = MAX_NAME): string {
  const points = [...flat(text)];
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : points.join('');
}
