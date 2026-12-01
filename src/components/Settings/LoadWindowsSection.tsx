'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Select, StatusSquare } from '@/components/ui';
import type { StatusTone } from '@/components/ui';
import type { LoadApprovalView, LoadLimits, LoadProjectsView, LoadWindowsView } from '@/types/electron';
import { clockOf, dayOf, reasonOf } from '@/lib/traces-format';
import { SettingsCard } from './SettingsCard';
import { SettingsRow } from './SettingsRow';
import { Toggle } from './Toggle';

/**
 * What a load window can and cannot do, in the Audit's own words after PR 705's hardening: no wider than main enforces.
 * It changes again if the windows ever run in a real sandbox.
 */
export const LOAD_WINDOWS_LINE = 'Tars hands them none of your logins and blocks git push by default. They run as you, so a session that sets out to can still reach your files, your keys and the network.';

const LIMITS: Array<{ key: keyof LoadLimits; label: string; aria: string }> = [
  { key: 'maxRatePerHour', label: 'Tasks per hour', aria: 'Tasks per hour' },
  { key: 'maxConcurrent', label: 'At once', aria: 'At once' },
  { key: 'maxWindowsPerDay', label: 'Windows per day', aria: 'Windows per day' },
  { key: 'maxWindowMin', label: 'Longest window', aria: 'Longest window, in minutes' },
];
/** Before any approval: modest values, each under its hard bound. */
const START: LoadLimits = { maxRatePerHour: 12, maxConcurrent: 3, maxWindowsPerDay: 2, maxWindowMin: 60 };

const loadApi = () => (typeof window !== 'undefined' ? window.electronAPI?.load : undefined);

const State = ({ word, tone }: { word: string; tone: StatusTone }) => (
  <span className={`inline-flex items-center gap-1.5 font-mono text-[10.5px] ${tone === 'idle' ? 'text-muted-foreground' : `text-status-${tone}`}`}>
    <StatusSquare tone={tone} />
    <span className="truncate">{word}</span>
  </span>
);

/**
 * Settings, Load windows: the owner's standing approval, given once (the owner's decision of 01/12). The projects it
 * covers, four limits within main's bounds, the pool and its sha256; Approve, then Save and Withdraw. Under it, the
 * window running with its Stop and the proposals refused. Main takes approve, withdraw and stop from this window only.
 * Frames: `Shell · Settings card · Load windows, approved`, `· not approved`, and their light copies (#701).
 */
