/**
 * The phone's sender line and the owner's words from a phone are minted by the phones' own routes alone
 * (reports/mobile/PLAN.md § 3.2, the Audit's S1 on the plan). Written before the code, on 2026-12-04, as PR 4 (step
 * 4b) first types an answer under "Message from the user via phone: ".
 *
 * The ways it can fail:
 * 1. A file of the main process outside the phones' own (electron/services/mobile/) names the phone as a channel in a
 *    value (a sender, the owner's words, an answer's channel), so a path other than a phone's signed act could mint the
 *    phone's line or words `via: 'phone'`. Outside those files, only a type may name it, in a union of the channels.
 * 2. A route or an IPC handler reads a sender or a channel from what it is given (a body, a parameter, an argument),
 *    so a caller could choose the phone's line.
 * 3. The relay's answer to a question goes another way than the one the phone's goes through, or names its channel by
 *    anything but the literal 'Telegram'.
 * 4. A phone's route that mints it is not an act: it would take the read key, which asks the owner nothing.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../..');
const MAIN = path.join(ROOT, 'electron');
const MOBILE = path.join(MAIN, 'services', 'mobile') + path.sep;

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'dist' || e.name === 'node_modules' ? [] : sources(p);
    return e.name.endsWith('.ts') ? [p] : [];
  });
}
const files = sources(MAIN);
const rel = (p: string) => path.relative(ROOT, p);
const PHONE = /(['"`])phone\1/;
/** 'phone' as one member of a union of channels: `'Telegram' | 'phone'`. */
const IN_A_UNION = /\|\s*(['"`])phone\1|(['"`])phone\2\s*\|/;

describe('the phone\'s sender line and words', () => {
  it('1. are named as a value only in the phones\' own files; anywhere else only a type names the phone', () => {
    expect(files.length).toBeGreaterThan(100);
    const outside = files.filter((f) => !f.startsWith(MOBILE)).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')
      .map((line, i) => ({ at: `${rel(f)}:${i + 1}`, line }))
      .filter(({ line }) => PHONE.test(line) && !IN_A_UNION.test(line)));
    expect(outside).toEqual([]);
  });

  it('2. are chosen by no route and no IPC handler from what it is given', () => {
    const dirs = [path.join(MAIN, 'services', 'api-routes'), path.join(MAIN, 'handlers')];
    const reads = dirs.flatMap((d) => sources(d)).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')
      .map((line, i) => ({ at: `${rel(f)}:${i + 1}`, line }))
      .filter(({ line }) => /\b(body|params|query|args|input|payload|req)\??\.(sender|via)\b|\b(sender|via):\s*(body|params|query|args|input|payload|req)\b/.test(line)));
    expect(reads).toEqual([]);
  });

  it('3. an answer to a question goes through one path, the relay naming its channel Telegram, the phone its own', () => {
    const calls = files.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/answerUserQuestion\(([^;]*?)\)/g)]
      .map((m) => ({ file: rel(f), args: m[1] })))
      .filter((c) => !c.file.endsWith('user-questions.ts') || !/^id: string/.test(c.args));
    const relay = calls.filter((c) => !c.file.startsWith(rel(MOBILE)));
    const phone = calls.filter((c) => c.file.startsWith(rel(MOBILE)));
    expect(relay.length).toBeGreaterThan(0);
    for (const c of relay) expect(c.args, c.file).toMatch(/,\s*'Telegram'\s*,/);
    expect(phone.length).toBeGreaterThan(0);
    for (const c of phone) expect(c.args, c.file).toMatch(/,\s*'phone'\s*,/);
  });

  it('4. are minted by a phone\'s acts only: every route that calls into phone-acts takes the act key', () => {
    const door = fs.readFileSync(path.join(MOBILE, 'mobile-http.ts'), 'utf8');
    const imported = /import \{([^}]*)\} from '\.\/phone-acts';/.exec(door)?.[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];
    expect(imported.length).toBeGreaterThan(0);
    const routes = door.split(/\n  \{\n/).slice(1);
    const acting = routes.filter((r) => imported.some((name) => new RegExp(`\\b${name}\\(`).test(r)));
    expect(acting.length).toBeGreaterThanOrEqual(imported.length);
    for (const r of acting) expect(r).toMatch(/need: 'act'/);
  });
});
