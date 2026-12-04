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
