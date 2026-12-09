// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { useRef, useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatView } from '../../src/types/electron';
import { useMenuKeys } from '../../src/components/ui';

/**
 * B's menus keep the keyboard they claim (board 1 of the design review, piece
 * 15, Bloque; the Audit's N3 on #774): the More menu, a chat's actions and its
 * Snooze until, and the head's "…" said role="menu" and took no focus, and the
 * arrows did nothing. Chat/AnchoredMenu.tsx already did all of it; its keys
 * are one hook now, which the four menus and AnchoredMenu share. Written
 * before the code, as the ways it can fail:
 * 1. opening a menu leaves the focus on the button that opened it;
 * 2. Down and Up do not move between the items, or stop at the ends instead of
 *    going round; Home and End do not reach the ends;
 * 3. an item that cannot be used is stepped onto;
 * 4. Escape closes the menu and drops the focus on the page;
 * 5. a pick closes the menu and drops the focus on the page;
 * 6. Tab leaves the menu open, or sends the focus to the top of the page
 *    rather than on from the button;
 * 7. Escape in a menu also reaches what is behind it (a dialog that listens
 *    to the window closes with it);
 * 8. a menu that swaps itself for another (Snooze until) loses the focus;
 * 9. the chat list's and the chat head's menus do not use it.
 */

function Harness({ onWindowEscape = () => {} }: { onWindowEscape?: () => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const onKeyDown = useMenuKeys({ open, menu, anchor, onClose: () => setOpen(false) });
  return (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen(o => !o)}>More</button>
      {open && (
        <div ref={menu} role="menu" aria-label="More" onKeyDown={onKeyDown}>
          <button type="button" role="menuitem" onClick={() => setOpen(false)}>Projects</button>
          <button type="button" role="menuitem" disabled>Agents</button>
          <button type="button" role="menuitem">Usage</button>
          <button type="button" role="menuitem">Logs</button>
        </div>
      )}
      <button type="button" onKeyDown={() => {}} onClick={onWindowEscape}>After</button>
    </>
  );
}

const focused = () => document.activeElement?.textContent;

describe('useMenuKeys', () => {
  it('takes the focus to the first item on open (1)', async () => {
    render(<Harness />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'More' }));
    expect(focused()).toBe('Projects');
  });

  it('goes round with Down and Up, jumps with Home and End, and steps over an unusable item (2, 3)', async () => {
    render(<Harness />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.keyboard('{ArrowDown}');
    expect(focused()).toBe('Usage');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(focused()).toBe('Projects');
    await user.keyboard('{ArrowUp}');
    expect(focused()).toBe('Logs');
    await user.keyboard('{Home}');
    expect(focused()).toBe('Projects');
    await user.keyboard('{End}');
    expect(focused()).toBe('Logs');
  });

  it('gives the focus back to its button on Escape and on a pick (4, 5)', async () => {
    render(<Harness />);
    const user = userEvent.setup();
    const more = screen.getByRole('button', { name: 'More' });
    await user.click(more);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
    await user.click(more);
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it('closes on Tab and goes on from its button (6)', async () => {
    render(<Harness />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.tab();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(focused()).toBe('After');
  });

  it('keeps its Escape to itself (7)', async () => {
    const behind = vi.fn();
    const onWindow = (e: KeyboardEvent) => { if (e.key === 'Escape') behind(); };
    window.addEventListener('keydown', onWindow);
    try {
      render(<Harness />);
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'More' }));
      await user.keyboard('{Escape}');
      expect(behind).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindow);
    }
  });
});

// The chat list and the chat head, with the store and the fleet stood in for.
const chats = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('../../src/hooks/useChats', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/hooks/useChats')>()),
  useChats: () => ({ chats: chats.list, problem: null, at: Date.parse('2026-12-06T10:00:00Z'), limit: null }),
  changeChat: vi.fn(async () => ({})),
}));
vi.mock('../../src/hooks/useElectron', () => ({ useElectronAgents: () => ({ agents: [] }) }));
vi.mock('../../src/components/AgentWorld/AgentTerminalDialog', () => ({ default: () => null }));

function chat(over: Partial<ChatView> = {}): ChatView {
  return {
    id: 'c1', projectPath: '/Users/someone/atlas-api', number: 3, title: 'Release notes', titleSource: 'user',
    runnerId: null, sessionIds: [], pinned: false, snoozedUntil: null, settledAt: null, inbox: false,
    createdAt: '2026-12-06T09:00:00Z', updatedAt: '2026-12-06T09:00:00Z', lastActivityAt: '2026-12-06T09:30:00Z',
    runner: null, ...over,
  };
}

describe("B's menus (9)", () => {
  // Imported once, before the cases, so the import does not count against a case's 5 s: ChatPage's timed out
  // once under load inside its case (the Audit's N1 on #792). After the mocks above, which vi.mock hoists anyway.
  let ChatList: typeof import('../../src/components/NewShell/ChatList').ChatList;
  let HeadMenu: typeof import('../../src/components/NewShell/ChatPage').HeadMenu;
  beforeAll(async () => {
    ({ ChatList } = await import('../../src/components/NewShell/ChatList'));
    ({ HeadMenu } = await import('../../src/components/NewShell/ChatPage'));
  }, 60_000);

  it("a chat's actions: focus in, the arrows, Snooze until swapped in with the focus, Escape back to the dots (1, 2, 4, 8)", async () => {
    chats.list = [chat()];
    render(<ChatList query="" selectedId={null} tarsCurrent={false} />);
    const user = userEvent.setup();
    const dots = screen.getByRole('button', { name: 'Actions for Release notes' });
    await user.click(dots);
    expect(focused()).toBe('Pin');
    await user.keyboard('{ArrowDown}');
    expect(focused()).toBe('Rename');
    await user.keyboard('{End}');
    expect(focused()).toBe('Delete');
    await user.keyboard('{Home}{ArrowDown}{ArrowDown}');
    expect(focused()).toBe('Snooze');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu', { name: 'Snooze until' })).toBeTruthy();
    expect(focused()).toBe('For an hour');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(dots);
  });

  it("the head's …: focus in, the arrows reach the link, Tab goes on from the button (1, 2, 6)", async () => {
    render(<><HeadMenu chat={chat()} /><button type="button">After</button></>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More for Release notes' }));
    expect(focused()).toBe('Pin');
    await user.keyboard('{ArrowUp}');
    expect(focused()).toBe('Open the room');
    await user.tab();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(focused()).toBe('After');
  });
});
