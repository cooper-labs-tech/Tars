'use client';

import { motion, useReducedMotion } from 'framer-motion';
import type { ReactNode } from 'react';

/**
 * One Settings sub-page, as it comes in when another is picked: 10 px from
 * the right and faded, over 150 ms. When the system asks for reduced motion it
 * is simply there, from its first frame (board 8 of the design review, item
 * 10: the slide ignored the preference).
 *
 * The caller keys it by section, so each sub-page is a new mount and reads the
 * preference again: one changed while Settings is open holds from the next
 * sub-page, where a read in the page held the first answer until Settings was
 * left.
 */
export function SettingsSubPage({ section, children }: { section: string; children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.div
      initial={reduceMotion ? false : { opacity: 0, x: 10 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.15 }}
      className="flex-1 min-w-0 min-h-0 flex flex-col"
      data-settings-section={section}
    >
      {children}
    </motion.div>
  );
}
