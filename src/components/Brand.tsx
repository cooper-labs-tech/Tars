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
 * The sizes the mark is drawn at: 4 squares and 3 one-pixel gaps, so each
 * square is a whole number of pixels (2, 3 or 4). Any other size puts the
 * squares on fractions of a pixel, and they blur.
 */
export type BrandMarkSize = 11 | 15 | 19;

const SIZE_CLASS: Record<BrandMarkSize, string> = {
  11: 'w-[11px] h-[11px]',
  15: 'w-[15px] h-[15px]',
  19: 'w-[19px] h-[19px]',
};

/**
 * The mark: the orange square grid of public/icon.svg, 4 by 4 squares a pixel
 * apart, the lit ones in the accent and the three dark ones in the accent's
 * tint. 19 across in the sidebar and beside Tars's messages.
 */
export function BrandGrid({ size = 19 }: { size?: BrandMarkSize }) {
  return (
    <span aria-hidden className={`grid grid-cols-4 grid-rows-4 gap-px shrink-0 ${SIZE_CLASS[size]}`}>
      {[...GRID_LIT].map((lit, i) => (
        <span key={i} className={lit === '1' ? 'bg-primary' : 'bg-accent-dim'} />
      ))}
    </span>
  );
}

/** The mark where it is small: the same grid, never a single square, 11 across unless told. */
export function BrandMark({ size = 11 }: { size?: BrandMarkSize }) {
  return <BrandGrid size={size} />;
}

/** The name beside the mark in the sidebar, in sans serif. */
export function BrandWordmark({ className = 'text-[22px]' }: { className?: string }) {
  return <span className={`font-sans font-semibold tracking-[-0.3px] leading-none text-foreground ${className}`}>{BRAND_NAME}</span>;
}

export function Brand({
  showWordmark = true,
  markSize = 11,
  wordmarkClassName = 'font-sans font-semibold text-lg text-foreground',
  markSlotClassName,
  gapClassName = 'gap-2.5',
}: {
  showWordmark?: boolean;
  markSize?: BrandMarkSize;
  wordmarkClassName?: string;
  /** Give the mark a fixed slot so it lines up with a column of icons below it. */
  markSlotClassName?: string;
  gapClassName?: string;
}) {
  const mark = <BrandMark size={markSize} />;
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
