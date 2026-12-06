'use client';

/**
 * The single source of the app's identity - mark + wordmark.
 * Rebranding the app = editing this file (and the OS-level icon), nothing else.
 */

export const BRAND_NAME = 'Tars';

/**
 * Which of the mark's 16 squares are lit, row by row, as public/icon.svg draws
 * it: all but the bottom row's last three, which are the mark's dark.
 */
const GRID_LIT = '1111111111111000';

/**
 * The mark: the orange square grid of public/icon.svg, 4 by 4 squares a pixel
 * apart, the lit ones in the accent and the three dark ones in the accent's
 * tint. 19 across in the sidebar; `className` sets another size.
 */
export function BrandGrid({ className = 'w-[19px] h-[19px]' }: { className?: string }) {
  return (
    <span aria-hidden className={`grid grid-cols-4 grid-rows-4 gap-px shrink-0 ${className}`}>
      {[...GRID_LIT].map((lit, i) => (
        <span key={i} className={lit === '1' ? 'bg-primary' : 'bg-accent-dim'} />
      ))}
    </span>
  );
}

/** The mark where it is small: the same grid, never a single square. */
export function BrandMark({ className = 'w-2.5 h-2.5' }: { className?: string }) {
  return <BrandGrid className={className} />;
}

/** The name beside the mark in the sidebar, in sans serif. */
export function BrandWordmark({ className = 'text-[22px]' }: { className?: string }) {
  return <span className={`font-sans font-semibold tracking-tight leading-none text-foreground ${className}`}>{BRAND_NAME}</span>;
}

export function Brand({
  showWordmark = true,
  markClassName = 'w-2.5 h-2.5',
  wordmarkClassName = 'font-sans font-semibold text-lg text-foreground',
  markSlotClassName,
  gapClassName = 'gap-2.5',
}: {
  showWordmark?: boolean;
  markClassName?: string;
  wordmarkClassName?: string;
  /** Give the mark a fixed slot so it lines up with a column of icons below it. */
  markSlotClassName?: string;
  gapClassName?: string;
}) {
  const mark = <BrandMark className={markClassName} />;
  return (
    <span className={`flex items-center ${gapClassName} min-w-0`}>
      {markSlotClassName ? (
        <span className={`flex items-center shrink-0 ${markSlotClassName}`}>{mark}</span>
      ) : (
        mark
      )}
      {showWordmark && <span className={`truncate ${wordmarkClassName}`}>{BRAND_NAME}</span>}
    </span>
  );
}
