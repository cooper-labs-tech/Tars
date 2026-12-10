import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * `npm run e2e:guard` (e2e/check-coverage.mjs) and the Settings sections: the inventory declares how many there are in
 * its own heading, `## Settings (G groups, S sections)`, and the screenshot suite must photograph that many.
 *
 * Found at QA's gate of #714 (64b44728c, 01/12): the inventory went to 22 sections with the load windows' section, the
 * manifest stayed at 21 surfaces (Preferences and 20 sections), and the guard passed: it compared pages only.
 *
 * How it can fail, written before its fix:
 *  1. The inventory declares a section the manifest does not photograph (a section added to the app and the inventory,
 *     its surface forgotten), and the guard passes.
 *  2. The manifest photographs a section the inventory no longer declares, and the guard passes.
 *  3. The Settings heading changes form, nothing is read, and the guard passes on nothing to check.
 *  4. The inventory declares another number of groups than the manifest clicks through, and the guard passes.
 *  5. On Windows, where Claude accounts is not offered and so not photographed, the repo's own files fail the guard:
 *     the count must be the manifest's whole tree, whatever the platform.
 *  6. The repo's own inventory and manifest fail it.
 *
 * Each case runs the real script on a copy of e2e/check-coverage.mjs and e2e/surfaces.mjs, beside an inventory as the
 * case writes it: the repo's own files are never touched.
 */

const ROOT = path.join(__dirname, '..');
const INVENTORY = fs.readFileSync(path.join(ROOT, 'design', 'UI-INVENTORY.md'), 'utf-8');
const HEADING = /^## Settings \((\d+) groups, (\d+) sections\)$/m;

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-guard-'));
  fs.mkdirSync(path.join(dir, 'e2e'));
  fs.mkdirSync(path.join(dir, 'design'));
  for (const f of ['check-coverage.mjs', 'surfaces.mjs']) fs.copyFileSync(path.join(ROOT, 'e2e', f), path.join(dir, 'e2e', f));
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** The guard on the repo's manifest and the inventory given, on the platform given (its own otherwise). */
function guard(inventory: string, platform?: NodeJS.Platform): { code: number | null; out: string } {
  fs.writeFileSync(path.join(dir, 'design', 'UI-INVENTORY.md'), inventory);
  const pretend = platform ? ['--import', `data:text/javascript,Object.defineProperty(process,'platform',{value:'${platform}'})`] : [];
  const r = spawnSync(process.execPath, [...pretend, path.join(dir, 'e2e', 'check-coverage.mjs')], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function declared(): { groups: number; sections: number } {
  const m = INVENTORY.match(HEADING);
  if (!m) throw new Error('design/UI-INVENTORY.md has no `## Settings (G groups, S sections)` heading');
  return { groups: Number(m[1]), sections: Number(m[2]) };
}
const headed = (groups: number, sections: number) => INVENTORY.replace(HEADING, `## Settings (${groups} groups, ${sections} sections)`);

describe('e2e:guard and the Settings sections', () => {
  it('6: the repo\'s own inventory and manifest pass it', () => {
    const r = guard(INVENTORY);
    expect(r.out).toContain('Couverture pages : OK');
    expect(r.code).toBe(0);
  });

  it('1: a section the inventory declares and the manifest does not photograph fails it, with both counts', () => {
    const d = declared();
    const r = guard(headed(d.groups, d.sections + 1));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(new RegExp(`\\b${d.sections + 1}\\b[^\\n]*\\b${d.sections}\\b`));
  });

  it('2: a section photographed and no longer declared fails it', () => {
    const d = declared();
    expect(guard(headed(d.groups, d.sections - 1)).code).toBe(1);
  });

  it('3: a Settings heading in another form fails it: nothing read is nothing checked', () => {
    const r = guard(INVENTORY.replace(HEADING, '## Settings'));
    expect(r.code).toBe(1);
    expect(r.out).toContain('Settings');
  });

  it('4: another number of groups than the manifest clicks through fails it', () => {
    const d = declared();
    expect(guard(headed(d.groups + 1, d.sections)).code).toBe(1);
  });

  it('5: on Windows, where Claude accounts is not photographed, the repo\'s own files still pass it', () => {
    const r = guard(INVENTORY, 'win32');
    expect(r.out).toContain('Couverture pages : OK');
    expect(r.code).toBe(0);
  });
});
