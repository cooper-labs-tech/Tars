import * as fs from 'fs';
import * as path from 'path';

/**
 * A file Tars could not read, set aside beside it before anything is written over it: one rule and one name for every
 * store that keeps its file as it was (agents.json since 2.0.7). Not for the stores that move a broken file aside and
 * carry on with a fresh one (agent-inbox.ts, settings-secrets.ts).
 *
 * - `bytes` exactly as read, at 0600, under `<file name>.unreadable-<ISO time, ':' and '.' as '-'>` beside `file`: the
 *   time alone, never a word of the content.
 * - Never over what holds that name, nor through a link planted there, dangling or not: the exclusive create refuses
 *   both, and the name takes `-2`, `-3`.
 * - The same bytes already set aside are that copy, at any time: the same broken file read again, or at the next
 *   launch, is kept once. Only a regular file of this name counts; a link there could change under it.
 *
 * Answers the copy's whole path. Throws what the folder or the write throws, for the caller to say.
 */
export function setAsideCopy(file: string, bytes: Buffer, now: Date = new Date()): string {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.unreadable-`;
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(prefix) && holds(path.join(dir, name), bytes)) return path.join(dir, name);
  }
  const base = `${file}.unreadable-${now.toISOString().replace(/[:.]/g, '-')}`;
  for (let n = 1; ; n += 1) {
    const copy = n === 1 ? base : `${base}-${n}`;
    try {
      fs.writeFileSync(copy, bytes, { flag: 'wx', mode: 0o600 });
      return copy;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

/** Whether this entry is a regular file holding exactly these bytes. One it cannot read is not: a new copy is made. */
function holds(entry: string, bytes: Buffer): boolean {
  try {
    const stat = fs.lstatSync(entry);
    return stat.isFile() && stat.size === bytes.length && fs.readFileSync(entry).equals(bytes);
  } catch {
    return false;
  }
}
