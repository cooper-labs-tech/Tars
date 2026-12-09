// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { BusMessage, BusThread } from '../../src/types/electron';
import type { RoomAgent } from '../../src/hooks/useRoomAgents';
import { RoomHead } from '../../src/components/Chat/RoomHead';
import { roomState, type RoomState } from '../../src/components/Chat/team-view';

/**
 * The room head says out loud only what asks something of the user (board 6 of the design review, `6-la-salle.html`,
 * item 9). Its state was a role="status": every passive change was read out, in every room and in Hermes, an agent
 * ending its turn, the count of agent messages left before the room pauses going down by one. Written before the
 * code, as the ways it can fail:
 * 1. a passive state (relaying and its count, at rest, quiet, Hermes watching) sits in a live region, so it is read
 *    out each time it changes;
 * 2. the move from one passive state to another is announced;
 * 3. the room pausing after its agents' messages without the user, which waits for them, is not announced;
 * 4. an error (a room Tars could not read, Hermes not connected) is not announced;
 * 5. the state is no longer shown, its words moved into a region nobody sees;
 * 6. what is announced is not what the head shows: the word, then its detail;
 * 7. the live region is put in the page only when there is something to say, so its first words are missed (a
 *    screen reader reads a region's changes, not its arrival);
 * 8. roomState does not mark the pause as asking, or marks a passive state as asking;
 * 9. Hermes paused by the user's own click is announced as if it asked something.
 */

const agent = (patch: Partial<RoomAgent>): RoomAgent => ({ id: 'a1', name: 'lead', status: 'idle', ...patch }) as RoomAgent;
const thread = (patch: Partial<BusThread>): BusThread => ({
  id: 't1', roomId: 'r1', anchorMessageId: 'm1', state: 'open', round: 1, agentMessageCount: 0, openedAt: '2026-12-06T00:00:00Z', ...patch,
});
const said = [{ id: 'm1', text: 'go' }] as unknown as BusMessage[];

const RELAYING = roomState([agent({ status: 'running' })], thread({ agentMessageCount: 3 }), said);
const RELAYING_LATER = roomState([agent({ status: 'running' })], thread({ agentMessageCount: 4 }), said);
const AT_REST = roomState([agent({})], null, said);
const PAUSED = roomState([agent({})], thread({ state: 'bounded', agentMessageCount: 10 }), said);
const NOT_READ: RoomState = { tone: 'error', word: 'not read', relaying: false };
const NOT_CONNECTED: RoomState = { tone: 'error', word: 'not connected', detail: 'last answer at 10:42', relaying: false };
const HERMES_PAUSED: RoomState = { tone: 'hollow', word: 'paused', detail: 'no check-ins until you resume', relaying: false };
const HERMES_WATCHING: RoomState = { tone: 'running', word: 'watching', detail: 'checks in every 30 min', relaying: false };

const head = (state: RoomState) => <RoomHead title="tars" path="~/tars" state={state} onStop={() => {}} />;
const region = () => screen.getByRole('status');

describe('the room head announces what asks for the user, and nothing passive', () => {
  it('keeps one live region, empty, for a passive state, and shows the state outside it (1, 5, 7)', () => {
    render(head(RELAYING));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(region().textContent).toBe('');
    const shown = screen.getByText('relaying');
    expect(shown.closest('[role="status"]')).toBeNull();
    expect(screen.getByText('pauses after 7 more agent messages').closest('[role="status"]')).toBeNull();
  });

  it('says nothing as a passive state changes: the count going down, the room coming to rest (2)', () => {
    const { rerender } = render(head(RELAYING));
    rerender(head(RELAYING_LATER));
    expect(region().textContent).toBe('');
    rerender(head(AT_REST));
    expect(region().textContent).toBe('');
    expect(screen.getByText('at rest')).toBeTruthy();
  });

  it('says the pause, word then detail, into the region that was already there (3, 6, 7)', () => {
    const { rerender } = render(head(RELAYING));
    const before = region();
    rerender(head(PAUSED));
    expect(region()).toBe(before);
    expect(region().textContent).toBe('paused, 10 agent messages without you');
    expect(screen.getByText('paused').closest('[role="status"]')).toBeNull();
  });

  it('says an error: a room not read, Hermes not connected with its last answer (4, 6)', () => {
    const { rerender } = render(head(NOT_READ));
    expect(region().textContent).toBe('not read');
    rerender(head(NOT_CONNECTED));
    expect(region().textContent).toBe('not connected, last answer at 10:42');
  });

  it('says nothing of Hermes watching, or paused by the user\'s own click (9)', () => {
    const { rerender } = render(head(HERMES_WATCHING));
    expect(region().textContent).toBe('');
    rerender(head(HERMES_PAUSED));
    expect(region().textContent).toBe('');
  });

  it('roomState marks the pause as asking, and no passive state (8)', () => {
    expect(PAUSED.asks).toBe(true);
    for (const passive of [RELAYING, AT_REST, roomState([agent({})], null, []), roomState([agent({ stopped: true })], null, said), roomState([], null, said)]) {
      expect(passive.asks ?? false).toBe(false);
    }
  });
});
