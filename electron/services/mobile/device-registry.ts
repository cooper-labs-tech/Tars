import * as crypto from 'crypto';
import type { SealedFileSteps } from '../sealed-store';
import { b64u, pointOf } from './pair-crypto';

/**
 * The paired phones and the Mac's pairing key (reports/mobile/PLAN.md § 2.2 steps 7 to 9; the Audit's M2).
 *
 * One sealed file (services/sealed-store.ts): `~/.tars-private` is not closed to an agent of the same user, so a
 * plain record would let an agent append its own phone. Sealed, a record added by hand, a key swapped or a
 * `revokedAt` removed no longer opens, and is refused with why; the window says so, and "Forget all phones" starts
 * again with a new Mac key. The sealed store refuses a file edited since it sealed it (its digest, sealed with the
 * value), so the record keeps no digest of its own.
 *
 * Each write raises the record's generation, and Tars keeps the highest it read or wrote in this run, reading the record
 * once as it starts (mobile-service.ts): an older sealed copy put back after that is refused with why (S15), and the
 * words point to "Forget all phones", never a restart, which would read the older copy. Across a restart it still
 * opens, but the phones see it: the record's count of revocations, raised by one by the window's revoke and by nothing
 * else, is signed into every answer (pair-crypto.ts), and a phone that saw a revoke refuses a count below it (the
 * Audit's M14; the app pins it from PR 6). And where the system's store is no boundary against an agent (below), an
 * agent can seal a record of its own.
 *
 * The Mac's pairing key (P-256) is made once, inside the sealed record: every phone pinned it at pairing.
 *
 * The seal is async (safeStorage's async calls, the Audit's section 3 on Electron 45), so each step takes one turn on
 * the sealed file and reads, changes and writes the record inside it: a touch that read the record can no longer write
 * its older copy over a revoke made meanwhile. A store that cannot open the record for now says so (`temporary`), and
 * no step writes over a record it could not open; only "Forget all phones", the owner's choice, writes a new one.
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
  /** Raised at every write, never below the write's time in ms. */
  gen: number;
  /**
   * The count of revocations: raised by one by the window's revoke, and by nothing else (a touch, a pairing, a phone's
   * own unpair and a lapse leave it); 0 in a new record. Signed into every answer, so a phone that saw a revoke
   * refuses a record from before it (M14, N25).
   */
  revocations: number;
  /** The Mac's pairing key, PKCS#8 DER, base64. */
  mac: { pkcs8: string };
  devices: MobileDevice[];
}

/** The sealed file, each step of the registry taken in its turn (sealed-store.ts `exclusive`). */
export interface SealedFile {
  exclusive<T>(fn: (file: SealedFileSteps) => Promise<T>): Promise<T>;
}

/** A refusal, `temporary` when the system's store could not open the record for now (a locked keychain). */
type Refused = { ok: false; why: string; temporary?: true };

/**
 * Said on Settings, Remote access and on each approval sheet while the system's store is no boundary against an agent:
 * everywhere until the fuses PR (#729) is in and measured on macOS, and on Windows (DPAPI) and Linux (libsecret)
 * always (the sealed store's own header; the owner's decision of 02/12; the Audit's S14).
 */
export const STORE_LIMIT_WORDS = 'On this computer, the store that keeps your paired phones is not protected from your agents. '
  + 'An agent could add a phone of its own, and through it approve other agents\' permission requests and send messages '
  + 'your agents take as yours. It could also answer as this computer, or send notifications to your phone.';

const ID = /^dv_[A-Za-z0-9_-]{12}$/;

/** A push token as its store issues it: hex for APNs, FCM's own characters for Android (the Audit's N13 of #747). */
export function pushTokenOk(platform: MobileDevice['platform'], token: unknown): token is string {
  return typeof token === 'string' && (platform === 'ios' ? /^[0-9A-Fa-f]{64,200}$/ : /^[A-Za-z0-9_:-]{32,512}$/).test(token);
}

function isDevice(v: unknown): v is MobileDevice {
  if (!v || typeof v !== 'object') return false;
  const d = v as MobileDevice;
  return typeof d.id === 'string' && ID.test(d.id)
    && typeof d.name === 'string' && d.name.length > 0 && d.name.length <= 64
    && (d.platform === 'ios' || d.platform === 'android')
    && b64u.decode(d.readKey, 65) !== null && b64u.decode(d.actKey, 65) !== null
    && Array.isArray(d.rights) && d.rights.every((x) => MOBILE_RIGHTS.includes(x))
    && Number.isFinite(d.pairedAt) && Number.isFinite(d.lastSeenAt)
    && (d.revokedAt === undefined || Number.isFinite(d.revokedAt))
    && (d.pushToken === undefined || pushTokenOk(d.platform, d.pushToken));
}

