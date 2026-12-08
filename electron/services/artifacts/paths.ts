/**
 * The logical path of a file in a published version (§4.4 of the artifacts plan, U1).
 *
 * A logical path is a key in the store, a URL path under tars-artifact://<id>/v<n>/, and, once exports come (A3), a
 * file written on the user's disk on macOS, Windows or Linux. So it is refused when any one of the three could not
 * write it, or could read it as somewhere else: always relative, POSIX separators only, no `.` or `..` segment, no
 * empty segment, no control character, at most 255 bytes, no Windows reserved name or character, no segment ending
 * in a dot or a space, and not under Tars's own `~tars/`. Within a version, no two paths may name the same file on a
 * system that ignores case or normalizes Unicode.
 */

const MAX_BYTES = 255;
/** CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9, alone or before an extension, in any case. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
/** What Windows refuses in a name, beside the separators and the control characters. */
const WINDOWS_REFUSES = /[<>:"|?*]/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Why this path may not name a file of a version, or null when it may. */
export function logicalPathProblem(p: string): string | null {
  if (typeof p !== 'string' || p.length === 0) return 'a file path must be a non-empty text';
  if (CONTROL.test(p)) return `${JSON.stringify(p)} holds a control character`;
  if (p.includes('\\')) return `${JSON.stringify(p)} holds a backslash: separate folders with /`;
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return `${JSON.stringify(p)} is absolute: name the file from the artifact's own folder`;
  if (Buffer.byteLength(p, 'utf8') > MAX_BYTES) return `${JSON.stringify(p.slice(0, 40))}... is longer than ${MAX_BYTES} bytes`;
  if (p === '~tars' || p.startsWith('~tars/')) return `${JSON.stringify(p)} starts with ~tars/, which is Tars's own`;
  for (const segment of p.split('/')) {
    if (segment === '') return `${JSON.stringify(p)} has an empty folder name (a // or a / at its end)`;
    if (segment === '.' || segment === '..') return `${JSON.stringify(p)} has a "${segment}" in it: name the file by its plain path`;
    if (WINDOWS_REFUSES.test(segment)) return `${JSON.stringify(p)} holds one of < > : " | ? *, which Windows cannot write`;
    if (/[. ]$/.test(segment)) return `${JSON.stringify(p)} has a name ending in a dot or a space, which Windows drops`;
    if (RESERVED.test(segment)) return `${JSON.stringify(p)} uses ${segment}, a name Windows reserves`;
  }
  return null;
}

/** The key two paths share when one system would take them for the same file. */
export function pathKey(p: string): string {
  return p.normalize('NFC').toLowerCase();
}

/** Why these paths may not make one version, or null when they may. */
export function versionPathsProblem(paths: string[]): string | null {
  if (paths.length === 0) return 'a version needs at least one file';
  const seen = new Map<string, string>();
  for (const p of paths) {
    const problem = logicalPathProblem(p);
    if (problem) return problem;
    const key = pathKey(p);
    const before = seen.get(key);
    if (before !== undefined) {
      return before === p
        ? `${JSON.stringify(p)} is listed twice`
        : `${JSON.stringify(before)} and ${JSON.stringify(p)} would be one file on a system that ignores case or accents`;
    }
    seen.set(key, p);
  }
  return null;
}
