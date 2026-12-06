import { describe, expect, it } from 'vitest';
import { askedProject, askedRoom, roomOf, terminalsOf } from '@/lib/project-links';

/**
 * The links from a project's page to that project's own views (board 20 of the
 * design review, gap 4): `terminalsOf(path)` opens the Workspace on the
 * project's tab, `roomOf(path)` the Chat page on the project's room, whose id
 * is `project:<path>` (`projectRoomId` in electron/services/bus-store.ts).
 * `askedProject` and `askedRoom` read them back on arrival.
 *
 * How it can fail, written before the code:
 * 1. a link leads to the whole view: `/` or `/chat` with no project in it;
 * 2. a path with a space, `&`, `#`, `?`, `%`, `+` or a non-ASCII letter, or a
 *    Windows path with backslashes and a drive, does not come back whole: the
 *    query string cut it at `&` or `#`, or `+` came back a space;
 * 3. the room asked is not the room's id (`project:` missing or doubled);
 * 4. a page reached without the parameter, or with an empty one, asks for a
 *    project or a room anyway (the empty string instead of none);
 * 5. a room that is not a project's (`global`, or anything else) is taken as
 *    one: the link only ever opens a project's room.
 */

const paths = [
  '/Users/ada/projects/harbor',
  '/Users/ada/my projects/R&D #2?',
  '/Users/ada/100% done+more',
  '/Users/ada/projets/équipe',
  'C:\\Users\\ada\\projects\\harbor',
];

const searchOf = (href: string) => href.slice(href.indexOf('?'));

describe('project links', () => {
  it('1: each leads to its view, with the project in it', () => {
    expect(terminalsOf('/p/harbor').startsWith('/?')).toBe(true);
    expect(roomOf('/p/harbor').startsWith('/chat?')).toBe(true);
  });

  it('2: every path comes back whole', () => {
    for (const p of paths) {
      expect(askedProject(searchOf(terminalsOf(p)))).toBe(p);
      expect(askedRoom(searchOf(roomOf(p)))).toBe(`project:${p}`);
    }
  });

  it('3: the room asked is the room id, once prefixed', () => {
    expect(askedRoom(searchOf(roomOf('/p/harbor')))).toBe('project:/p/harbor');
  });

  it('4: no parameter, or an empty one, asks for nothing', () => {
    expect(askedProject('')).toBeNull();
    expect(askedProject('?project=')).toBeNull();
    expect(askedProject('?chat=3')).toBeNull();
    expect(askedRoom('')).toBeNull();
    expect(askedRoom('?room=')).toBeNull();
  });

  it('5: only a project room is asked for', () => {
    expect(askedRoom('?room=global')).toBeNull();
    expect(askedRoom('?room=somewhere')).toBeNull();
    expect(askedRoom('?room=project%3A')).toBeNull();
  });
});
