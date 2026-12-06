'use client';

import Link from 'next/link';
import type { ComponentProps } from 'react';
import { SIZES, VARIANTS } from './Button';

/**
 * A link that looks like ui's Button: the same variants and the same three
 * heights, so a link beside a button shares its edges. It goes somewhere, so it
 * is a link for a screen reader, with its address, and opens in place. Pages
 * used to draw these by hand, at heights of their own (board 20 of the design
 * review, gap 4).
 */
export function ButtonLink({
  variant = 'secondary',
  size = 'md',
  className = '',
  children,
  ...rest
}: ComponentProps<typeof Link> & { variant?: keyof typeof VARIANTS; size?: keyof typeof SIZES }) {
  return (
    <Link
      className={`inline-flex items-center justify-center font-medium transition-colors cursor-pointer ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...rest}
    >
      {children}
    </Link>
  );
}
