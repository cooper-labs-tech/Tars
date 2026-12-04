import { describe, it, expect } from 'vitest';
import { shellPlaceFor } from '../../src/lib/new-shell';

/**
 * Which entry of the new shell's sidebar reads as the current one, for the
 * page shown (src/lib/new-shell.ts). Frames: `Shell · chats · project page`,
 * `Shell · chats · empty`, `Chat · chats · Tars, all projects`. Written before
 * the code. How it can fail:
 * 1. today's room, /chat, lights Chat, whose page is /chats: the two paths
 *    differ by one letter, and "Tars, all projects" is the entry that opens it;
 * 2. the chats page, /chats or a path under it, lights nothing, or lights the
 *    room's entry;
 * 3. a path as the packaged app serves it, with a trailing slash, a query or
 *    a hash (/chat/, /crons?x=1), loses its entry;
 * 4. the Dashboard, at /, lights for every page, every path starting with "/";
 * 5. Schedules, whose page is /crons, lights nothing;
 * 6. a page of More reached by its address (/usage, /settings), or a path no
 *    entry owns, lights a main entry;
 * 7. a path that only starts like an entry's (/chatter, /projectsX) lights it;
 * 8. a project's page, /project (the chat list's PR), lights nothing, where
 *    the frame keeps Projects lit under it. Added before that code.
 *
 * Direction B (JeanBrasse, 2026-12-04), #719's navigation: the pages are six
 * icons at the sidebar's foot, Home, Workspace, Kanban, Schedules, More and
 * Settings (frames `B · …`, design/modern-a.pen). Added before that code:
 * 9.  Home, at /home, lights nothing, or a path that only starts like it
 *     (/homepage) lights it;
 * 10. the terminals grid, at /, keeps the Dashboard's name instead of
 *     Workspace's, the owner's name for it;
 * 11. Projects, which opens from More in B, lights an entry of its own: the
 *     frames light More under /projects and a project's page;
 * 12. Settings, its own icon in B, lights nothing at its address, /settings,
 *     or a path that only starts like it (/settingsX) lights it.
 */

describe('shellPlaceFor', () => {
  it('gives today\'s room to Tars, all projects, never to Chat (1)', () => {
    expect(shellPlaceFor('/chat')).toBe('tars');
  });

  it('gives the chats page and what is under it to Chat (2)', () => {
    expect(shellPlaceFor('/chats')).toBe('chat');
    expect(shellPlaceFor('/chats/42')).toBe('chat');
  });

  it('reads a path with a trailing slash, a query or a hash as its page (3)', () => {
    expect(shellPlaceFor('/chat/')).toBe('tars');
    expect(shellPlaceFor('/chats/')).toBe('chat');
    expect(shellPlaceFor('/crons?x=1')).toBe('schedules');
    expect(shellPlaceFor('/projects#top')).toBe('more');
    expect(shellPlaceFor('/?tab=1')).toBe('workspace');
  });

  it('lights Workspace, the terminals grid, for / alone (4, 10)', () => {
    expect(shellPlaceFor('/')).toBe('workspace');
    expect(shellPlaceFor('')).toBe('workspace');
    expect(shellPlaceFor('/kanban')).toBe('kanban');
    expect(shellPlaceFor('/projects')).toBe('more');
  });

  it('gives /crons to Schedules (5)', () => {
    expect(shellPlaceFor('/crons')).toBe('schedules');
  });

  it('lights no main entry for a page of More or a path no entry owns (6)', () => {
    for (const path of ['/usage', '/agents', '/skills', '/whats-new', '/nowhere']) {
      expect(shellPlaceFor(path)).toBeNull();
    }
  });

  it('gives a project\'s page, /project, to Projects as well (8), which is More since B (11)', () => {
    expect(shellPlaceFor('/project')).toBe('more');
    expect(shellPlaceFor('/project?path=%2Fp%2Ftars')).toBe('more');
    expect(shellPlaceFor('/project/')).toBe('more');
  });

  it('gives /home to Home, and only /home and what is under it (9)', () => {
    expect(shellPlaceFor('/home')).toBe('home');
    expect(shellPlaceFor('/home/')).toBe('home');
    expect(shellPlaceFor('/home?x=1')).toBe('home');
    expect(shellPlaceFor('/homepage')).toBeNull();
  });

  it('gives /settings to Settings, its own icon since B (12)', () => {
    expect(shellPlaceFor('/settings')).toBe('settings');
    expect(shellPlaceFor('/settings/')).toBe('settings');
    expect(shellPlaceFor('/settings?section=system')).toBe('settings');
    expect(shellPlaceFor('/settingsX')).toBeNull();
  });

  it('does not light an entry for a path that only starts like it (7)', () => {
    expect(shellPlaceFor('/chatter')).toBeNull();
    expect(shellPlaceFor('/projectsX')).toBeNull();
    expect(shellPlaceFor('/kanbanboard')).toBeNull();
  });
});
