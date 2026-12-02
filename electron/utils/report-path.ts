import * as os from 'os';
import * as path from 'path';

/**
 * A gate's report as Tars keeps it and sends it (the Audit's C1 on #723, 02/12; backoffice/API.md, Outcome,
 * `gates[].report`: "a path in the project's reports, relative"). A recorder gives any string up to 1,000 characters,
 * and a report is often an absolute path under the owner's home: as given, it would carry the account's name and the
 * folders above the project to the back office, and to the local reader.
 *
 * An allow-list, not a list of the forms to refuse (the Audit's M1 at 47bb603d2: file: and other URLs, `~<name>/`, a
 * drive-relative Windows path or a percent-encoded climb went through the list it replaced). A report is kept as given
 * only as a plain relative path: segments of letters, digits, dot, dash and underscore, separated by `/`, none of them
 * `.` or `..`, and none equal to the account's user name (case aside). Anything else keeps its file name alone, as
 * `<path>/<name>`, the form the back office masks such a path to itself, or `<path>` when that name is not plain or is
 * the account's. A report under the recorder's folder or its project is first made relative to it.
 */

const MASK = '<path>';
const PLAIN_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** The account's user name, lower case, or '' when the system will not say. */
function accountName(): string {
  try {
    return os.userInfo().username.toLowerCase();
  } catch {
    return '';
  }
}

const plainSegment = (s: string, user: string) => PLAIN_SEGMENT.test(s) && s !== '.' && s !== '..' && (!user || s.toLowerCase() !== user);

/** A report kept as given when it is a plain relative path; else its file name alone, or nothing of it. */
export function maskedReport(report: string): string {
  const user = accountName();
  if (report && report.split('/').every(s => plainSegment(s, user))) return report;
  const name = report.split(/[\\/:]+/).filter(Boolean).pop() ?? '';
  return plainSegment(name, user) ? `${MASK}/${name}` : MASK;
}

/**
 * A report as it is recorded: relative to the first of `roots` it lies under (the recorder's own folder, then its
 * project), with forward slashes, then held to maskedReport's rule like any other.
 */
export function reportAsKept(report: string, roots: string[]): string {
  const fromHome = report === '~' || /^~[\\/]/.test(report);
  const expanded = fromHome ? path.join(os.homedir(), report.slice(1)) : report;
  if (path.isAbsolute(expanded)) {
    const target = path.resolve(expanded);
    for (const root of roots) {
      if (!root) continue;
      const rel = path.relative(path.resolve(root), target);
      if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) return maskedReport(rel.split(path.sep).join('/'));
    }
  }
  return maskedReport(report);
}
