'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { channel, type FleetResources, type HeavySlotStatus } from './contract';
import { failureSentence, answerSentence } from '@/lib/error-sentence';

/**
 * One data hook per view of the Resources page, each over its backend's channel (contract.ts): what it read, whether
 * this Tars has the channel at all, and why the last read failed. A channel that is not there is `missing`, which the
 * view says; it never shows an empty list in its place.
 */
export interface Reading<T> {
  state: T | null;
  missing: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * How often Agents and projects reads the fleet while it is shown: the main process reads the process table only when
 * asked, one table every 2 s at most, and sends resources:changed only while it measures the disk, so a view that read
 * once kept an agent started after it "not read" (the QA's F6 on the 2.0.5 train).
 */
export const FLEET_READ_EVERY_MS = 3000;

/** A channel's state: read when shown, then on each change it sends, and every `everyMs` when given, one read at a time. */
function useReading<T>(read: (() => Promise<T>) | undefined, onChanged: ((cb: (s: T) => void) => () => void) | undefined, everyMs?: number): Reading<T> {
  const [state, setState] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // Whether the channel is there is known in the window only: before it is mounted (the server's render, the
  // first client render), nothing is said missing, so both render the same.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const missing = mounted && !read;

  useEffect(() => {
    if (!read) return;
    let live = true;
    let inFlight = false;
    const once = () => {
      if (inFlight) return;
      inFlight = true;
      read().then((s) => { if (live) { setState(s); setError(null); } }, (e: unknown) => { if (live) setError(failureSentence(e, 'Tars could not read it.')); })
        .finally(() => { inFlight = false; });
    };
    once();
    const every = everyMs ? setInterval(once, everyMs) : undefined;
    const off = onChanged?.((s) => { if (live) { setState(s); setError(null); } });
    return () => { live = false; if (every) clearInterval(every); off?.(); };
  }, [read, onChanged, tick, everyMs]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { state, missing, error, reload };
}

export function useHeavyRuns(): Reading<HeavySlotStatus> & { giveBack: (ticketId: string) => Promise<boolean> } {
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.heavySlot;
  const reading = useReading(api?.status, api?.onChanged);
  const giveBack = useCallback(async (ticketId: string) => (api ? api.giveBack(ticketId) : false), [api]);
  return { ...reading, giveBack };
}

/**
 * How often Heavy runs reads the machine's terminals while it is shown: they move with agents starting and stopping,
 * and resources:changed comes at once past 80 % of the limit (PR 553), so a slower read than the fleet's is enough.
 */
export const TERMINALS_READ_EVERY_MS = 15_000;

/** The machine's terminals (PR 553's FleetResources.terminals): undefined before a reading, null where there is no pool. */
export function useTerminals(): FleetResources['terminals'] {
  const api = channel('resources');
  const { state } = useReading(api?.read, api?.onChanged, TERMINALS_READ_EVERY_MS);
  return state ? state.terminals : undefined;
}

export function useFleetResources(): Reading<FleetResources> & { measureDisk: () => Promise<string | null> } {
  const api = channel('resources');
  const reading = useReading(api?.read, api?.onChanged, FLEET_READ_EVERY_MS);
  const measureDisk = useCallback(async () => {
    const res = await api?.measureDisk();
    return res && !res.success ? answerSentence(res.error, 'The disk could not be measured.') : null;
  }, [api]);
  return { ...reading, measureDisk };
}

/**
 * The disk janitor (PR 542): its state as main keeps it (the scan, what an approval is doing, the never list, the log
 * read back, the scans agents asked for), and its two actions. A scan proposes and deletes nothing; an approval
 * takes the ids the owner ticked, and main checks each again before it goes.
 */
export function useDiskJanitor() {
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.diskJanitor;
  const read = useReading(api?.state, api?.onChanged);
  // The scan's failure, `the scan failed: <err.message>` in main: its own words, or Tars's when they are raw, logged
  // once for each failure rather than at every state main pushes.
  const stateError = read.state?.error ?? null;
  const saidError = useMemo(() => (stateError ? answerSentence(stateError, 'the scan failed.') : null), [stateError]);
  const state = useMemo(() => (read.state ? { ...read.state, error: saidError } : read.state), [read.state, saidError]);
  const reading = { ...read, state };
  const [actionError, setActionError] = useState<string | null>(null);
  const act = useCallback(async (call: () => Promise<{ success: boolean; error?: string }>, fallback: string) => {
    setActionError(null);
    try {
      const res = await call();
      if (!res.success) setActionError(answerSentence(res.error, fallback));
    } catch (e) {
      setActionError(failureSentence(e, fallback));
    }
  }, []);
  const scan = useCallback(() => (api ? act(() => api.scan(), 'The scan could not start.') : Promise.resolve()), [api, act]);
  const approve = useCallback((ids: string[]) => (api ? act(() => api.approve(ids), 'Nothing was deleted.') : Promise.resolve()), [api, act]);
  return { ...reading, actionError, scan, approve };
}

/** The free space of the disk Tars runs on, which main already reads (Settings · System): the one machine figure the
 * window has before the slot's backend. */
export function useDiskSpace(): { freeBytes: number; totalBytes: number; floorBytes: number } | null {
  const [disk, setDisk] = useState<{ freeBytes: number; totalBytes: number; floorBytes: number } | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => window.electronAPI?.system?.disk?.().then((d) => { if (live) setDisk(d ?? null); }, () => {});
    read();
    const timer = setInterval(read, 60_000);
    return () => { live = false; clearInterval(timer); };
  }, []);
  return disk;
}