function isRegistry(v: unknown): v is Registry {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<Registry>;
  if (r.v !== 1 || !Number.isSafeInteger(r.gen) || (r.gen as number) < 1) return false;
  if (!Number.isSafeInteger(r.revocations) || (r.revocations as number) < 0) return false;
  if (!r.mac || typeof r.mac.pkcs8 !== 'string' || !Array.isArray(r.devices)) return false;
  return r.devices.every(isDevice);
}

/** The record, when it is in the form Tars writes; null otherwise. */
function openedText(text: string): Registry | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRegistry(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const newMacKey = (): string =>
  crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

const NOT_THE_FORM = 'The paired phones\' record is not in the form Tars writes, so it is not read.';
/** Never "restart": a restart reads the older copy, and brings back a phone revoked since (the Audit's N18 on #747). */
const OLDER = 'The paired phones\' record is older than the one Tars last read or wrote: an earlier copy was put back in '
  + 'its place, so it is not read. Choose Forget all phones, then pair your phones again.';

export function deviceRegistry(store: SealedFile, opts: { now: () => number; lapseMs?: number; max?: number }) {
  const lapseMs = opts.lapseMs ?? LAPSE_MS;
  const max = opts.max ?? MAX_DEVICES;
  /**
   * The highest generation read or written in this run: a record below it is an older copy put back. Read and set
   * only inside a turn on the file (`store.exclusive`), so a read and the write after it are never split by another
   * step's (the Audit's condition 1 on the async seal).
   */
  let highest = 0;

  async function load(f: SealedFileSteps): Promise<{ ok: true; reg: Registry | null } | Refused> {
    const read = await f.read();
    if (!read.ok) return read;
    if (read.value === null) return { ok: true, reg: null };
    const reg = openedText(read.value);
    if (!reg) return { ok: false, why: NOT_THE_FORM };
    if (reg.gen < highest) return { ok: false, why: OLDER };
    highest = reg.gen;
    return { ok: true, reg };
  }

  /**
   * Writes the record under a generation above every one this run saw, and never below the write's time in ms: after a
   * restart, a record Tars could not read (damaged, or put back) was written earlier, so a write goes above it too.
   */
  async function save(f: SealedFileSteps, reg: Registry): Promise<{ ok: true } | Refused> {
    const gen = Math.max(highest + 1, Math.floor(opts.now()));
    const saved = await f.write(JSON.stringify({ v: 1, gen, revocations: reg.revocations, mac: reg.mac, devices: reg.devices }));
    if (saved.ok) highest = gen;
    return saved;
  }

  const fresh = (): Registry => ({ v: 1, gen: 0, revocations: 0, mac: { pkcs8: newMacKey() }, devices: [] });

  const live = (d: MobileDevice, now: number) => d.revokedAt === undefined && now - d.lastSeenAt <= lapseMs;

  /** The record to change: the one on disk, or a new one when there is none. Never one that could not be read. */
  async function current(f: SealedFileSteps): Promise<{ ok: true; reg: Registry } | Refused> {
    const loaded = await load(f);
    if (!loaded.ok) return loaded;
    return { ok: true, reg: loaded.reg ?? fresh() };
  }

  /** A phone ended, by the owner's revoke or its own unpair; the count of revocations raised by `raise`. */
  const end = (id: string, raise: 0 | 1): Promise<{ ok: true } | Refused> => store.exclusive(async (f) => {
    const got = await current(f);
    if (!got.ok) return got;
    const now = opts.now();
    if (!got.reg.devices.some((d) => d.id === id && d.revokedAt === undefined)) return { ok: false, why: 'No such phone.' };
    const devices = got.reg.devices.map((d) => (d.id === id ? { ...d, revokedAt: now } : d));
    return save(f, { ...got.reg, revocations: got.reg.revocations + raise, devices });
  });

  return {
    /** The phones that answer now: neither revoked nor lapsed. */
    active: (): Promise<{ ok: true; devices: MobileDevice[] } | Refused> => store.exclusive(async (f) => {
      const loaded = await load(f);
      if (!loaded.ok) return loaded;
      const now = opts.now();
      return { ok: true, devices: (loaded.reg?.devices ?? []).filter((d) => live(d, now)) };
    }),

    /** A phone whatever its standing (revoked and lapsed ones too), for its proof to be checked before it is told. */
    lookup: (id: string): Promise<MobileDevice | undefined> => store.exclusive(async (f) => {
      const loaded = await load(f);
      return loaded.ok && loaded.reg ? loaded.reg.devices.find((d) => d.id === id) : undefined;
    }),

    find: (id: string): Promise<MobileDevice | undefined> => store.exclusive(async (f) => {
      const loaded = await load(f);
      if (!loaded.ok || !loaded.reg) return undefined;
      const now = opts.now();
      return loaded.reg.devices.find((d) => d.id === id && live(d, now));
    }),

    /**
     * The Mac's pairing key, made and sealed the first time it is asked for (no record at all, never one that could
     * not be opened), with the record's count of revocations from the same read: an answer is signed with both.
     */
    macKey: (): Promise<{ ok: true; privateKey: crypto.KeyObject; point: Buffer; revocations: number } | Refused> => store.exclusive(async (f) => {
      const loaded = await load(f);
      if (!loaded.ok) return loaded;
      let reg = loaded.reg;
      if (!reg) {
        reg = fresh();
        const saved = await save(f, reg);
        if (!saved.ok) return saved;
      }
      const privateKey = crypto.createPrivateKey({ key: Buffer.from(reg.mac.pkcs8, 'base64'), format: 'der', type: 'pkcs8' });
      return { ok: true as const, privateKey, point: pointOf(privateKey), revocations: reg.revocations };
    }),

    add: (device: NewDevice): Promise<{ ok: true; device: MobileDevice } | Refused> => store.exclusive(async (f) => {
      const got = await current(f);
      if (!got.ok) return got;
      const now = opts.now();
      const kept = got.reg.devices.filter((d) => live(d, now));
      if (kept.length >= max) return { ok: false as const, why: `${max} phones are paired: revoke one first.` };
      const added: MobileDevice = { ...device, rights: [...device.rights], id: `dv_${b64u.encode(crypto.randomBytes(9))}`, pairedAt: now, lastSeenAt: now };
      if (!isDevice(added)) return { ok: false as const, why: 'This phone\'s name, keys or push token are not in the form Tars keeps.' };
      const saved = await save(f, { ...got.reg, devices: [...kept, added] });
      return saved.ok ? { ok: true as const, device: added } : saved;
    }),

    /** The owner's revoke, in the window (`mobile:revoke`): the phone ends, and the count of revocations goes up by one. */
    revoke(id: string): Promise<{ ok: true } | Refused> {
      return end(id, 1);
    },

    /**
     * The phone unpairs itself (`DELETE /device`): it ends, and the count stays. Its keys go with its app, never
     * exportable, so a record that brings its entry back brings back nobody who can sign (the Audit, on the plan).
     * Also a pairing that ended while its phone was added (pairing-window.ts).
     */
    unpair(id: string): Promise<{ ok: true } | Refused> {
      return end(id, 0);
    },

    /** Every phone forgotten and a new Mac key, even when the record could not be read: the owner's own choice. */
    forgetAll: (): Promise<{ ok: true } | Refused> => store.exclusive((f) => save(f, fresh())),

    /**
     * A phone's last use, written at most once a minute, and its standing read in the same turn: a request's act
     * starts right after the turn that read its phone live, so a revoke queued after the proof's check, or "Forget all
     * phones", ends it before it acts (the Audit's S1 on #803). `unknown`: the record could not be read, or no longer
     * holds the phone.
     */
    touch: (id: string): Promise<'live' | 'revoked' | 'lapsed' | 'unknown'> => store.exclusive(async (f) => {
      const loaded = await load(f);
      if (!loaded.ok || !loaded.reg) return 'unknown';
      const now = opts.now();
      const d = loaded.reg.devices.find((x) => x.id === id);
      if (!d) return 'unknown';
      if (d.revokedAt !== undefined) return 'revoked';
      if (!live(d, now)) return 'lapsed';
      if (now - d.lastSeenAt >= TOUCH_EVERY_MS) {
        await save(f, { ...loaded.reg, devices: loaded.reg.devices.map((x) => (x.id === id ? { ...x, lastSeenAt: now } : x)) });
      }
      return 'live';
    }),
  };
}

export type DeviceRegistry = ReturnType<typeof deviceRegistry>;
