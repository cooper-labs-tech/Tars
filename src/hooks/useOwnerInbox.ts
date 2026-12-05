'use client';

import { useEffect, useState } from 'react';
import type { OwnerInboxItem } from '@/types/electron';
import { unseenCount } from '@/lib/owner-inbox';

/**
 * The owner's inbox (the mobile plan's S12), on #750's IPC: `inbox.list()`, newest first, read again at each
 * `inbox.onChanged`. Only the last read lands, so a slow answer never puts an older list over a newer one. Without the
 * channel (a Tars before it), `has` is false and the list stays empty.
 *
 * `has` is null until mounted: the server renders the page with no window, and the window's first render must be the
 * same, or React throws the hydrated tree away (QA's D2 on #752). So the channel is looked for in the effect only.
 */
export function useOwnerInbox(): { has: boolean | null; items: OwnerInboxItem[] | null; error: string | null } {
  const [has, setHas] = useState<boolean | null>(null);
  const [items, setItems] = useState<OwnerInboxItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const api = window.electronAPI?.inbox;
    setHas(Boolean(api));
    if (!api) return;
    let live = true;
    let asked = 0;
    const read = () => {
      const mine = ++asked;
      api.list().then(
        next => { if (live && mine === asked) { setItems(next); setError(null); } },
        (e: unknown) => { if (live && mine === asked) setError(e instanceof Error ? e.message : String(e)); },
      );
    };
    read();
    const off = api.onChanged(read);
    return () => { live = false; off(); };
  }, []);

  return { has, items, error };
}

/** Where this window keeps the time of the newest item the owner has seen in the inbox. */
const SEEN_KEY = 'tars-inbox-seen';
const SEEN_EVENT = 'tars-inbox-seen';

function readSeen(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

/** The newest item shown is seen: More's count starts after it. */
export function markInboxSeen(items: ReadonlyArray<OwnerInboxItem>) {
  const newest = items[0]?.at;
  if (!newest || newest === readSeen()) return;
  try {
    localStorage.setItem(SEEN_KEY, newest);
  } catch { /* storage blocked: the count lasts the page */ }
  window.dispatchEvent(new Event(SEEN_EVENT));
}

/** How many items came after the newest the owner has seen, for More's Inbox row. */
export function useInboxUnseen(): number {
  const { items } = useOwnerInbox();
  const [seen, setSeen] = useState<string | null>(null);
  useEffect(() => {
    setSeen(readSeen());
    const on = () => setSeen(readSeen());
    window.addEventListener(SEEN_EVENT, on);
    return () => window.removeEventListener(SEEN_EVENT, on);
  }, []);
  return unseenCount(items ?? [], seen);
}
