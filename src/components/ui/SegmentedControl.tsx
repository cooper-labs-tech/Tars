'use client';

import { useId } from 'react';
import type { ReactNode } from 'react';
import { UNAVAILABLE } from './unavailable';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** Native tooltip - use it for the long form of a short label. */
  title?: string;
  disabled?: boolean;
  /** Why it is disabled, when the caller knows: its description for a screen
   *  reader, and its tooltip unless it has a title of its own (ui/unavailable). */
  reason?: string;
}

/**
 * A row of choices - Hermes/Local, Manual|Auto|Bypass, the effort ladder,
 * Dark|Light|System.
 *
 * Direction B (`segmented` in `B · pieces`, design/modern-a.pen): the options
 * are words 2px apart, with no outline; the chosen one sits on the raised
 * surface, a box rather than an orange fill or a rule. The accent is reserved
 * for actions, never for "you are here".
 *
 * A disabled option stays in the Tab order and says so (aria-disabled), and a
 * press does nothing; its reason, when given, describes it.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = '',
  size = 'sm',
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
  /** 36px (default) or the 40px used for a header-level switch, e.g. One agent | A team. */
  size?: 'sm' | 'md';
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={`inline-flex items-center gap-0.5 ${className}`}>
      {options.map((option, i) => {
        const active = option.value === value;
        const reasonId = option.disabled && option.reason ? `${id}-reason-${i}` : undefined;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-disabled={option.disabled || undefined}
            aria-describedby={reasonId}
            title={option.title ?? (reasonId ? option.reason : undefined)}
            onClick={() => { if (!option.disabled) onChange(option.value); }}
            className={`inline-flex items-center justify-center ${size === 'md' ? 'h-10' : 'h-9'} px-3.5 text-[14.5px] transition-colors cursor-pointer ${UNAVAILABLE} ${
              active
                ? 'bg-secondary text-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
            }`}
          >
            {option.label}
          </button>
        );
      })}
      {options.map((option, i) => option.disabled && option.reason
        ? <span key={`reason-${option.value}`} id={`${id}-reason-${i}`} hidden>{option.reason}</span>
        : null)}
    </div>
  );
}
