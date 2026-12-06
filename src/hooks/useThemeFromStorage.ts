'use client';

import { useEffect } from 'react';

/** Kept in step with app/layout.tsx's boot script and ClientLayout's THEME_KEY. */
const THEME_KEY = 'tars-theme';

/** What the boot script does with a stored value: only an explicit 'light' is light, and color-scheme follows the class. */
function applyStoredTheme(stored: string | null): void {
  const dark = stored !== 'light';
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  root.style.colorScheme = dark ? 'dark' : 'light';
}

/**
 * A window that draws no shell of its own follows the theme the main window
 * chooses. The tray panel is loaded once at launch, then only hidden and
 * shown: the boot script set its theme once, so a theme chosen in Settings
 * reached it at the next launch. The main window writes `tars-theme`; the
 * browser tells every other window of the same origin with a `storage` event
 * (a cleared store comes with no key, and is dark, the default).
 */
export function useThemeFromStorage(): void {
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_KEY) applyStoredTheme(event.newValue);
      else if (event.key === null) applyStoredTheme(null);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
}
