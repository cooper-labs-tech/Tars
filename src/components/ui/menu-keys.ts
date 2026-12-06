'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';

const ITEMS = '[role="menuitem"]:not([disabled]):not([aria-disabled="true"])';

/**
 * The keyboard of a menu opened from a control: Chat/AnchoredMenu's since
 * #165, shared with B's own menus (More, a chat's actions and its Snooze
 * until, the chat head's "…"), which said role="menu" and kept none of it
 * (board 1 of the design review, piece 15; the Audit's N3 on #774).
 *
 * Once the menu is on the page it takes the focus, on its first item that can
 * be used, or on itself when it has none. Up and Down go round its items,
 * Home and End reach its ends. Escape closes it, and goes no further: a dialog
 * behind it stays open. Tab closes it and goes on from the control that opened
 * it, as it would have without it. When it closes with the focus inside it, or
 * on the page it left, the focus goes back to that control.
 *
 * `open` is truthy while the menu is shown. A menu that swaps itself for
 * another (Snooze until) passes a new value for the new one, and the focus
 * goes to the new one's first item. Returns the menu's onKeyDown.
 */
export function useMenuKeys({ open, menu, anchor, onClose, role = 'menu' }: {
  open: unknown;
  menu: RefObject<HTMLElement | null>;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** A menu of items, or a popover that only says something: Tab and Escape only. */
  role?: 'menu' | 'dialog';
}): (e: ReactKeyboardEvent) => void {
  // The handlers call the current one: callers pass a new one every render.
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; });

  useEffect(() => {
    if (!open) return;
    const el = menu.current;
    const control = anchor.current;
    if (!el) return;
    (el.querySelector<HTMLElement>(ITEMS) ?? el).focus({ preventScroll: true });
    return () => {
      const active = el.ownerDocument.activeElement;
      if (!active || active === el.ownerDocument.body || el.contains(active)) control?.focus({ preventScroll: true });
    };
  }, [open, menu, anchor]);

  return useCallback((e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close.current();
      return;
    }
    if (e.key === 'Tab') {
      // Not prevented: from the control, Tab goes on to whatever follows it.
      anchor.current?.focus({ preventScroll: true });
      close.current();
      return;
    }
    if (role !== 'menu') return;
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? []);
    const i = items.indexOf(e.target as HTMLElement);
    const to = e.key === 'ArrowDown' ? (i + 1) % items.length
      : e.key === 'ArrowUp' ? (i <= 0 ? items.length - 1 : i - 1)
        : e.key === 'Home' ? 0
          : e.key === 'End' ? items.length - 1
            : -1;
    if (to < 0 || !items.length) return;
    e.preventDefault();
    items[to].focus();
  }, [menu, anchor, role]);
}
