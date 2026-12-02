import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The relay's lists, read where they are read (services/hermes-relay.ts): one that does not hold a list is set aside
 * for the owner, under a name the log gives, and read as empty, where a `null` outbox threw at boot (#734's S2) and an
 * unreadable one was written over by the next queued message.
 *
 * How the read can fail, written before the fix:
 * 1. relay-outbox.json holding `null`: startHermesRelay throws at boot, even with the relay off, and relayStatus throws;
 * 2. holding an object, a number, a string or a boolean: the same, or a length that means nothing;
 * 3. holding text that is not JSON: read as empty, and the next queued message writes over it, the owner's file gone
 *    without a word;
 * 4. set aside under a name nobody is told, deleted, or rewritten in place;
 * 5. said at every read (each status change and each Settings read reads the outbox) instead of once;
 * 6. relay-sent.json, read by the same reader: a `null` throws in relayWasSent (a task's report asks it);
 * 7. a good list, or no file at all, is changed: an aside made, a word logged.
 * 8. (Added by QA after the code, at #736's gate: an aside named without its time passed 1 to 7.) A second list set
 *    aside, in a later run, replaces the first one set aside: the owner's earlier file gone.
 */

import { PRIVATE_DIR } from '../../../electron/constants';

type Relay = typeof import('../../../electron/services/hermes-relay');
let relay: Relay;

const outbox = path.join(PRIVATE_DIR, 'relay-outbox.json');
const sentFile = path.join(PRIVATE_DIR, 'relay-sent.json');
const asides = (file: string) => fs.readdirSync(PRIVATE_DIR).filter(name => name.startsWith(`${path.basename(file)}.unreadable`));

beforeEach(async () => {
  vi.restoreAllMocks();
  fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
  fs.mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
  relay = await import('../../../electron/services/hermes-relay');
});

afterEach(() => {
  relay.stopHermesRelay();
});

describe('the relay outbox that does not hold a list', () => {
  it('1, 4, 5: null is set aside once, said once with the name, and the relay starts', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fs.writeFileSync(outbox, 'null');
    expect(() => relay.startHermesRelay({ enabled: () => false, pollMs: 0 })).not.toThrow();
    expect(relay.relayStatus().waiting).toBe(0);
    expect(relay.relayStatus().waiting).toBe(0);
    const aside = asides(outbox);
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(PRIVATE_DIR, aside[0]), 'utf-8')).toBe('null');
    const said = warn.mock.calls.map(args => args.join(' ')).filter(line => line.includes('relay-outbox.json'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(aside[0]);
  });

  it('2: an object, a number, a string or a boolean, each set aside and read as empty', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    relay.startHermesRelay({ enabled: () => false, pollMs: 0 });
    for (const held of ['{}', '5', '"x"', 'true']) {
      fs.writeFileSync(outbox, held);
      expect(relay.relayStatus().waiting, held).toBe(0);
      const aside = asides(outbox);
      expect(aside, held).toHaveLength(1);
      expect(fs.readFileSync(path.join(PRIVATE_DIR, aside[0]), 'utf-8'), held).toBe(held);
      fs.rmSync(path.join(PRIVATE_DIR, aside[0]));
    }
  });

  it('3: text that is not JSON is kept for the owner, and the next queued message goes to a fresh outbox', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fs.writeFileSync(outbox, '{"waiting": [ oops');
    let on = false;
    relay.startHermesRelay({ enabled: () => on, pollMs: 0 });
    on = true;
    // No Hermes connection is saved: the message waits in the outbox.
    const sent = await relay.relaySend({ text: 'Ready for review', kind: 'report', ref: 'task:t-1a2b3c4d' });
    expect(sent.state).toBe('queued');
    const aside = asides(outbox);
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(PRIVATE_DIR, aside[0]), 'utf-8')).toBe('{"waiting": [ oops');
    expect(JSON.parse(fs.readFileSync(outbox, 'utf-8'))).toHaveLength(1);
  });

  it('6: relay-sent.json holding null is set aside and read as empty', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fs.writeFileSync(sentFile, 'null');
    expect(relay.relayWasSent('task:t-1a2b3c4d')).toBe(false);
    expect(asides(sentFile)).toHaveLength(1);
  });

  it('7: a good list, or no file, is read as it is, with no aside and no word', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    relay.startHermesRelay({ enabled: () => false, pollMs: 0 });
    expect(relay.relayStatus().waiting).toBe(0);
    const entry = { id: 'w1', message: { text: 'x', kind: 'report', ref: 'task:t-1' }, queuedAt: Date.now(), expiresAt: Date.now() + 60_000 };
    fs.writeFileSync(outbox, JSON.stringify([entry]));
    expect(relay.relayStatus().waiting).toBe(1);
    expect(asides(outbox)).toEqual([]);
    expect(warn.mock.calls.filter(args => args.join(' ').includes('relay-'))).toEqual([]);
  });

  it('8: two outboxes set aside one after the other are both kept, each with what it held', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A stand-in clock: the two asides at two distinct times, whatever the machine's own clock does.
    const now = vi.spyOn(Date, 'now');
    relay.startHermesRelay({ enabled: () => false, pollMs: 0 });
    now.mockReturnValue(1_700_000_000_000);
    fs.writeFileSync(outbox, 'null');
    expect(relay.relayStatus().waiting).toBe(0);
    now.mockReturnValue(1_700_000_060_000);
    fs.writeFileSync(outbox, '{}');
    expect(relay.relayStatus().waiting).toBe(0);
    const aside = asides(outbox);
    expect(aside).toHaveLength(2);
    expect(aside.map(name => fs.readFileSync(path.join(PRIVATE_DIR, name), 'utf-8')).sort()).toEqual(['null', '{}']);
  });
});
