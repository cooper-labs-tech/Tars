'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Square } from 'lucide-react';
import { Button } from '@/components/ui';
import type { LoadRunView, LoadWindowStarted } from '@/types/electron';
import { clockOf, reasonOf } from '@/lib/traces-format';

const loadApi = () => (typeof window !== 'undefined' ? window.electronAPI?.load : undefined);

/**
 * A load window running, across the top of the main column (as the data folder's line): its projects, its tasks, its
 * end, Details (Settings, Load windows) and Stop (main ends every window at once; the approval stays). Main also shows
 * a system notification with its own Stop. Frame: `Shell · Home · a load window started` (#701).
 */
export function LoadWindowBanner({ className = '' }: { className?: string }) {
  const router = useRouter();
  const [run, setRun] = useState<LoadRunView | null>(null);
  /** What the start said of the window (its projects' names), kept by run id. */
  const [started, setStarted] = useState<LoadWindowStarted | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      const w = await loadApi()?.windows();
      if (w) setRun(w.running[0] ?? null);
    } catch (e) {
      console.warn('[load windows] reading the windows failed:', e);
    }
  }, []);

  useEffect(() => {
    const api = loadApi();
    if (!api) return;
    void read();
    const offChanged = api.onChanged(s => setRun(s.windows.running[0] ?? null));
    const offStarted = api.onWindowStarted(s => { setStarted(s); setError(null); void read(); });
    // A window also ends on its own, at its end or its last task: read again while one runs.
    const tick = setInterval(() => { void read(); }, 15_000);
    return () => { offChanged(); offStarted(); clearInterval(tick); };
  }, [read]);

  if (!run) return null;
  const names = started?.runId === run.runId ? started.projects : null;
  const facts = [
    names ? `${names.length} project${names.length === 1 ? '' : 's'}` : null,
    `${run.tasks} task${run.tasks === 1 ? '' : 's'}`,
    `ends ${clockOf(run.endsAt)}`,
  ].filter(Boolean).join(' · ');

  const stop = async () => {
    setStopping(true);
    setError(null);
    try {
      const r = await loadApi()?.stop();
      if (r && !r.ok) setError(r.error);
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setStopping(false);
      void read();
    }
  };

  return (
    <div role="status" aria-label="Load window" data-load-banner className={`flex items-center gap-2.5 h-[44px] px-[26px] bg-secondary border-b border-border-accent ${className}`}>
      <span className="w-1.5 h-1.5 shrink-0 bg-status-running" />
      <span className="shrink-0 text-[13px] text-foreground">Load window running</span>
      <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={names?.join(', ')}>{facts}</span>
      {error && <span className="min-w-0 truncate font-mono text-[10.5px] text-status-error">{error}</span>}
      <span className="flex-1" />
      <Button size="sm" variant="ghost" onClick={() => router.push('/settings?section=load-windows')}>Details</Button>
      <Button size="sm" disabled={stopping} onClick={() => { void stop(); }}><Square className="w-3 h-3" />Stop</Button>
    </div>
  );
}
