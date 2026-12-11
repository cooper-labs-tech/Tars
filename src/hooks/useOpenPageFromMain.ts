'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * The routes the main process may open in the window, and nothing else: the macOS menu's Settings... (Cmd+comma) sends
 * '/settings' over `app.onOpenPage` (electron/core/window-manager.ts openPageInMainWindow). The channel carries a
 * string; the window follows it only when it is one of these, exactly.
 */
const PAGES_MAIN_OPENS: readonly string[] = ['/settings'];

/**
 * Follows the pages the main process asks the window to open, through the router, so the window keeps its document:
 * the terminals' screens and every draft. Called once, by ClientLayout. A window without the channel listens to nothing.
 */
export function useOpenPageFromMain(): void {
  const router = useRouter();
  useEffect(() => {
    const listen = window.electronAPI?.app?.onOpenPage;
    if (!listen) return;
    return listen((page) => {
      if (typeof page === 'string' && PAGES_MAIN_OPENS.includes(page)) router.push(page);
    });
  }, [router]);
}
