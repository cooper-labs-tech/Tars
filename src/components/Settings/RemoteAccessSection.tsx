'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, DialogShell, PanelCaption, StatusSquare } from '@/components/ui';
import type { MobilePairStatus } from '@/types/electron';
import { SettingsRow } from './SettingsRow';

/**
 * Settings > Integrations > Remote access (the mobile plan, PR 2; frames `Remote access · Settings, Integrations`, its
 * sheet and its states in design/tars-redesign.pen): what a phone may do, ticked by default; the code to type and the
 * QR the main process draws; the approval of a phone by the comparison code both screens show; the limit's words, as
 * Tars gives them; the paired phones, revoked and forgotten asking once. Only the window starts, approves or refuses a
 * pairing: everything here goes through `window.electronAPI.mobile` (PR 1).
 */

type Right = 'read' | 'write' | 'answer';
type Phone = { id: string; name: string; platform: 'ios' | 'android'; rights: Right[]; pairedAt: number; lastSeenAt: number };
/** The window this mount started, with the rights it was started for: the sheet reads these, never the boxes. */
type Shown = { display: string; qrImage: string | null; expiresAt: number; limit: string | null; rights: Right[] };
type Ended = NonNullable<MobilePairStatus['ended']>;

const RIGHTS: Array<[Right, string]> = [['read', 'Read your chats'], ['write', 'Write to your agents'], ['answer', 'Answer asks and questions']];
const MAX_PHONES = 3;
const ROW_ACTION = 'font-mono lowercase';
const ASK = 'mx-4 my-2 flex items-center gap-3 px-3 py-2 bg-secondary border border-border';
const HINT = 'text-[11px] leading-[1.45] text-muted-foreground';

/** Each end of a code, said once, with its tone; `replaced` is a new code shown at once, and says nothing. */
const ENDS: Partial<Record<Ended, { line: string; tone: string }>> = {
  expired: { line: 'The code expired before a phone used it.', tone: 'text-muted-foreground' },
  'wrong-codes': { line: '5 wrong codes were typed: this code ended.', tone: 'text-status-waiting' },
  'second-presentation': { line: 'The code was used twice: both phones were refused.', tone: 'text-status-error' },
  'reveal-mismatch': { line: 'The phone\'s keys did not match what it sent first: nothing paired.', tone: 'text-status-error' },
  refused: { line: 'You refused the phone: nothing paired.', tone: 'text-muted-foreground' },
};

const platformName = (p: string) => (p === 'android' ? 'Android' : 'iOS');
const twoDigits = (n: number) => String(n).padStart(2, '0');
const dayMonth = (ms: number) => { const d = new Date(ms); return `${twoDigits(d.getDate())}/${twoDigits(d.getMonth() + 1)}`; };
const timeLeft = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${twoDigits(s % 60)} left`; };
function seen(lastSeenAt: number, now: number): string {
  const hours = Math.floor((now - lastSeenAt) / 3_600_000);
  if (hours < 1) return 'seen in the last hour';
  if (hours < 24) return `seen ${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `seen ${days} day${days === 1 ? '' : 's'} ago`;
}
const forgetQuestion = (n: number) => `${n > 1 ? `Forget all ${n} phones` : n === 1 ? 'Forget the paired phone' : 'Forget all phones'}? ${n > 1 ? 'Each stops' : 'It stops'} working now, and the next phone pairs with a new key.`;
const mayLine = (rights: Right[]) => `may ${RIGHTS.filter(([r]) => rights.includes(r)).map(([r]) => r).join(', ')}`;

