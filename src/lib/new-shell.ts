/**
 * The shell (plan 2.0.0), the only one since 2.1.0. Frames: `Shell · chats · empty`, `· project page`,
 * `· More open`, `· Settings card` (tars-redesign.pen) and `Chat · chats ·
 * Tars, all projects` (chat-redesign-a.pen). Since direction B (JeanBrasse,
 * 2026-12-04), #719's navigation: the pages are six icons at the sidebar's
 * foot, Home, Workspace, Kanban, Schedules, More and Settings (frames `B · …`,
 * design/modern-a.pen), and Projects opens from More.
 */

/** The sidebar's entries that open a page in the main column: the Tars chat, the chats page, and the icons at its foot. */
export type ShellPlace = 'tars' | 'chat' | 'home' | 'workspace' | 'kanban' | 'schedules' | 'more' | 'settings';

/** Each entry and the path it owns, along with what is under it. */
const OWNERS: Array<[ShellPlace, string]> = [
  ['tars', '/chat'],
  ['chat', '/chats'],
  ['home', '/home'],
  // Projects and a project's page open from More, which they light (`B · Projects`).
  ['more', '/projects'],
  ['more', '/project'],
  ['kanban', '/kanban'],
  ['schedules', '/crons'],
  // Settings has its own icon; it opens as a card, and lights at its address too.
  ['settings', '/settings'],
];

/**
 * Which entry reads as the page on screen.
 *
 * Today's room is /chat and the chats page /chats, one letter apart, so an
 * entry owns its path and what is under it, never a path that only starts like
 * it. Workspace, the terminals grid, is /, a prefix of every path: it owns / alone. A query, a
 * hash, a trailing slash and the packaged app's index.html are not part of the
 * page. The pages of More, and anything else, light no entry.
 */
export function shellPlaceFor(raw: string): ShellPlace | null {
  const path = raw
    .replace(/[?#].*$/, '')
    .replace(/\/index\.html$/i, '/')
    .replace(/\/+$/, '') || '/';
  if (path === '/') return 'workspace';
  for (const [place, owner] of OWNERS) {
    if (path === owner || path.startsWith(`${owner}/`)) return place;
  }
  return null;
}

/**
 * What the Settings icon says, and whether it is in its box. Settings opens as a
 * card, a dialog: the icon is expanded while that card is open, and only then.
 * At its address, /settings, with no card, it is the page on screen instead.
 */
export function settingsButtonAria(place: ShellPlace | null, openPage: string | null): { expanded: boolean; current: 'page' | undefined; lit: boolean } {
  const expanded = openPage === 'settings';
  const atItsPage = place === 'settings' && openPage === null;
  return { expanded, current: atItsPage ? 'page' : undefined, lit: expanded || atItsPage };
}

/**
 * Whether "/" goes to the chats' search, as the field's hint says: not while the
 * person types somewhere (a field, an editable element, a terminal), not with a
 * modifier, and not while a card covers the app, whose search sits behind it.
 */
export function slashGoesToSearch(
  event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  target: { tagName: string; isContentEditable: boolean; inTerminal: boolean } | null,
  cardOpen: boolean,
): boolean {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || cardOpen) return false;
  if (!target) return true;
  return !(target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.inTerminal);
}
