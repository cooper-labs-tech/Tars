/**
 * The paired phones' event stream, `GET /api/mobile/v1/events` (reports/mobile/PLAN.md § 2.2 step 6, PR 3; the Audit's
 * M7, M11 and M14). A signature covers one request and one body, and a stream's body never ends, so the stream carries
 * no content: each event is the name of what changed (`state`, `asks`, `questions`, `inbox`, `thread <id>`), and the
 * phone fetches the rest through answers the Mac signs. An event added on the way only makes a phone fetch.
 *
 * - The phone's proof is checked when the stream opens (mobile-http.ts); the 200 that opens it is not signed.
 * - A stream closes at its phone's end: the window's revoke (once every open stream is told, so the phones on it fetch
 *   and pin the new count at once), the phone's own unpair, its lapse (seen at each heartbeat), "Forget all phones".
 * - At most 2 streams per phone: a third closes the oldest (a phone whose connection dropped opens another before the
 *   old one is seen to close).
 * - A burst of one change is one event now and one at the end of the second, whatever the count in between; a change
 *   of another name is not held back by it.
 * - A heartbeat, a comment line, keeps a quiet stream open.
 */

export const HEARTBEAT_MS = 25_000;
const QUIET_MS = 1_000;
const PER_PHONE = 2;
const NAME = /^(state|asks|questions|inbox|thread [A-Za-z0-9_-]{1,64})$/;

/** The part of an HTTP response a stream writes to. */
export interface EventSink {
  writeHead(status: number, headers: Record<string, string>): unknown;
  write(chunk: string): unknown;
  end(): unknown;
  on(event: 'close' | 'error', listener: () => void): unknown;
}

interface Stream { deviceId: string; sink: EventSink }

export function mobileEvents(deps: { live(deviceId: string): boolean; after(ms: number, fn: () => void): unknown }) {
  const streams: Stream[] = [];
  /** The names written in the last second, each with whether it changed again since. */
  const quiet = new Map<string, boolean>();

  const drop = (s: Stream) => {
    const i = streams.indexOf(s);
    if (i >= 0) streams.splice(i, 1);
  };
  const close = (s: Stream) => {
    drop(s);
    s.sink.end();
  };
  const send = (chunk: string) => {
    for (const s of [...streams]) s.sink.write(chunk);
  };
  const write = (what: string) => {
    send(`data: ${what}\n\n`);
    quiet.set(what, false);
    deps.after(QUIET_MS, () => {
      const again = quiet.get(what);
      quiet.delete(what);
      if (again) write(what);
    });
  };

  return {
    /** A phone whose proof held opens a stream on `sink`. */
    open(deviceId: string, sink: EventSink): void {
      if (!deps.live(deviceId)) {
        sink.end();
        return;
      }
      const mine = streams.filter((s) => s.deviceId === deviceId);
      for (const s of mine.slice(0, Math.max(0, mine.length - PER_PHONE + 1))) close(s);
      sink.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      sink.write(':\n\n');
      const s = { deviceId, sink };
      streams.push(s);
      // The phone went away, or its connection failed: the stream is written no more.
      sink.on('close', () => drop(s));
      sink.on('error', () => drop(s));
    },

    /** Tell every open stream that `what` changed. False, and nothing written, for anything but a name. */
    announce(what: string): boolean {
      if (!NAME.test(what)) return false;
      if (quiet.has(what)) quiet.set(what, true);
      else write(what);
      return true;
    },

    /** Close the streams of every phone no longer live: revoked, unpaired, lapsed. */
    check(): void {
      const live = new Map<string, boolean>();
      for (const s of [...streams]) {
        if (!live.has(s.deviceId)) live.set(s.deviceId, deps.live(s.deviceId));
        if (!live.get(s.deviceId)) close(s);
      }
    },

    /** The heartbeat: a phone that lapsed since is seen, and every other stream gets a comment line. */
    tick(): void {
      this.check();
      send(':\n\n');
    },

    /** "Forget all phones": every stream closes. */
    closeAll(): void {
      for (const s of [...streams]) close(s);
    },

    count(): number {
      return streams.length;
    },
  };
}

export type MobileEvents = ReturnType<typeof mobileEvents>;
