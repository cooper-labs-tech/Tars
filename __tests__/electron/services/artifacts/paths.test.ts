import { describe, it, expect } from 'vitest';
import { logicalPathProblem, versionPathsProblem } from '../../../../electron/services/artifacts/paths';

/**
 * The logical path guard of the artifacts store (U1 of the artifacts plan, §4.4). A path names a file of a
 * published version: it is a key in the store, a URL path under tars-artifact://<id>/v<n>/, and, in A3, a file
 * written on the user's disk by an export, on macOS, Windows or Linux. So it is refused when any one of the three
 * could not write it, or could read it as somewhere else.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. An absolute path is taken: POSIX (`/etc/passwd`), a drive letter (`C:\x`, `c:/x`, `C:x`), UNC (`\\host\share`,
 *    `//host/share`).
 * 2. A path holding `..`, `.` as a segment, an empty segment (`a//b`, a trailing `/`), a backslash, NUL, or another
 *    control character is taken.
 * 3. A path longer than 255 bytes in UTF-8 is taken (counted in bytes, not characters: 128 two-byte letters).
 * 4. A Windows reserved name in any segment is taken: CON, PRN, AUX, NUL, COM1 to COM9, LPT1 to LPT9, in any case,
 *    with or without an extension (`nul.txt`, `Com1.html`, `a/aux/b`).
 * 5. A segment ending in a dot or a space is taken (Windows drops them, so `a.` and `a` are one file there).
 * 6. Two paths of one version equal once case is ignored (`Index.html`, `index.html`), or after Unicode
 *    normalization (`é` composed against `e` and a combining accent), are both taken.
 * 7. A path starting with `~tars/` is taken: that prefix is Tars's own (a design's artboard frame).
 * 8. A character Windows refuses in a name is taken: `< > : " | ? *` (the plan's parity line: refuse what any one
 *    of the three systems cannot write).
 * 9. Over-correction: an ordinary path is refused: `index.html`, `assets/app.js`, `img/photo-1.png`,
 *    `docs/été/notes.md`, a name with spaces inside it, `.well-known/x`, `a.b.c`, `CONSOLE.txt` (not reserved),
 *    `com10.txt`; or a version of distinct paths is refused; or the empty string, or a non-string, is taken.
 * 10. A version with no path, or with more than one copy of the same path, is taken.
 */

const refused = (p: unknown) => expect(logicalPathProblem(p as string), JSON.stringify(p)).toEqual(expect.any(String));
const taken = (p: string) => expect(logicalPathProblem(p), p).toBeNull();

describe('one logical path', () => {
  it('1. refuses an absolute path, POSIX, drive letter or UNC', () => {
    for (const p of ['/etc/passwd', '/', 'C:\\x', 'c:/x', 'C:x', '\\\\host\\share\\x', '//host/share/x']) refused(p);
    // Said as absolute, not only as holding a ':' Windows cannot write (the mutation bench of 2026-12-08).
    for (const p of ['c:/x', 'C:x', 'Z:']) expect(logicalPathProblem(p), p).toMatch(/absolute/);
  });

  it('2. refuses .., ., an empty segment, a backslash, NUL and control characters', () => {
    for (const p of ['..', '../x', 'a/../b', 'a/..', './a', 'a/./b', 'a//b', 'a/', 'a\\b', 'a\u0000b', 'a\u0001b', 'a\nb', 'a\u007fb']) refused(p);
  });

  it('3. refuses a path over 255 bytes in UTF-8, counted in bytes', () => {
    taken('a'.repeat(255));
    refused('a'.repeat(256));
    taken('é'.repeat(127));
    refused('é'.repeat(128));
  });

  it('4. refuses a Windows reserved name in any segment, any case, with or without an extension', () => {
    for (const p of ['CON', 'con', 'prn.txt', 'Aux.html', 'nul', 'nul.tar.gz', 'COM1', 'com9.js', 'LPT1', 'lpt9.css', 'a/aux/b.html', 'x/Con']) refused(p);
  });

  it('5. refuses a segment ending in a dot or a space', () => {
    for (const p of ['a.', 'a ', 'dir./x', 'dir /x', 'x/name.']) refused(p);
  });

  it('7. refuses the ~tars/ prefix', () => {
    refused('~tars/frame.html');
    refused('~tars');
  });

  it('8. refuses a character Windows cannot write in a name', () => {
    for (const c of ['<', '>', ':', '"', '|', '?', '*']) refused(`a${c}b.html`);
  });

  it('9. takes ordinary paths, and refuses what is not a non-empty string', () => {
    for (const p of ['index.html', 'assets/app.js', 'img/photo-1.png', 'docs/été/notes.md', 'my page.html', '.well-known/x', 'a.b.c', 'CONSOLE.txt', 'com10.txt', 'notes~tars/x', 'tars/x']) taken(p);
    for (const p of ['', null, undefined, 42, {}]) refused(p);
  });
});

describe('the paths of one version', () => {
  it('6. refuses two paths equal once case is ignored, or after normalization', () => {
    expect(versionPathsProblem(['index.html', 'Index.html'])).toEqual(expect.any(String));
    expect(versionPathsProblem(['a/B/c.txt', 'A/b/C.TXT'])).toEqual(expect.any(String));
    expect(versionPathsProblem(['caf\u00e9.html', 'cafe\u0301.html'])).toEqual(expect.any(String));
  });

  it('10. refuses no path, and the same path twice', () => {
    expect(versionPathsProblem([])).toEqual(expect.any(String));
    expect(versionPathsProblem(['a.html', 'a.html'])).toEqual(expect.any(String));
  });

  it('6, 9. refuses a version holding one refused path, and takes distinct ordinary ones', () => {
    expect(versionPathsProblem(['index.html', '../x'])).toMatch(/\.\./);
    expect(versionPathsProblem(['index.html', 'assets/app.js', 'assets/app.css', 'img/a.png'])).toBeNull();
  });
});
