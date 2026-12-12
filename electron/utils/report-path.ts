import * as os from 'os';
import * as path from 'path';
import { homeUserName } from '../platform/home-spellings';

/**
 * A gate's report as Tars keeps it and sends it (the Audit's C1 on #723, 02/12; the upload API v1, Outcome,
 * `gates[].report`: "a path in the project's reports, relative"). A recorder gives any string up to 1,000 characters,
 * and a report is often an absolute path under the owner's home: as given, it would carry the account's name and the
 * folders above the project to the back office, and to the local reader.
 *
 * An allow-list, not a list of the forms to refuse (the Audit's M1 at 47bb603d2: file: and other URLs, `~<name>/`, a
 * drive-relative Windows path or a percent-encoded climb went through the list it replaced). A report is kept as given
 * only as a plain relative path: segments of letters, digits, dot, dash and underscore, separated by `/`, none of them
 * `.` or `..`, and none naming the owner. Anything else keeps its file name alone, as `<path>/<name>`, the form the back
 * office masks such a path to itself, or `<path>` when that name is not plain or names the owner. A report under the
 * recorder's folder or its project is first made relative to it.
 *
 * The owner's names are the account's user name and its home folder's name, which can differ (a macOS account renamed,
 * a Windows profile folder `name.DOMAIN`; platform/home-spellings.ts homeUserName, as the error reports take it; the
 * Audit's I-3 on #689). A segment names the owner when it is one of them, or holds one of 4 letters or more, case aside
 * (`<name>-gate.md`, the Audit's I-4); a shorter name only whole, or `kazoo.md` would be masked for a `kaz`. The home
 * itself, in any spelling (`C:/Users/…`, doubled backslashes, URL-encoded), is never plain: its colon, backslash or
 * percent sign keeps it out.
 */

const MASK = '<path>';
const PLAIN_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** The owner's names, lower case: the account's user name (when the system says) and its home folder's name. */
function ownerNames(): string[] {
  let user = '';
  try {
    user = os.userInfo().username;
  } catch {
    // The system will not say: the home's name is still looked for.
  }
  return [...new Set([user, homeUserName(os.homedir())].map(n => n.toLowerCase()).filter(Boolean))];
}

const namesOwner = (s: string, names: string[]) => {
  const lower = s.toLowerCase();
  return names.some(n => lower === n || (n.length >= 4 && lower.includes(n)));
};

const plainSegment = (s: string, names: string[]) => PLAIN_SEGMENT.test(s) && s !== '.' && s !== '..' && !namesOwner(s, names);

/** A report kept as given when it is a plain relative path; else its file name alone, or nothing of it. */
export function maskedReport(report: string): string {
  const names = ownerNames();
  if (report && report.split('/').every(s => plainSegment(s, names))) return report;
  const name = report.split(/[\\/:]+/).filter(Boolean).pop() ?? '';
  return plainSegment(name, names) ? `${MASK}/${name}` : MASK;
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
