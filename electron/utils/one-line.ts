/** Long enough for a command line or a question, short enough for one line of a card. */
const MAX_TEXT = 200;

/**
 * A text an agent chose (a command, a path, a question), made fit to show in
 * one line: controls become spaces, direction overrides and marks (the Arabic
 * letter mark included) go, and so do zero-width characters, runs of space
 * become one, and it is cut at `max` characters. A U+202E in a command
 * would otherwise turn the sentence around it on screen, which is how the
 * notice "a message waits" was once made to say the opposite of what it meant.
 *
 * In a module of its own, with nothing to import, so what only needs this
 * (services/event-reports.ts) does not load the terminals with it.
 */
export function oneLine(text: string, max = MAX_TEXT): string {
  const flat = text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
