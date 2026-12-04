'use client';

import type { ReactNode } from 'react';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  /** Native tooltip - use it for the long form of a short label. */
  title?: string;
  disabled?: boolean;
}

/**
 * A row of choices - Hermes/Local, Manual|Auto|Bypass, the effort ladder,
 * Dark|Light|System.
 *
 * Direction B (`segmented` in `B · pieces`, design/modern-a.pen): the options
 * are words 2px apart, with no outline; the chosen one sits on the raised
 * surface, a box rather than an orange fill or a rule. The accent is reserved
 * for actions, never for "you are here".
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
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={`inline-flex items-center gap-0.5 ${className}`}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={option.title}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={`inline-flex items-center justify-center ${size === 'md' ? 'h-10' : 'h-9'} px-3.5 text-[14.5px] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              active
                ? 'bg-secondary text-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
