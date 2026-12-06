'use client';

import { forwardRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { UNAVAILABLE, useUnavailable } from './unavailable';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg' | 'icon';

// Every variant carries a border, transparent where it should not show. The
// filled ones used to have none, so a primary rendered 2px shorter than the
// secondary next to it and no two buttons in a row shared an edge.
// In this codebase `--accent` is the brand orange, not shadcn's subtle hover
// surface, so `hover:bg-accent/50` washes a bordered button half-orange. Every
// neutral hover here is `bg-secondary`.
// Direction B (`B · pieces` in design/modern-a.pen): primary is the accent
// fill, secondary is an outline in the strong line, ghost is text alone, danger
// is an outline and text in the error colour. The filled one keeps a border of
// its own colour so it stays the height of the outline beside it.
const VARIANTS: Record<Variant, string> = {
  primary: 'border border-primary bg-primary text-primary-foreground hover:bg-primary/90',
  secondary: 'border border-border-accent text-foreground hover:bg-secondary',
  ghost: 'border border-transparent text-muted-foreground hover:text-foreground hover:bg-secondary',
  danger: 'border border-danger text-danger hover:bg-danger/10',
};

// Selected is a box, never an inverted fill and never an accent rule: the
// surface lifts one step, as B draws a chosen segment. Tabs, filter chips and
// segmented controls all read the same because they all come through here.
const ACTIVE = 'border border-transparent bg-secondary text-foreground';

// Three heights, fixed: 32 small, 40 standard, 44 for the answer to an ask.
// Padding-driven heights drifted with the content: an icon made a button taller
// than the one beside it holding only a word. Callers may not pass a `py-*` or
// `h-*` override in `className`: pick a size instead.
const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-[13px] gap-1.5',
  md: 'h-10 px-4 text-[13.5px] gap-2',
  lg: 'h-11 px-5 text-[13.5px] gap-2',
  // The small height, square: a glyph or a figure alone, as a pager's arrows and
  // pages. A `px-0` passed with `sm` loses to its `px-3`, and an icon was
  // squeezed into what was left between the two.
  icon: 'h-8 w-8 text-[13px]',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** Selected state for tabs, chips and segmented controls. Replaces the
   *  variant's fill and border - it does not stack on top of them. */
  active?: boolean;
  /** Why it is disabled, when the caller knows: its description for a screen
   *  reader, and its tooltip unless it has a title of its own. Read only
   *  while disabled. Where the reason shows on the page is the owner's to draw. */
  reason?: string;
  children?: ReactNode;
}

/**
 * The one button. No inline styles, no shadows, no radius overrides - the
 * shape comes from the theme so a future rebrand never has to hunt through
 * component files.
 *
 * Disabled, it stays in the Tab order, says so (aria-disabled), and a press
 * does nothing: the disabled attribute took it out of the Tab order, so a
 * keyboard never found it nor learnt why (board 1 of the design review, "La
 * raison d'un bouton grisé").
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', active = false, className = '', disabled, reason, children, ...rest }, ref,
) {
  const unavailable = useUnavailable({ disabled, reason, describedBy: rest['aria-describedby'], title: rest.title, onClick: rest.onClick });
  // `active` painted the box and told a screen reader nothing, so a selected
  // tab and an unselected one read identically. `aria-pressed` is the right
  // default because a button that carries a selected state is usually a toggle,
  // but it is only a default: a tab wants aria-selected with role="tab", and a
  // disclosure wants aria-expanded, so a caller that has already said which one
  // it is wins.
  const saysItsOwnState =
    'aria-pressed' in rest || 'aria-selected' in rest ||
    'aria-expanded' in rest || 'aria-current' in rest;

  return (
    <>
      <button
        ref={ref}
        data-active={active || undefined}
        {...(saysItsOwnState ? {} : { 'aria-pressed': active })}
        className={`inline-flex items-center justify-center font-medium transition-colors cursor-pointer ${UNAVAILABLE} ${active ? ACTIVE : VARIANTS[variant]} ${SIZES[size]} ${className}`}
        {...rest}
        {...unavailable.props}
      >
        {children}
      </button>
      {unavailable.reason}
    </>
  );
});
