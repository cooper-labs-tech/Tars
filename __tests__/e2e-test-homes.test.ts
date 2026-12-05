import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// The fixture asks Playwright which test is running (test.info(), which throws outside one): a stand-in answers here.
const playwright = vi.hoisted(() => ({ running: null as null | { testId: string; file: string; titlePath: string[] } }));
vi.mock('@playwright/test', () => ({
  expect: () => undefined,
  test: {
    info: () => {
      if (!playwright.running) throw new Error('test.info() can only be called while a test is running');
      return playwright.running;
    },
  },
}));
// @ts-expect-error: the fixture is plain JavaScript, with no declarations
import { makeHome, removeTestHomes } from '../e2e/fixture.mjs';

/**
 * A spec's sandbox HOME made with makeHome (e2e/fixture.mjs): noted at once for the test it is made in, removed by
 * removeTestHomes after that test, and written to the run's records (E2E_HOMES_DIR) for the guard that fails a run
 * whose spec left one behind (e2e/global-setup.mjs). The Audit's N1 and N2 on #785: a home made and never handed to
 * launchSandboxed (a test failing while it seeds the home) was noted nowhere, and a run with no E2E_HOMES_DIR noted
 * nothing and said nothing.
 *
 * How it can fail, written before makeHome:
 *  1. A home made in a test and never handed to launchSandboxed is not noted: removeTestHomes leaves it, and the
 *     run's records do not name it.
 *  2. The record names another folder than the one made (its parent, a root), or not the spec and the test.
 *  3. removeTestHomes removes another test's homes in the same worker, or leaves its own.
 *  4. Inside a test with no E2E_HOMES_DIR (a run outside playwright.config.ts), the home is noted nowhere and nothing
 *     is said: the teardown would read "0 handed, none left behind".
 *  5. Over-correction: with no E2E_HOMES_DIR, the home is left behind because the throw came before it was kept for
 *     removeTestHomes; or, outside a test (scripts/readme-shots.mjs), makeHome throws or writes a record.
 *
 * Every folder a case makes lies in os.tmpdir() under a prefix of its own, and is removed after it.
 */

const PREFIX = 'qa-test-homes-';
let records: string;
let saved: string | undefined;

const running = (testId: string) => {
  playwright.running = { testId, file: path.join(process.cwd(), 'e2e', 'demo.spec.ts'), titlePath: ['e2e/demo.spec.ts', `demo ${testId}`] };
};
const readRecords = () => (fs.existsSync(records) ? fs.readdirSync(records) : [])
  .flatMap((name) => fs.readFileSync(path.join(records, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));

beforeEach(() => {
  saved = process.env.E2E_HOMES_DIR;
  records = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}records-`));
  process.env.E2E_HOMES_DIR = records;
  playwright.running = null;
});

afterEach(() => {
  playwright.running = null;
  if (saved === undefined) delete process.env.E2E_HOMES_DIR;
  else process.env.E2E_HOMES_DIR = saved;
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (name.startsWith(PREFIX)) fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
  }
});

describe('makeHome and removeTestHomes', () => {
  it('1. a home made in a test, never launched, is in the records and removed after its test', async () => {
    running('t1');
    const home = makeHome(`${PREFIX}seed-`);
    fs.mkdirSync(path.join(home, '.tars'));
    expect(readRecords().map((r) => r.folder)).toEqual([fs.realpathSync.native(home)]);
    await removeTestHomes();
    expect(fs.existsSync(home)).toBe(false);
  });

  it('2. the record names the folder made, its spec and its test', () => {
    running('t2');
    const home = makeHome(`${PREFIX}named-`);
    expect(path.basename(home)).toMatch(new RegExp(`^${PREFIX}named-.{6}$`));
    expect(readRecords()).toEqual([{ folder: fs.realpathSync.native(home), spec: path.join('e2e', 'demo.spec.ts'), test: 'demo t2' }]);
  });

  it("3. removeTestHomes removes the current test's homes and no other test's", async () => {
    running('a');
    const mine = makeHome(`${PREFIX}a-`);
    running('b');
    const theirs = makeHome(`${PREFIX}b-`);
    running('a');
    await removeTestHomes();
    expect(fs.existsSync(mine)).toBe(false);
    expect(fs.existsSync(theirs)).toBe(true);
    running('b');
    await removeTestHomes();
    expect(fs.existsSync(theirs)).toBe(false);
  });

  it('4. inside a test with no E2E_HOMES_DIR, makeHome throws, naming it', () => {
    delete process.env.E2E_HOMES_DIR;
    running('t4');
    expect(() => makeHome(`${PREFIX}unset-`)).toThrow(/E2E_HOMES_DIR/);
  });

  it('5. that home is still removed after its test, and outside a test makeHome neither throws nor writes', async () => {
    delete process.env.E2E_HOMES_DIR;
    running('t5');
    expect(() => makeHome(`${PREFIX}kept-`)).toThrow(/E2E_HOMES_DIR/);
    const made = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(`${PREFIX}kept-`));
    expect(made).toHaveLength(1);
    await removeTestHomes();
    expect(fs.existsSync(path.join(os.tmpdir(), made[0]))).toBe(false);

    process.env.E2E_HOMES_DIR = records;
    playwright.running = null;
    const outside = makeHome(`${PREFIX}outside-`);
    expect(fs.statSync(outside).isDirectory()).toBe(true);
    expect(readRecords()).toEqual([]);
  });
});
