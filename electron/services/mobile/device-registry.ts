import * as crypto from 'crypto';
import type { SealedRead } from '../sealed-store';
import { b64u, pointOf } from './pair-crypto';

/**
 * The paired phones and the Mac's pairing key (reports/mobile/PLAN.md § 2.2 steps 7 to 9; the Audit's M2).
 *
 * One sealed file (services/sealed-store.ts): `~/.tars-private` is not closed to an agent of the same user, so a
 * plain record would let an agent append its own phone. Sealed, a record added by hand, a key swapped or a
 * `revokedAt` removed no longer opens, and is refused with why; the window says so, and "Forget all phones" starts
 * again with a new Mac key. What sealing does not stop: an older sealed copy put back (a revoked phone back), and,
 * where the system's store is no boundary against an agent (below), an agent that seals a record of its own.
 *
 * The Mac's pairing key (P-256) is made once, inside the sealed record: every phone pinned it at pairing.
 */

export type MobileRight = 'read' | 'write' | 'answer';
export const MOBILE_RIGHTS: readonly MobileRight[] = ['read', 'write', 'answer'];
export const MAX_DEVICES = 3;
/** A phone unused this long lapses and pairs again (the owner's decision of 02/12). */
export const LAPSE_MS = 30 * 24 * 60 * 60 * 1000;
/** How often a phone's last use is written: not at every request. */
const TOUCH_EVERY_MS = 60_000;

export interface MobileDevice {
  id: string;
  name: string;
  platform: 'ios' | 'android';
  /** The keys' 65-byte points, base64url. */
  readKey: string;
  actKey: string;
  pushToken?: string;
  rights: MobileRight[];
  pairedAt: number;
  lastSeenAt: number;
  revokedAt?: number;
}

export type NewDevice = Omit<MobileDevice, 'id' | 'pairedAt' | 'lastSeenAt' | 'revokedAt'>;

interface Registry {
  v: 1;
  /** The Mac's pairing key, PKCS#8 DER, base64. */
  mac: { pkcs8: string };
  devices: MobileDevice[];
}

export interface SealedFile {
  write(value: string): { ok: true } | { ok: false; why: string };
  read(): SealedRead;
}

/**
 * Said on Settings, Remote access and on each approval sheet while the system's store is no boundary against an agent:
 * everywhere until the fuses PR (#729) is in and measured on macOS, and on Windows (DPAPI) and Linux (libsecret)
 * always (the sealed store's own header; the owner's decision of 02/12; the Audit's S14).
 */
export const STORE_LIMIT_WORDS = 'On this computer, the store that keeps your paired phones is not protected from your agents. '
  + 'An agent could add a phone of its own, and through it approve other agents\' permission requests and send messages '
  + 'your agents take as yours. It could also answer as this computer, or send notifications to your phone.';

const ID = /^dv_[A-Za-z0-9_-]{12}$/;

function isRegistry(v: unknown): v is Registry {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<Registry>;
  if (r.v !== 1 || !r.mac || typeof r.mac.pkcs8 !== 'string' || !Array.isArray(r.devices)) return false;
  return r.devices.every((d) => d && typeof d === 'object'
    && typeof d.id === 'string' && ID.test(d.id)
    && typeof d.name === 'string' && d.name.length > 0 && d.name.length <= 64
    && (d.platform === 'ios' || d.platform === 'android')
    && b64u.decode(d.readKey, 65) !== null && b64u.decode(d.actKey, 65) !== null
    && Array.isArray(d.rights) && d.rights.every((x) => MOBILE_RIGHTS.includes(x))
    && Number.isFinite(d.pairedAt) && Number.isFinite(d.lastSeenAt)
    && (d.revokedAt === undefined || Number.isFinite(d.revokedAt))
    && (d.pushToken === undefined || typeof d.pushToken === 'string'));
}

const newMacKey = (): string =>
  crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

