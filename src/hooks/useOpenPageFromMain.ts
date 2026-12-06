'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * The routes the main process may open in the window, and nothing else: the macOS menu's Settings (Cmd+,) sends
 * '/settings' over `app.onOpenPage` (electron/core/app-menu.ts). The channel carries a string; the window pushes
 * a route only when it is one of these, exactly.
 */
const PAGES_MAIN_OPENS: readonly string[] = ['/settings'];

/**
 * Follows the pages the main process asks the window to open, for as long as the caller is mounted. Called once,
 * by ClientLayout. A window without the channel (a browser, an older preload) listens to nothing.
 */
export function useOpenPageFromMain(): void {
  const router = useRouter();
  useEffect(() => {
    const listen = typeof window === 'undefined' ? undefined : window.electronAPI?.app?.onOpenPage;
    if (!listen) return;
    return listen(page => {
      if (typeof page === 'string' && PAGES_MAIN_OPENS.includes(page)) router.push(page);
    });
  }, [router]);
}
