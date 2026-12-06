'use client';

import { useId } from 'react';
import type { MouseEvent, MouseEventHandler } from 'react';

/**
 * The look of a control that cannot act now, as `disabled:` drew it: read from
 * aria-disabled, since the control no longer carries the disabled attribute.
 */
export const UNAVAILABLE = 'aria-disabled:opacity-40 aria-disabled:cursor-not-allowed';

/**
 * A control that cannot act now stays in the Tab order and says so, instead of
 * leaving it: the disabled attribute took 138 controls out of the keyboard's
 * reach, and 114 of them said nothing of why (board 1 of the design review,
 * "La raison d'un bouton grisé"). It takes aria-disabled, and its click is
 * stopped, form submission included. When its caller gives a reason, the
 * reason describes it (aria-describedby, to a hidden element beside it) and is
 * its tooltip unless it has a title of its own. Where the reason shows on the
 * page is the owner's to draw: here it is read, not shown.
 */
export function useUnavailable<E extends HTMLElement>({ disabled, reason, describedBy, title, onClick }: {
  disabled?: boolean;
  reason?: string;
  /** The caller's own aria-describedby, kept first. */
  describedBy?: string;
  title?: string;
  onClick?: MouseEventHandler<E>;
}) {
  const id = useId();
  const reasonId = `${id}-reason`;
  const says = !!disabled && !!reason;
  return {
    props: {
      'aria-disabled': disabled || undefined,
      'aria-describedby': [describedBy, says && reasonId].filter(Boolean).join(' ') || undefined,
      title: title ?? (says ? reason : undefined),
      onClick: disabled ? (e: MouseEvent<E>) => e.preventDefault() : onClick,
    },
    reason: says ? <span id={reasonId} hidden>{reason}</span> : null,
  };
}