export function RemoteAccessSection() {
  const mobile = typeof window === 'undefined' ? undefined : window.electronAPI?.mobile;
  const [rights, setRights] = useState<Set<Right>>(() => new Set(RIGHTS.map(([r]) => r)));
  const [shown, setShown] = useState<Shown | null>(null);
  const [status, setStatus] = useState<MobilePairStatus>({ open: false });
  const [phones, setPhones] = useState<Phone[] | null>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const [refusedStart, setRefusedStart] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ kind: 'revoke'; phone: Phone } | { kind: 'forget' } | null>(null);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The name of the phone that waited, for the line that says it is paired once its window has ended.
  const [waitedName, setWaitedName] = useState<string | null>(null);
  // Ends are said only for a window this mount started, and not when the owner stopped it: a mount starts quiet.
  const [quiet, setQuiet] = useState(true);
  // A window this mount started and that is still open: ended with the mount (the Audit's M1 on #749). Read and
  // written in effects and handlers only, never during render.
  const started = useRef(false);

  const readPhones = useCallback(async () => {
    const answer = await mobile?.devices().catch(() => null);
    if (!answer) return;
    if (answer.ok) { setPhones(answer.devices); setUnreadable(null); } else { setPhones([]); setUnreadable(answer.why); }
  }, [mobile]);

  useEffect(() => {
    if (!mobile) return;
    void readPhones();
    // A window open as the page opens was not started here: its rights, code and limit are not known to this page,
    // so it is ended, saying nothing, rather than approved blind.
    void mobile.pairStatus().then((s) => {
      if (s.open && !started.current) void mobile.pairRefuse().catch(() => undefined);
      else setStatus(s);
    }).catch(() => undefined);
    const unsubscribe = mobile.onPairChanged((next) => {
      if (!next.open) started.current = false;
      if (next.pending) setWaitedName(next.pending.name);
      setStatus(next);
      if (next.ended === 'approved') void readPhones();
    });
    return () => {
      unsubscribe();
      // Leaving the page ends the window it started: nothing could show its sheet any more.
      if (started.current) { started.current = false; void mobile.pairRefuse().catch(() => undefined); }
    };
  }, [mobile, readPhones]);

  const open = status.open && !!shown;
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open]);

  const start = async () => {
    if (!mobile || busy) return;
    setBusy(true);
    setRefusedStart(null);
    try {
      const asked = RIGHTS.map(([r]) => r).filter((r) => rights.has(r));
      const s = await mobile.pairStart(asked);
      if (!s.ok) { setRefusedStart(s.why); setShown(null); return; }
      started.current = true;
      // Only the image the main process drew, as a data URL: anything else is not put in the page.
      const qrImage = s.qrImage.startsWith('data:image/svg+xml,') || s.qrImage.startsWith('data:image/svg+xml;') ? s.qrImage : null;
      setShown({ display: s.display, qrImage, expiresAt: s.expiresAt, limit: s.limit, rights: asked });
      setNow(Date.now());
      setQuiet(false);
      setStatus(await mobile.pairStatus());
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!mobile) return;
    setQuiet(true);
    setShown(null);
    started.current = false;
    await mobile.pairRefuse().catch(() => undefined);
  };

  const decide = async (approve: boolean) => {
    if (!mobile || busy) return;
    setBusy(true);
    setApproveError(null);
    try {
      if (!approve) { await mobile.pairRefuse(); return; }
      const answer = await mobile.pairApprove(status.pending?.comparison ?? '');
      if (!answer.ok) setApproveError(answer.why);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (phone: Phone) => {
    if (!mobile) return;
    setBusy(true);
    setActionError(null);
    try {
      const answer = await mobile.revoke(phone.id);
      if (!answer.ok) setActionError(answer.why);
    } finally { setBusy(false); setAsking(null); }
    await readPhones();
  };

  const forgetAll = async () => {
    if (!mobile) return;
    setBusy(true);
    setActionError(null);
    try {
      const answer = await mobile.forgetAll();
      if (answer.ok) setShown(null); else setActionError(answer.why);
    } finally { setBusy(false); setAsking(null); }
    await readPhones();
  };

  const toggle = (r: Right) => setRights((now) => {
    const next = new Set(now);
    if (next.has(r)) next.delete(r); else next.add(r);
    return next;
  });

  const full = (phones?.length ?? 0) >= MAX_PHONES;
  const ended = !status.open && status.ended && !quiet ? status.ended : null;
  const endLine = ended ? ENDS[ended] : undefined;
  const why = unreadable
    ? { line: /forget all phones/i.test(unreadable) ? unreadable : `${unreadable} Forget all phones to pair again.`, tone: 'text-status-error' }
    : rights.size === 0 ? { line: 'Choose what the phone may do: read, write, answer.', tone: 'text-status-waiting' }
      : full ? { line: `${MAX_PHONES} phones are paired: revoke one first.`, tone: 'text-status-waiting' }
        : refusedStart ? { line: refusedStart, tone: 'text-status-error' }
          : endLine ?? { line: 'Show a code, and scan it with the Tars app on the phone. It lasts 5 minutes and pairs one phone, once.', tone: 'text-muted-foreground' };
  // Only for the window this page shows: its sheet says the rights and the limit that window was started with.
  const pending = open && status.phase === 'pending' ? status.pending : undefined;

  return (
    <>
      <section aria-label="Pair a phone">
        <div className="flex items-center gap-2.5 px-4 pt-[18px] pb-1">
          <PanelCaption>Pair a phone</PanelCaption>
          <span className="font-mono text-[11px] text-muted-foreground">a code lasts 5 minutes and pairs one phone</span>
        </div>
        <div className="divide-y divide-border">
          <div data-settings-row className="flex items-start justify-between gap-4 px-4 py-2.5">
            <div className="w-[420px] min-w-0">
              <p data-settings-label className="text-[12.5px] leading-tight text-foreground">What the phone may do</p>
              <p className={`mt-0.5 ${HINT}`}>All three are ticked by default. Untick what this phone should not do.</p>
            </div>
            <div className="flex w-[260px] shrink-0 flex-col">
              {RIGHTS.map(([r, label]) => {
                const on = rights.has(r);
                return (
                  <button
                    key={r}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    aria-label={label}
                    disabled={open}
                    onClick={() => toggle(r)}
                    className="flex items-center gap-2.5 py-[5px] text-left disabled:opacity-60"
                  >
                    <span className={`h-3 w-3 shrink-0 border ${on ? 'border-primary bg-primary' : 'border-border-accent bg-card'}`} />
                    <span className="text-[12.5px] text-foreground">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {open && shown ? (
            <div data-pair-code-row className="flex items-start gap-4 px-4 py-3">
              {shown.qrImage && (
                // The main process drew it (a data URL, never inline markup): dark on white, its quiet zone included.
                <img data-pair-qr src={shown.qrImage} alt="The pairing QR code" width={132} height={132} className="h-[132px] w-[132px] shrink-0 border border-border" />
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <p className="text-[12.5px] leading-tight text-foreground">Scan it with the Tars app</p>
                <p className={`max-w-[380px] ${HINT}`}>
                  Scan it with the Tars app, or type the code in it. It pairs one phone, once.
                </p>
                <div className="flex flex-col gap-[3px] pt-1.5">
                  <span data-pair-code className="font-mono text-[18px] leading-[1.3] text-foreground">{shown.display}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{timeLeft(shown.expiresAt - now)}</span>
                </div>
                {!!status.wrongCodes && (
                  <span className="font-mono text-[11px] text-status-waiting">{`${status.wrongCodes} wrong code${status.wrongCodes === 1 ? '' : 's'} typed · 5 end this code`}</span>
                )}
                {status.phase === 'committed' && (
                  <span className="flex items-center gap-1.5 font-mono text-[11px] text-status-waiting"><StatusSquare tone="waiting" />a phone has the code: waiting for its keys</span>
                )}
                <div className="flex gap-2 pt-1.5">
                  <Button size="sm" className={ROW_ACTION} disabled={busy} onClick={() => void start()}>new code</Button>
                  <Button size="sm" className={ROW_ACTION} onClick={() => void stop()}>stop</Button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {ended === 'approved' && (
                <div className="flex items-center gap-2 px-4 py-2.5 font-mono text-[11px] text-status-running">
                  <StatusSquare tone="running" />{`${waitedName ?? 'The phone'} is paired`}
                </div>
              )}
              <SettingsRow
                label="Scan with the Tars app"
                description={<span className={why.tone}>{why.line}</span>}
                wrap
                control={
                  <Button size="sm" variant="primary" disabled={busy || rights.size === 0 || full || !!unreadable || !mobile} onClick={() => void start()}>
                    show a code
                  </Button>
                }
              />
            </>
          )}
        </div>
        {open && shown?.limit && <div className="px-4 pt-3 pb-1"><Limit words={shown.limit} /></div>}
      </section>

      <section aria-label="Paired phones">
        <div className="flex items-center gap-2.5 px-4 pt-[18px] pb-1">
          <PanelCaption>Paired phones</PanelCaption>
          <span className="font-mono text-[11px] text-muted-foreground">{`${phones?.length ?? 0} of ${MAX_PHONES}`}</span>
        </div>
        <div className="divide-y divide-border">
          {phones?.length === 0 && !unreadable && (
            <SettingsRow label="No phone is paired" description="A phone you pair shows here, with what it may do and when it was last seen." />
          )}
          {phones?.map((phone) => (
            <div key={phone.id} data-phone-row>
              <SettingsRow
                label={phone.name}
                description={`${platformName(phone.platform)} · paired ${dayMonth(phone.pairedAt)} · ${mayLine(phone.rights)} · ${seen(phone.lastSeenAt, now)}`}
                control={<Button size="sm" variant="danger" className={ROW_ACTION} disabled={busy} onClick={() => { setActionError(null); setAsking({ kind: 'revoke', phone }); }}>revoke</Button>}
              />
              {asking?.kind === 'revoke' && asking.phone.id === phone.id && (
                <div data-ask role="alertdialog" aria-label={`Revoke ${phone.name}`} className={ASK}>
                  <StatusSquare tone="error" />
                  <p className="flex-1 text-[12px] text-foreground">{`Revoke ${phone.name}? It stops working now, and forgets this computer the next time it connects.`}</p>
                  <Button size="sm" className={ROW_ACTION} onClick={() => setAsking(null)}>cancel</Button>
                  <Button size="sm" variant="danger" className={ROW_ACTION} disabled={busy} onClick={() => void revoke(phone)}>revoke</Button>
                </div>
              )}
            </div>
          ))}
          {actionError && <p className="px-4 py-2.5 text-[11.5px] leading-[1.5] text-status-error">{actionError}</p>}
          <div>
            <SettingsRow
              label="Forget all phones"
              description="Every paired phone stops working at once, and the next one pairs with a new key for this computer."
              wrap
              control={<Button size="sm" variant="danger" className={ROW_ACTION} disabled={busy || !mobile} onClick={() => { setActionError(null); setAsking({ kind: 'forget' }); }}>forget all</Button>}
            />
            {asking?.kind === 'forget' && (
              <div data-ask role="alertdialog" aria-label="Forget all phones" className={ASK}>
                <StatusSquare tone="error" />
                <p className="flex-1 text-[12px] text-foreground">
                  {forgetQuestion(phones?.length ?? 0)}
                </p>
                <Button size="sm" className={ROW_ACTION} onClick={() => setAsking(null)}>cancel</Button>
                <Button size="sm" variant="danger" className={ROW_ACTION} disabled={busy} onClick={() => void forgetAll()}>forget all</Button>
              </div>
            )}
          </div>
        </div>
      </section>

      {pending && (
        <DialogShell
          width={480}
          // A decision on who reaches this computer is the owner's: neither Escape nor the scrim makes it.
          onClose={() => undefined}
          title="A phone asks to pair"
          subtitle={`${pending.name} · ${platformName(pending.platform)} · ${mayLine(shown?.rights ?? [])}`}
          headerRight={status.expiresAt ? <span className="font-mono text-[11px] text-muted-foreground">{timeLeft(status.expiresAt - now)}</span> : undefined}
          footerRight={
            <>
              <Button variant="secondary" disabled={busy} onClick={() => void decide(false)}>Refuse</Button>
              <Button variant="primary" disabled={busy} onClick={() => void decide(true)}>Approve</Button>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            <div className="flex flex-col items-center gap-1.5 border border-border bg-bg px-3.5 py-4">
              <span data-pair-comparison className="font-mono text-[26px] leading-[1.25] text-foreground">{pending.comparison}</span>
              <span className="text-[11.5px] text-text-secondary">Approve only if your phone shows this same code.</span>
            </div>
            <p className="text-[11.5px] leading-[1.5] text-text-secondary">Not your phone? Refuse: the code is spent, and nothing pairs.</p>
            {shown?.limit && <Limit words={shown.limit} />}
            {approveError && <p className="text-[11.5px] leading-[1.5] text-status-error">{approveError}</p>}
          </div>
        </DialogShell>
      )}
    </>
  );
}

/** The limit's words, as Tars gives them: shown while the system's store is no boundary against an agent. */
function Limit({ words }: { words: string }) {
  return (
    <div className="flex items-start gap-3 border border-border bg-secondary px-3 py-2.5">
      <span className="pt-[5px]"><StatusSquare tone="waiting" /></span>
      <div className="flex min-w-0 flex-col gap-[3px]">
        <p className="text-[12px] font-medium text-foreground">What pairing does not protect against here</p>
        <p data-pair-limit className="text-[11.5px] leading-[1.5] text-text-secondary">{words}</p>
      </div>
    </div>
  );
}
