import * as os from 'os';
import * as path from 'path';

/**
 * A gate's report as Tars keeps it and sends it (the Audit's C1 on #723, 02/12; backoffice/API.md, Outcome,
 * `gates[].report`: "a path in the project's reports, relative"). A recorder gives any string up to 1,000 characters,
 * and a report is often an absolute path under the owner's home: as given, it would carry the account's name and the
 * folders above the project to the back office, and to the local reader. So a report under the recorder's folder or
 * its project is kept relative to it, and any other path that names folders the project does not hold (absolute on any
 * system, from the home, climbing with `..`) keeps its file name alone, as `<path>/<name>`, the form the back office
 * masks such a path to itself. A relative path that stays inside, or text that is no path, is kept as given.
 */

const MASK = '<path>';

const absoluteOnAnySystem = (p: string) => p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(p);
const fromHome = (p: string) => p === '~' || /^~[\\/]/.test(p);
const climbs = (p: string) => p.split(/[\\/]+/).includes('..');
const fileName = (p: string) => p.split(/[\\/]+/).filter(s => s && s !== '.' && s !== '..').pop();

/** A report that names folders the project does not hold, as its file name alone; any other as given. */
export function maskedReport(report: string): string {
  if (!absoluteOnAnySystem(report) && !fromHome(report) && !climbs(report)) return report;
  const name = fileName(report);
  return name ? `${MASK}/${name}` : MASK;
}

/**
 * A report as it is recorded: relative to the first of `roots` it lies under (the recorder's own folder, then its
 * project), with forward slashes; else as maskedReport keeps it.
 */
export function reportAsKept(report: string, roots: string[]): string {
  const expanded = fromHome(report) ? path.join(os.homedir(), report.slice(1)) : report;
  if (path.isAbsolute(expanded)) {
    const target = path.resolve(expanded);
    for (const root of roots) {
      if (!root) continue;
      const rel = path.relative(path.resolve(root), target);
      if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
    }
  }
  return maskedReport(report);
}
