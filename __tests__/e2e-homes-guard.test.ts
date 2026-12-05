import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error: the global setup is plain JavaScript, with no declarations
import { homesLeftBehind } from '../e2e/global-setup.mjs';

/**
 * The e2e run's guard against a spec that leaves its HOME behind (e2e/global-setup.mjs, homesLeftBehind). Each worker
 * notes, in the run's own records folder, every home a spec hands to launchSandboxed (e2e/fixture.mjs, noteHome), one
 * file a worker and one JSON line a home; once every test is over, the folders still there fail the run. Measured on
 * 2026-12-06: 31 specs never removed theirs, and 826 folders (12.5 GB) had brought the disk under the floor of every
 * heavy run.
 *
 * How it can fail, written before the guard:
 *  1. A home its spec removed is reported: every run is red for nothing.
 *  2. A home still there is not reported, or is reported without the spec and the test that handed it in.
 *  3. A home noted twice (a spec that relaunches the app on it, or two tests on one folder) is reported, or
 *     counted, twice.
 *  4. Only some of the records are read: one worker's file, or the first line of each.
 *  5. A folder the records do not name (another run's, on the same machine with its own E2E_PORT_OFFSET, or no
 *     run's) is reported as this run's.
 *  6. A record it cannot read (a worker stopped in the middle of a line) is passed over, and the run is green with a
 *     home it never checked.
 *  7. A run that noted nothing (no spec launched the app) throws, or reports something.
 *
 * Added after the Audit's S1 on #785, which found the two below untested (a reading that took them for empty passed
 * the seven cases above):
 *  8. A records folder that is gone is read as empty: the run is green, "none left behind", with no home checked.
 *  9. A worker's records it cannot read are read as empty, the same way.
 *
 * Every folder a case makes or names lies in the case's own mkdtemp.
 */

let base: string;
let records: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'homes-guard-'));
  records = path.join(base, 'records');
  fs.mkdirSync(records);
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function home(name: string): string {
  const folder = path.join(base, name);
  fs.mkdirSync(path.join(folder, '.tars'), { recursive: true });
  return folder;
}

function note(worker: number, folder: string, spec: string, test: string) {
  fs.appendFileSync(path.join(records, `${worker}.jsonl`), `${JSON.stringify({ folder, spec, test })}\n`);
}

describe('homesLeftBehind', () => {
  it('1. a home its spec removed is not reported', () => {
    const folder = home('dorothy-e2e-stop-aaaaaa');
    note(101, folder, 'e2e/stop-ends-agent.spec.ts', 'stopping an agent ends its CLI');
    fs.rmSync(folder, { recursive: true });
    expect(homesLeftBehind(records)).toEqual({ noted: 1, left: [] });
  });

  it('2. a home still there is reported with its spec and its test', () => {
    const removed = home('dorothy-e2e-stop-aaaaaa');
    const kept = home('tars-e2e-receipts-bbbbbb');
    note(101, removed, 'e2e/stop-ends-agent.spec.ts', 'stopping an agent ends its CLI');
    note(101, kept, 'e2e/receipts-send-modes.spec.ts', 'a retried request is sent once');
    fs.rmSync(removed, { recursive: true });
    expect(homesLeftBehind(records)).toEqual({
      noted: 2,
      left: [{ folder: kept, spec: 'e2e/receipts-send-modes.spec.ts', test: 'a retried request is sent once' }],
    });
  });

  it('3. a home noted twice is counted and reported once', () => {
    const folder = home('dorothy-e2e-resume-cccccc');
    note(101, folder, 'e2e/resume-after-crash.spec.ts', 'resumes after a crash');
    note(101, folder, 'e2e/resume-after-crash.spec.ts', 'resumes after a crash');
    note(102, folder, 'e2e/resume-after-crash.spec.ts', 'resumes after a crash');
    const { noted, left } = homesLeftBehind(records);
    expect(noted).toBe(1);
    expect(left.map((r: { folder: string }) => r.folder)).toEqual([folder]);
  });

  it("4. every worker's file is read, every line of each", () => {
    const folders = ['a', 'b', 'c', 'd'].map((x) => home(`dorothy-e2e-${x}-dddddd`));
    note(101, folders[0], 'e2e/a.spec.ts', 'a');
    note(101, folders[1], 'e2e/b.spec.ts', 'b');
    note(102, folders[2], 'e2e/c.spec.ts', 'c');
    note(103, folders[3], 'e2e/d.spec.ts', 'd');
    const { noted, left } = homesLeftBehind(records);
    expect(noted).toBe(4);
    expect(left.map((r: { folder: string }) => r.folder).sort()).toEqual([...folders].sort());
  });

  it('5. a folder the records do not name is not reported, whatever its name', () => {
    home('dorothy-e2e-another-run-eeeeee');
    home('tars-e2e-ceiling-ffffff');
    const mine = home('dorothy-e2e-mine-gggggg');
    note(101, mine, 'e2e/mine.spec.ts', 'mine');
    fs.rmSync(mine, { recursive: true });
    expect(homesLeftBehind(records)).toEqual({ noted: 1, left: [] });
  });

  it('6. a line that is no record throws, naming its file', () => {
    const folder = home('dorothy-e2e-held-hhhhhh');
    note(101, folder, 'e2e/held-behind-reply.spec.ts', 'held');
    fs.appendFileSync(path.join(records, '102.jsonl'), `{"folder":"${path.join(base, 'dorothy-e2e-torn')}`);
    expect(() => homesLeftBehind(records)).toThrow(/102\.jsonl/);
    fs.writeFileSync(path.join(records, '103.jsonl'), '{"spec":"e2e/x.spec.ts"}\n');
    fs.rmSync(path.join(records, '102.jsonl'));
    expect(() => homesLeftBehind(records)).toThrow(/103\.jsonl/);
  });

  it('7. a run that noted nothing reports nothing', () => {
    home('dorothy-e2e-not-noted-iiiiii');
    expect(homesLeftBehind(records)).toEqual({ noted: 0, left: [] });
  });

  it('8. a records folder that is gone throws', () => {
    note(101, home('dorothy-e2e-gone-jjjjjj'), 'e2e/gone.spec.ts', 'gone');
    fs.rmSync(records, { recursive: true });
    expect(() => homesLeftBehind(records)).toThrow(/ENOENT/);
  });

  // chmod takes nothing away from root, and Windows has no mode to take reading away.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('9. a records file it cannot read throws', () => {
    note(101, home('dorothy-e2e-unread-kkkkkk'), 'e2e/unread.spec.ts', 'unread');
    fs.chmodSync(path.join(records, '101.jsonl'), 0o000);
    expect(() => homesLeftBehind(records)).toThrow(/EACCES/);
  });
});
