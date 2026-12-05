/**
 * A paired phone's event stream, `GET /api/mobile/v1/events` (electron/services/mobile/mobile-events.ts;
 * reports/mobile/PLAN.md section 2.2 step 6 and PR 3; the Audit's M7, M11 and M14). Written before the code, failures first.
 *
 * A signature covers one request and one body, never a stream that does not end, so the stream carries no content: each
 * event names what changed, and the phone fetches it through answers the Mac signs.
 *
 * How the code can fail:
 *  1. An event carries content: anything but `state`, `asks`, `questions`, `inbox` or `thread <id>` is written, or an
 *     id that is not a plain id (a line break in it would start a second event of its own).
 *  2. A change is not announced to every open stream: the other phones of a revoke never pin the new count (M14).
 *  3. A stream outlives its phone: still open after the window's revoke (once the change is announced), the phone's own
 *     unpair, its lapse (checked on each tick), or "Forget all phones".
 *  4. A stream that closed (the phone went away) is still written to, or still counted.
 *  5. One phone holds streams without end: past 2, the oldest closes.
 *  6. A burst of the same change is written as a burst: within a second, one event now and one at the end of the
 *     second, whatever the count of changes in between; a change of another kind is not held back by it.
 *  7. The stream is not `text/event-stream`, or may be cached or sniffed.
 *  8. The heartbeat that keeps a quiet stream open carries content: it is a comment line, nothing else.
 *  9. (safeStorage's async calls, the Audit's section 3 on Electron 45; written before the code, on 2026-12-06.) A
 *     phone's standing is read from the registry asynchronously: an open or a check that does not wait for it takes
 *     the pending answer for "live", so a revoked, unpaired or lapsed phone keeps its stream, or opens one.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { mobileEvents, type EventSink } from '../../../../electron/services/mobile/mobile-events';

class Sink implements EventSink {
  status = 0;
  headers: Record<string, string> = {};
  written = '';
  ended = false;
  private onClose: Array<() => void> = [];
  writeHead(status: number, headers: Record<string, string>) { this.status = status; this.headers = headers; return this; }
  write(chunk: string) { if (this.ended) throw new Error('written after its end'); this.written += chunk; return true; }
  end() { this.ended = true; for (const f of this.onClose.splice(0)) f(); }
  on(event: 'close', f: () => void) { if (event === 'close') this.onClose.push(f); return this; }
  /** The phone went away. */
  drop() { for (const f of this.onClose.splice(0)) f(); }
  /** The events written, without the comment lines. */
  events() { return this.written.split('\n\n').filter(Boolean).map((b) => b.split('\n').filter((l) => !l.startsWith(':')).join('\n')).filter(Boolean); }
}

function harness() {
  let t = 1_000_000;
  const timers: Array<{ at: number; fn: () => void; done: boolean }> = [];
  const live = new Set<string>(['dv_a', 'dv_b']);
  const ev = mobileEvents({
    // The registry answers after a wait (item 9).
    live: async (id) => { await new Promise((r) => setTimeout(r, 1)); return live.has(id); },
    after: (ms, fn) => { const timer = { at: t + ms, fn, done: false }; timers.push(timer); return () => { timer.done = true; }; },
  });
  const advance = (ms: number) => {
    t += ms;
    for (const timer of timers) if (!timer.done && timer.at <= t) { timer.done = true; timer.fn(); }
  };
  return { ev, live, advance };
}

describe('the phones\' event stream', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => { h = harness(); });

  it('1. only the names of what changed are written, never content', async () => {
    const a = new Sink();
    await h.ev.open('dv_a', a);
    for (const what of ['state', 'asks', 'questions', 'inbox', 'thread 6f1c2a9e-3b4d-4e5f-8a9b-0c1d2e3f4a5b']) {
      expect(h.ev.announce(what), what).toBe(true);
    }
    for (const bad of ['approve the pairing', 'thread ', 'thread a b', 'thread a\ndata: approve', 'state\n\ndata: x', 'State', '', `thread ${'x'.repeat(200)}`]) {
      expect(h.ev.announce(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(a.events()).toEqual(['data: state', 'data: asks', 'data: questions', 'data: inbox', 'data: thread 6f1c2a9e-3b4d-4e5f-8a9b-0c1d2e3f4a5b']);
  });

  it('2, 3. a revoke is announced to every open stream, then the revoked phone\'s stream closes', async () => {
    const a = new Sink();
    const b = new Sink();
    await h.ev.open('dv_a', a);
    await h.ev.open('dv_b', b);
    h.live.delete('dv_b');
    h.ev.announce('state');
    await h.ev.check();
    expect(a.events()).toEqual(['data: state']);
    expect(a.ended).toBe(false);
    expect(b.ended).toBe(true);
    expect(h.ev.count()).toBe(1);
  });

  it('3. a lapse is seen on a tick, and "forget all" closes every stream', async () => {
    const a = new Sink();
    const b = new Sink();
    await h.ev.open('dv_a', a);
    await h.ev.open('dv_b', b);
    h.live.delete('dv_a');
    await h.ev.tick();
    expect(a.ended).toBe(true);
    expect(b.ended).toBe(false);
    h.ev.closeAll();
    expect(b.ended).toBe(true);
    expect(h.ev.count()).toBe(0);
  });

  it('3. a phone no longer live cannot open a stream', async () => {
    const c = new Sink();
    await h.ev.open('dv_gone', c);
    expect(c.ended).toBe(true);
    expect(c.status).toBe(0);
    expect(h.ev.count()).toBe(0);
  });

  it('4. a stream the phone left is written no more, and not counted', async () => {
    const a = new Sink();
    await h.ev.open('dv_a', a);
    a.drop();
    expect(h.ev.count()).toBe(0);
    h.ev.announce('asks');
    await expect(h.ev.tick()).resolves.toBeUndefined();
    expect(a.events()).toEqual([]);
  });

  it('5. past 2 streams for one phone, the oldest closes', async () => {
    const s = [new Sink(), new Sink(), new Sink()];
    for (const x of s) await h.ev.open('dv_a', x);
    expect(s.map((x) => x.ended)).toEqual([true, false, false]);
    expect(h.ev.count()).toBe(2);
  });

  it('6. a burst of one change is one event now and one at the end of the second; another change is not held back', async () => {
    const a = new Sink();
    await h.ev.open('dv_a', a);
    for (let i = 0; i < 20; i++) h.ev.announce('state');
    h.ev.announce('asks');
    expect(a.events()).toEqual(['data: state', 'data: asks']);
    h.advance(1_000);
    expect(a.events()).toEqual(['data: state', 'data: asks', 'data: state']);
    h.advance(5_000);
    expect(a.events()).toEqual(['data: state', 'data: asks', 'data: state']);
    h.ev.announce('state');
    expect(a.events()).toEqual(['data: state', 'data: asks', 'data: state', 'data: state']);
  });

  it('7, 8. an event stream, never cached nor sniffed, whose heartbeat is a comment', async () => {
    const a = new Sink();
    await h.ev.open('dv_a', a);
    expect(a.status).toBe(200);
    expect(a.headers['Content-Type']).toBe('text/event-stream');
    expect(a.headers['Cache-Control']).toBe('no-store');
    expect(a.headers['X-Content-Type-Options']).toBe('nosniff');
    await h.ev.tick();
    expect(a.written.length).toBeGreaterThan(0);
    for (const line of a.written.split('\n').filter(Boolean)) expect(line.startsWith(':'), line).toBe(true);
    expect(a.events()).toEqual([]);
  });
});
