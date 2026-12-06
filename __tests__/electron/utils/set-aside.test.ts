import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { cannotSymlink } from '../../setup/symlink-privilege';
import { setAsideCopy } from '../../../electron/utils/set-aside';

/**
 * A file Tars could not read, set aside beside it byte for byte before anything is written over it (agents.json since
 * 2.0.7; the lessons' store to come). One helper and one name for every store (the Audit's S3 on #801).
 *
 * How it fails, written before the helper:
 * 1. The copy is not the bytes given: read back as text and written again, bytes that are not UTF-8 come back changed.
 * 2. Others may read it: not 0600 (POSIX).
 * 3. It writes over what holds its name: a copy made in the same millisecond with other bytes, or any file there, is
 *    replaced, where the name should take -2, then -3.
 * 4. A link planted at its name: its target written through, or the copy fails because the link is there (a dangling
 *    one passes an exists check and then refuses the exclusive create): it takes the next name.
 * 5. The same bytes set aside twice: the same broken file read again, or at the next launch, makes a copy each time;
 *    the copy already there must be answered.
 * 6. Something else taken for that copy: one with other bytes (a new copy beside it); a link at a copy's name, even to
 *    the same bytes, which is no copy of Tars's and can change under it; a folder at such a name; another file's copy
 *    (lessons.json's, for agents.json) holding the same bytes.
 * 7. A name that says anything but the time: `<file name>.unreadable-<ISO time, ':' and '.' as '-'>`, `-<n>` after it
 *    on a clash, beside the file. The answer is the copy's whole path.
 * 8. An entry beside it that cannot be read (a copy at 0o000) stops it: it is no copy of these bytes, and a new one is
 *    made.
 */

const NOW = new Date('2026-12-06T08:00:00.000Z');
const STAMP = '2026-12-06T08-00-00-000Z';
const posixOnly = process.platform === 'win32';
const asRoot = process.getuid?.() === 0;

let dir: string;
let file: string;
const named = (suffix = '') => path.join(dir, `agents.json.unreadable-${STAMP}${suffix}`);
const copiesIn = () => fs.readdirSync(dir).filter((name) => name.startsWith('agents.json.unreadable-')).sort();

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-set-aside-')));
  file = path.join(dir, 'agents.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the copy', () => {
  it('1, 7. holds the bytes given, beside the file, under the file\'s name and the time alone, and answers its path', () => {
    const bytes = Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x00, 0xc3, 0x28, 0x5b]);
    const copy = setAsideCopy(file, bytes, NOW);
    expect(copy).toBe(named());
    expect(fs.readFileSync(copy).equals(bytes)).toBe(true);
  });

  it.skipIf(posixOnly)('2. is 0600', () => {
    const copy = setAsideCopy(file, Buffer.from('not json'), NOW);
    expect(fs.statSync(copy).mode & 0o777).toBe(0o600);
  });
});

describe('its name', () => {
  it('3. never writes over a file at its name: the name takes -2, then -3', () => {
    fs.writeFileSync(named(), 'someone else\'s');
    const second = setAsideCopy(file, Buffer.from('first bytes'), NOW);
    const third = setAsideCopy(file, Buffer.from('second bytes'), NOW);
    expect([second, third]).toEqual([named('-2'), named('-3')]);
    expect(fs.readFileSync(named(), 'utf-8')).toBe('someone else\'s');
    expect(fs.readFileSync(third, 'utf-8')).toBe('second bytes');
  });

  it.skipIf(cannotSymlink())('4. never writes through a link at its name, dangling or not: it takes the next name', () => {
    const target = path.join(dir, 'elsewhere');
    fs.symlinkSync(path.join(dir, 'gone'), named());
    fs.symlinkSync(target, named('-2'));
    fs.writeFileSync(target, 'untouched');

    const copy = setAsideCopy(file, Buffer.from('broken'), NOW);
    expect(copy).toBe(named('-3'));
    expect(fs.readFileSync(target, 'utf-8')).toBe('untouched');
    expect(fs.existsSync(path.join(dir, 'gone'))).toBe(false);
  });
});

describe('the same bytes again', () => {
  it('5. answer the copy already there, at any time, and make none', () => {
    const bytes = Buffer.from('{"version": 4, "agents": [');
    const first = setAsideCopy(file, bytes, NOW);
    const again = setAsideCopy(file, bytes, new Date('2026-12-07T09:30:00.000Z'));
    expect(again).toBe(first);
    expect(copiesIn()).toEqual([path.basename(first)]);
  });

  it('6. other bytes make a copy of their own beside it', () => {
    const first = setAsideCopy(file, Buffer.from('one'), NOW);
    const other = setAsideCopy(file, Buffer.from('two'), new Date('2026-12-06T08:00:01.000Z'));
    expect(other).not.toBe(first);
    expect(fs.readFileSync(other, 'utf-8')).toBe('two');
    expect(copiesIn()).toHaveLength(2);
  });

  it.skipIf(cannotSymlink())('6. a link at a copy\'s name is no copy, even to the same bytes', () => {
    const bytes = Buffer.from('broken');
    const target = path.join(dir, 'planted');
    fs.writeFileSync(target, bytes);
    fs.symlinkSync(target, path.join(dir, 'agents.json.unreadable-2026-01-01T00-00-00-000Z'));

    const copy = setAsideCopy(file, bytes, NOW);
    expect(copy).toBe(named());
    expect(fs.lstatSync(copy).isFile()).toBe(true);
  });

  it('6. a folder at a copy\'s name, or another file\'s copy with the same bytes, is no copy of this file', () => {
    const bytes = Buffer.from('broken');
    fs.mkdirSync(path.join(dir, 'agents.json.unreadable-2026-01-01T00-00-00-000Z'));
    fs.writeFileSync(path.join(dir, 'lessons.json.unreadable-2026-01-01T00-00-00-000Z'), bytes);

    expect(setAsideCopy(file, bytes, NOW)).toBe(named());
  });

  it.skipIf(posixOnly || asRoot)('8. a copy it cannot read is passed over, and a new one made', () => {
    const bytes = Buffer.from('broken');
    const unread = path.join(dir, 'agents.json.unreadable-2026-01-01T00-00-00-000Z');
    fs.writeFileSync(unread, bytes);
    fs.chmodSync(unread, 0o000);
    try {
      expect(setAsideCopy(file, bytes, NOW)).toBe(named());
    } finally {
      fs.chmodSync(unread, 0o600);
    }
  });
});
