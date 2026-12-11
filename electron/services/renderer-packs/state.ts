/**
 * The highest pack seq accepted for each app version (BAC-682, DESIGN-B §5, anti-rollback), kept in
 * `~/.tars-private/renderer-packs/state.json` (0600), where no agent is handed it. A bypass agent of the same account
 * can still write it like any file, and so lower it (SECURITY-PLAN G4): what this run holds in memory never goes down,
 * and a file that cannot be read is said, not silently taken for empty.
 */
import fs from 'node:fs';
import path from 'node:path';

export function createPackState(file: string) {
  const held = new Map<string, number>();
  let problem: string | undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { highest?: Record<string, unknown> };
    for (const [version, seq] of Object.entries(raw.highest ?? {})) {
      if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0) held.set(version, seq);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') problem = `${file} could not be read: packs older than the ones accepted before may be offered again`;
  }
  const write = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ highest: Object.fromEntries(held) }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    /** The highest seq accepted for this app version, by this run or a former one; 0 for none. */
    highest(appVersion: string): number {
      return held.get(appVersion) ?? 0;
    },
    /** A pack of this seq was accepted: the highest rises, never falls, and is written. */
    accepted(appVersion: string, seq: number): void {
      if (seq <= (held.get(appVersion) ?? 0)) return;
      held.set(appVersion, seq);
      write();
    },
    problem(): string | undefined {
      return problem;
    },
  };
}
