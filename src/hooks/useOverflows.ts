'use client';

import { useEffect, useState } from 'react';

/**
 * Whether a block shows less than it holds, measured: on the block and on what it holds, so a change of width, of
 * content, or of font is read again. A call of one line wraps past the block as surely as forty do (the Audit's S2
 * on #766). Home's ask and a chat's ask both say a long call scrolls by it.
 */
export function useOverflows(): [boolean, (el: HTMLDivElement | null) => void] {
  const [block, setBlock] = useState<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    if (!block) { setOverflows(false); return; }
    const measure = () => setOverflows(block.scrollHeight > block.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(block);
    if (block.firstElementChild) observer.observe(block.firstElementChild);
    return () => observer.disconnect();
  }, [block]);
  return [overflows, setBlock];
}