export function LoadWindowsSection() {
  const [approval, setApproval] = useState<LoadApprovalView | null>(null);
  const [projects, setProjects] = useState<LoadProjectsView | null>(null);
  const [windows, setWindows] = useState<LoadWindowsView | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [limits, setLimits] = useState<Record<keyof LoadLimits, string>>({ maxRatePerHour: '', maxConcurrent: '', maxWindowsPerDay: '', maxWindowMin: '' });
  const [pool, setPool] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** The form is set from main's approval once, then again only after a save or a withdrawal: a read never undoes typing. */
  const formSet = useRef(false);

  const read = useCallback(async () => {
    const api = loadApi();
    if (!api) return;
    try {
      const [a, p, w] = await Promise.all([api.approval(), api.projects(), api.windows()]);
      setApproval(a);
      setProjects(p);
      setWindows(w);
      setReadError(null);
      if (!formSet.current) {
        formSet.current = true;
        const kept = a.approval && !a.approval.withdrawnAt ? a.approval : undefined;
        const start = kept?.limits ?? START;
        setSelected(new Set(kept ? kept.projects.map(x => x.path) : []));
        setLimits(Object.fromEntries(LIMITS.map(({ key }) => [key, String(Math.min(start[key], a.bounds[key]))])) as Record<keyof LoadLimits, string>);
        setPool(kept?.pool.name ?? a.pools[0]?.name ?? '');
      }
    } catch (e) {
      console.warn('[load windows] reading failed:', e);
      setReadError(reasonOf(e));
    }
  }, []);

  useEffect(() => {
    void read();
    const off = loadApi()?.onChanged(s => { setApproval(s.approval); setWindows(s.windows); });
    return () => { off?.(); };
  }, [read]);

  if (readError) {
    return (
      <SettingsCard>
        <div data-load-windows className="px-4 py-3 space-y-2">
          <State word={`not read: ${readError}`} tone="error" />
          <Button size="sm" onClick={() => { void read(); }}>Try again</Button>
        </div>
      </SettingsCard>
    );
  }
  if (!approval || !projects || !windows) return <SettingsCard><div data-load-windows className="px-4 py-3"><State word="reading" tone="idle" /></div></SettingsCard>;

  const kept = approval.approval;
  const approved = !!kept && !kept.withdrawnAt;
  const status: { word: string; tone: StatusTone } = !kept ? { word: 'off', tone: 'idle' }
    : kept.withdrawnAt ? { word: `withdrawn ${dayOf(kept.withdrawnAt)}`, tone: 'idle' }
      : kept.poolChanged ? { word: 'the pool changed: approve it again', tone: 'waiting' }
        : { word: `approved ${dayOf(kept.approvedAt)}`, tone: 'running' };
  const chosen = approval.pools.find(p => p.name === pool);
  const parsed: LoadLimits = {
    maxRatePerHour: Number(limits.maxRatePerHour), maxConcurrent: Number(limits.maxConcurrent),
    maxWindowsPerDay: Number(limits.maxWindowsPerDay), maxWindowMin: Number(limits.maxWindowMin),
  };
  const badLimit = (key: keyof LoadLimits) => !(Number.isInteger(parsed[key]) && parsed[key] >= 1 && parsed[key] <= approval.bounds[key]);
  const ready = !busy && selected.size > 0 && !!chosen && LIMITS.every(({ key }) => !badLimit(key));
  // Every project main knows, and any approved one it no longer lists, with its reason.
  const rows = [
    ...projects.projects.map(p => ({ path: p.path, name: p.name, allowed: p.allowed, reason: p.reason || p.state })),
    ...(kept?.projects ?? []).filter(k => !projects.projects.some(p => p.path === k.path)).map(k => ({ path: k.path, name: k.name, allowed: false, reason: k.reason ?? k.state })),
  ];
  const running = windows.running[0];

  const approve = async () => {
    const api = loadApi();
    if (!api || !chosen) return;
    setBusy(true);
    setRefusal(null);
    try {
      const r = await api.approve({ projects: [...selected], limits: parsed, pool: chosen.name, sha256: chosen.sha256 });
      if (!r.ok) setRefusal(r.error);
    } catch (e) {
      setRefusal(reasonOf(e));
    } finally {
      setBusy(false);
      formSet.current = false;
      void read();
    }
  };
  const act = async (what: 'withdraw' | 'stop') => {
    const api = loadApi();
    if (!api) return;
    setBusy(true);
    setRefusal(null);
    try {
      const r = await api[what]();
      if (!r.ok) setRefusal(r.error);
    } catch (e) {
      setRefusal(reasonOf(e));
    } finally {
      setBusy(false);
      if (what === 'withdraw') formSet.current = false;
      void read();
    }
  };

  return (
    <SettingsCard>
      <div data-load-windows className="divide-y divide-border">
        <div className="px-4 py-3 space-y-1">
          <div className="flex items-center gap-3">
            <p className="flex-1 text-[12.5px] text-foreground">{LOAD_WINDOWS_LINE}</p>
            <State {...status} />
          </div>
        </div>

        <p className="px-4 pt-3 pb-1.5 font-mono text-[10px] tracking-wide text-muted-foreground">PROJECTS</p>
        {rows.length === 0 && <div className="px-4 py-3"><State word="no project yet" tone="idle" /></div>}
        {rows.map(p => {
          const on = selected.has(p.path);
          return (
            <div key={p.path} data-load-project={p.name}>
              <SettingsRow label={p.name} description={p.reason}
                control={<Toggle label={`Load windows on ${p.name}`} enabled={on} disabled={busy || (!on && !p.allowed)}
                  onChange={() => setSelected(s => { const n = new Set(s); if (n.has(p.path)) n.delete(p.path); else n.add(p.path); return n; })} />} />
            </div>
          );
        })}

        <p className="px-4 pt-3 pb-1.5 font-mono text-[10px] tracking-wide text-muted-foreground">LIMITS</p>
        {LIMITS.map(({ key, label, aria }) => (
          <SettingsRow key={key} label={label} description={`at most ${approval.bounds[key]}${key === 'maxWindowMin' ? ' min' : ''}`}
            control={<Input aria-label={aria} mono compact inputMode="numeric" width="control" value={limits[key]} error={limits[key] !== '' && badLimit(key)}
              onChange={e => { const v = e.target.value; setLimits(l => ({ ...l, [key]: v })); }} />} />
        ))}

        <SettingsRow label="Pool" description={chosen ? `${chosen.tasks} tasks · ${chosen.sha256.slice(0, 12)}` : 'no pool yet'}
          control={<Select aria-label="Pool" width="control" value={pool} disabled={busy || approval.pools.length === 0} onChange={e => setPool(e.target.value)}>
            {approval.pools.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
          </Select>} />

        <div className="px-4 py-3 space-y-2">
          {approved && <p className="font-mono text-[10.5px] text-muted-foreground">{`today ${windows.today.windows} of ${windows.today.max} windows`}</p>}
          {refusal && <State word={refusal} tone="error" />}
          <div className="flex items-center gap-2">
            {approved ? (
              <>
                <Button variant="primary" disabled={!ready} onClick={() => { void approve(); }}>Save</Button>
                <Button disabled={busy} onClick={() => { void act('withdraw'); }}>Withdraw</Button>
              </>
            ) : (
              <Button variant="primary" disabled={!ready} onClick={() => { void approve(); }}>Approve</Button>
            )}
          </div>
        </div>

        {running && (
          <div className="px-4 py-3 flex items-center gap-3">
            <State word={`window running · ${running.tasks} tasks · ends ${clockOf(running.endsAt)}`} tone="running" />
            <span className="flex-1" />
            <Button size="sm" disabled={busy} onClick={() => { void act('stop'); }}>Stop</Button>
          </div>
        )}

        {windows.refused.length > 0 && (
          <div data-load-refused className="px-4 py-3 space-y-1">
            <p className="font-mono text-[10px] tracking-wide text-muted-foreground">REFUSED</p>
            {windows.refused.slice(0, 5).map(r => (
              <p key={`${r.proposalId}-${r.at}`} className="flex gap-3 font-mono text-[10.5px] text-muted-foreground">
                <span className="shrink-0">{clockOf(r.at)}</span>
                <span className="shrink-0 text-status-waiting">{r.code}</span>
                <span className="truncate">{r.detail}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </SettingsCard>
  );
}