export function deviceRegistry(store: SealedFile, opts: { now: () => number; lapseMs?: number; max?: number }) {
  const lapseMs = opts.lapseMs ?? LAPSE_MS;
  const max = opts.max ?? MAX_DEVICES;

  function load(): { ok: true; reg: Registry | null } | { ok: false; why: string } {
    const read = store.read();
    if (!read.ok) return read;
    if (read.value === null) return { ok: true, reg: null };
    try {
      const parsed: unknown = JSON.parse(read.value);
      if (isRegistry(parsed)) return { ok: true, reg: parsed };
    } catch {
      // Not JSON: the same answer as a record in another form.
    }
    return { ok: false, why: 'The paired phones\' record is not in the form Tars writes, so it is not read.' };
  }

  const live = (d: MobileDevice, now: number) => d.revokedAt === undefined && now - d.lastSeenAt <= lapseMs;

  /** The record to change: the one on disk, or a new one when there is none. Never one that could not be read. */
  function current(): { ok: true; reg: Registry } | { ok: false; why: string } {
    const loaded = load();
    if (!loaded.ok) return loaded;
    return { ok: true, reg: loaded.reg ?? { v: 1, mac: { pkcs8: newMacKey() }, devices: [] } };
  }

  return {
    /** The phones that answer now: neither revoked nor lapsed. */
    active(): { ok: true; devices: MobileDevice[] } | { ok: false; why: string } {
      const loaded = load();
      if (!loaded.ok) return loaded;
      const now = opts.now();
      return { ok: true, devices: (loaded.reg?.devices ?? []).filter((d) => live(d, now)) };
    },

    /** A phone whatever its standing (revoked and lapsed ones too), for its proof to be checked before it is told. */
    lookup(id: string): MobileDevice | undefined {
      const loaded = load();
      return loaded.ok && loaded.reg ? loaded.reg.devices.find((d) => d.id === id) : undefined;
    },

    find(id: string): MobileDevice | undefined {
      const loaded = load();
      if (!loaded.ok || !loaded.reg) return undefined;
      const now = opts.now();
      return loaded.reg.devices.find((d) => d.id === id && live(d, now));
    },

    /** The Mac's pairing key, made and sealed the first time it is asked for. */
    macKey(): { ok: true; privateKey: crypto.KeyObject; point: Buffer } | { ok: false; why: string } {
      const got = current();
      if (!got.ok) return got;
      const loaded = load();
      if (loaded.ok && loaded.reg === null) {
        const saved = store.write(JSON.stringify(got.reg));
        if (!saved.ok) return saved;
      }
      const privateKey = crypto.createPrivateKey({ key: Buffer.from(got.reg.mac.pkcs8, 'base64'), format: 'der', type: 'pkcs8' });
      return { ok: true, privateKey, point: pointOf(privateKey) };
    },

    add(device: NewDevice): { ok: true; device: MobileDevice } | { ok: false; why: string } {
      const got = current();
      if (!got.ok) return got;
      const now = opts.now();
      const kept = got.reg.devices.filter((d) => live(d, now));
      if (kept.length >= max) return { ok: false, why: `${max} phones are paired: revoke one first.` };
      const added: MobileDevice = { ...device, rights: [...device.rights], id: `dv_${b64u.encode(crypto.randomBytes(9))}`, pairedAt: now, lastSeenAt: now };
      const saved = store.write(JSON.stringify({ ...got.reg, devices: [...kept, added] }));
      return saved.ok ? { ok: true, device: added } : saved;
    },

    revoke(id: string): { ok: true } | { ok: false; why: string } {
      const got = current();
      if (!got.ok) return got;
      const now = opts.now();
      if (!got.reg.devices.some((d) => d.id === id && d.revokedAt === undefined)) return { ok: false, why: 'No such phone.' };
      const devices = got.reg.devices.map((d) => (d.id === id ? { ...d, revokedAt: now } : d));
      return store.write(JSON.stringify({ ...got.reg, devices }));
    },

    /** Every phone forgotten and a new Mac key, even when the record could not be read. */
    forgetAll(): { ok: true } | { ok: false; why: string } {
      return store.write(JSON.stringify({ v: 1, mac: { pkcs8: newMacKey() }, devices: [] } satisfies Registry));
    },

    /** A phone's last use, written at most once a minute. */
    touch(id: string): void {
      const loaded = load();
      if (!loaded.ok || !loaded.reg) return;
      const now = opts.now();
      const d = loaded.reg.devices.find((x) => x.id === id && live(x, now));
      if (!d || now - d.lastSeenAt < TOUCH_EVERY_MS) return;
      store.write(JSON.stringify({ ...loaded.reg, devices: loaded.reg.devices.map((x) => (x.id === id ? { ...x, lastSeenAt: now } : x)) }));
    },
  };
}

export type DeviceRegistry = ReturnType<typeof deviceRegistry>;
