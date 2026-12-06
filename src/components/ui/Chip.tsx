'use client';

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { UNAVAILABLE, useUnavailable } from './unavailable';

export interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  active?: boolean;
  /**
   * A 7px solid square before the label. Pass the fill class for it
   * (`bg-status-running`, `bg-status-error`, ...). Omit it and the chip is
   * label-only.
   */
  marker?: string;
  /** Why it is disabled, when the caller knows: read, not shown (ui/unavailable). */
  reason?: string;
  children?: ReactNode;
}

/**
 * The filter chip - `All (22)`, `Running (3)`.
 *
 * One 40px box in the hairline on a transparent fill (`chip` in `B · pieces`,
 * design/modern-a.pen). The count belongs *inside* the label string, not in a
 * second badge span beside it: the design writes the filter as one sentence.
 * Selected is the tint with its ink, a box and never a rule.
 */
export function Chip({ active = false, marker, className = '', disabled, reason, children, ...rest }: ChipProps) {
  // Disabled, it stays reachable and says why when its caller knows (ui/unavailable).
  const unavailable = useUnavailable({ disabled, reason, describedBy: rest['aria-describedby'], title: rest.title, onClick: rest.onClick });
  return (
    <>
      <button
        type="button"
        aria-pressed={active}
        className={`inline-flex items-center gap-2 h-10 px-3.5 text-[14.5px] border transition-colors cursor-pointer ${UNAVAILABLE} ${
          active
            ? 'bg-accent-dim border-transparent text-accent-ink font-medium'
            : 'border-border text-muted-foreground hover:text-foreground hover:bg-secondary'
        } ${className}`}
        {...rest}
        {...unavailable.props}
      >
        {marker && <span className={`w-[7px] h-[7px] shrink-0 ${marker}`} />}
        {children}
      </button>
      {unavailable.reason}
    </>
  );
}

/**
 * The read-only triplet under an agent or kanban card - provider, model,
 * branch. Not a control, so it sits below the 32px scale: it is a label with a
 * raised background, no border and no radius.
 */
export function MetaChip({ className = '', raised = false, children }: {
  className?: string;
  /** On a row that is itself raised (an open team row in the Chat), where the
   *  raised fill would make the chip vanish: it takes the card's instead. */
  raised?: boolean;
  children: ReactNode;
}) {
  return (
    <span className={`inline-flex items-center h-5 px-1.5 font-mono text-[11.5px] leading-none text-muted-foreground ${raised ? 'bg-card' : 'bg-bg-tertiary'} ${className}`}>
      {children}
    </span>
  );
}
