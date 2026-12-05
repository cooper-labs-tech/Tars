import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, settle, deferred } from './hook-runtime';
import { useOwnerInbox } from '../../src/hooks/useOwnerInbox';
import type { OwnerInboxItem } from '../../src/types/electron';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hook-runtime')).hooks,
}));

/**
 * src/hooks/useOwnerInbox.ts: what the inbox page reads of #750's `inbox` channel, written failures first (QA's D2 on
 * #752: /inbox opened directly threw a hydration error).
 *
 * The page is rendered once on the server, where there is no window, and its HTML is then hydrated in the window: the
 * window's first render must be the server's, or React throws the tree away and renders it again. The ways it can fail:
 *  1. the window's first render reads the channel and differs from the server's (the server says it does not know
 *     yet; the window's first render said it had the channel, and the page read "reading" against the server's "none
 *     yet");
 *  2. the server's render, with no window at all, throws or claims a channel;
 *  3. once mounted with the channel, it never reads the list, or says it has no channel;
 *  4. once mounted without the channel (a Tars before it), it still says it does not know, so the page reads forever;
 *  5. a read again at `inbox:changed` that answers before an older one is overwritten by the older (only the last read
 *     lands).
 */

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });

const item = (id: string, at: string): OwnerInboxItem => ({
  id, at, kind: 'report', from: { kind: 'tars' }, text: `Tars: ${id}`,
} as OwnerInboxItem);

/** Every render's result, in order: the first is what hydration compares with the server's HTML. */
function mountRecording() {
  const renders: ReturnType<typeof useOwnerInbox>[] = [];
  const view = mount(() => { const r = useOwnerInbox(); renders.push({ ...r }); return r; });
  return { view, renders };
}

/**
 * The server's render: one render with no window, and no effect, which a server never runs. The runtime runs effects
 * right after the render; with no window, one that reaches for it throws there, after the render was recorded.
 */
function serverRender(): ReturnType<typeof useOwnerInbox> {
  const renders: ReturnType<typeof useOwnerInbox>[] = [];
  try {
    mount(() => { const r = useOwnerInbox(); renders.push({ ...r }); return r; });
  } catch (e) {
    if (!(e instanceof ReferenceError) || renders.length !== 1) throw e;
  }
  expect(renders, 'the server renders once').toHaveLength(1);
  return renders[0];
}

describe('useOwnerInbox', () => {
  it('2. on the server, with no window, it says it does not know yet', () => {
    expect(serverRender()).toEqual({ has: null, items: null, error: null });
  });

  it('1. the window\'s first render is the server\'s, whatever the window holds', async () => {
    const server = { renders: [serverRender()] };
    g.window = { electronAPI: { inbox: { list: vi.fn(async () => [item('a', '2026-12-05T08:00:00.000Z')]), onChanged: () => () => {} } } };
    const withChannel = mountRecording();
    g.window = { electronAPI: {} };
    const withoutChannel = mountRecording();
    await settle();
    expect(withChannel.renders[0]).toEqual(server.renders[0]);
    expect(withoutChannel.renders[0]).toEqual(server.renders[0]);
  });

  it('3. mounted with the channel, it says so and reads the list', async () => {
    const list = vi.fn(async () => [item('a', '2026-12-05T08:00:00.000Z')]);
    g.window = { electronAPI: { inbox: { list, onChanged: () => () => {} } } };
    const { view } = mountRecording();
    await settle();
    expect(list).toHaveBeenCalledTimes(1);
    expect(view.result).toMatchObject({ has: true, error: null });
    expect(view.result.items?.map(i => i.id)).toEqual(['a']);
  });

  it('4. mounted without the channel, it says it has none, and the page stops reading', async () => {
    g.window = { electronAPI: {} };
    const { view } = mountRecording();
    await settle();
    expect(view.result).toEqual({ has: false, items: null, error: null });
  });

  it('5. only the last read lands', async () => {
    const first = deferred<OwnerInboxItem[]>();
    const second = deferred<OwnerInboxItem[]>();
    const answers = [first.promise, second.promise];
    let changed: () => void = () => {};
    g.window = { electronAPI: { inbox: { list: () => answers.shift()!, onChanged: (cb: () => void) => { changed = cb; return () => {}; } } } };
    const { view } = mountRecording();
    changed();
    second.resolve([item('new', '2026-12-05T09:00:00.000Z')]);
    await settle();
    first.resolve([item('old', '2026-12-05T08:00:00.000Z')]);
    await settle();
    expect(view.result.items?.map(i => i.id)).toEqual(['new']);
  });
});
