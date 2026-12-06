/** Long enough for a command line or a question, short enough for one line of a card. */
const MAX_TEXT = 200;

/**
 * A text an agent chose (a command, a path, a question), made fit to show in
 * one line: controls become spaces, every default-ignorable code point goes
 * (Unicode's own class: the direction overrides and marks, the zero-width
 * characters, soft hyphens, variation selectors, tag characters...), runs of
 * space become one, and it is cut at `max` characters. A U+202E in a command
 * would otherwise turn the sentence around it on screen, which is how the
 * notice "a message waits" was once made to say the opposite of what it meant.
 *
 * In a module of its own, with nothing to import, so what only needs this
 * (services/event-reports.ts) does not load the terminals with it.
 */
export function oneLine(text: string, max = MAX_TEXT): string {
  const flat = text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
