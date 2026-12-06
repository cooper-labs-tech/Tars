'use client';

import { useSyncExternalStore } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia?.(QUERY);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

const now = () => window.matchMedia?.(QUERY).matches ?? false;

/**
 * Whether the system asks for reduced motion, now: it follows a change made
 * while the window is open. framer-motion's own `useReducedMotion` reads the
 * setting once, when the component mounts, and keeps that answer.
 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, now, () => false);
}
