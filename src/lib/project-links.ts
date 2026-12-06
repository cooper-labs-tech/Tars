/**
 * Links to one project's own views, and how each view reads them on arrival
 * (board 20 of the design review, gap 4): the Workspace on the project's tab,
 * and the Chat page on the project's room. A room's id is `project:<path>`
 * (`projectRoomId` in electron/services/bus-store.ts).
 */
const ROOM_PREFIX = 'project:';

/** The Workspace, on this project's terminals. */
export function terminalsOf(projectPath: string): string {
  return `/?${new URLSearchParams({ project: projectPath })}`;
}

/** The Chat page, on this project's room. */
export function roomOf(projectPath: string): string {
  return `/chat?${new URLSearchParams({ room: `${ROOM_PREFIX}${projectPath}` })}`;
}

/** The address without its ask, once the ask is read: a reload or Back to it does not ask again. */
export function forgetAsk(): void {
  window.history.replaceState(window.history.state, '', window.location.pathname);
}

/** The project a Workspace link asked for, from `location.search`, or none. */
export function askedProject(search: string): string | null {
  return new URLSearchParams(search).get('project') || null;
}

/** The project room a Chat link asked for, from `location.search`, or none. */
export function askedRoom(search: string): string | null {
  const room = new URLSearchParams(search).get('room');
  return room && room.startsWith(ROOM_PREFIX) && room.length > ROOM_PREFIX.length ? room : null;
}
