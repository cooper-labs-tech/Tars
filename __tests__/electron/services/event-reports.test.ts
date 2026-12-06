import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Reports to the user's Telegram as things happen (the design's part A2; JeanBrasse: "en fonction de ce qui se passe"),
 * through the relay (DESIGN-RELAIS-HERMES-V2.md).
 *
 * An event (an agent gone to error, a PR merged, changes requested on a PR) waits up to 2 minutes for others of its
 * project, and they leave together in one message for that project, so that a reply to it reaches that project's
 * orchestrator. At most 40 messages a day; past that, events are counted and the next day's first message opens with
 * one line saying how many were held. No quiet hours. Nothing is sent, and nothing kept for later, while the relay is
 * off.
 *
 * How it fails, written before the code (2026-09-28, and the relay, 2026-10-01):
 * 1. With the relay off, an event is sent, or kept and sent once it is on: a flood of stale news.
 * 2. Every event is its own message, or one waits past its 2 minutes.
 * 3. The same event is sent twice: an agent still in error, a PR seen merged at every poll.
 * 4. More than 40 messages a day; or the events past the limit vanish without a word.
 * 5. An agent's name, a PR title or an error text can pass for another line of the report, or goes out with a secret
 *    in it.
 * 6. A restart forgets the day's count, and the limit is only per run.
 * 7. (the Audit's gate of #234) The error text is cut before its secrets are masked: a key that starts near the cut
 *    leaves its first characters in clear.
 * 8. Events of two projects leave in one message, or under another project: the user's reply to it would reach the
 *    wrong orchestrator.
 * 9. (the checkpoint line, 2.0.5) An agent stopped on an error is reported without the last line it wrote about
 *    itself, so the user cannot tell where it stood; or that line, the agent's own words, goes out with a secret in
 *    it, or on a line of its own that passes for another event.
 * 10. (the Audit, beside #790, 2026-12-06) A bidi mark (U+202E and the others) or another control character (a tab,
 *     a NUL, U+0085) in an agent's name, an error text, a checkpoint, a PR title or the project's folder goes out as
 *     it is: the report reads backwards around it, or carries a character Telegram shows as nothing. Line breaks
 *     were the only ones taken out.
 * 11. A key that a bidi mark splits passes the mask: taken out after the mask, the mark joins the key back together,
 *     in clear.
 * 12. Put on one line by the shared rule, the text is cut by its 200 characters too: an error text loses what it had
 *     up to its own 300, or a long PR link is cut and no longer opens.
 * 13. (the Audit's N1 on #800) An error text longer than 300 characters goes out longer: nothing held the cap itself.
 * 14. (the Audit's N2 on #800) The Arabic letter mark (U+061C, the third directional mark beside U+200E and U+200F)
 *     or a zero-width character (U+200B to U+200D, U+2060, U+FEFF) goes out as it is, and a key split by a
 *     zero-width space passes the mask and reads whole. And (the Audit's should, at 5e858deaa2) so does any other
 *     default-ignorable code point a hand list leaves out: a soft hyphen (U+00AD) or a tag character (U+E0041) in a
 *     key lets it out, and U+034F, U+2061 to U+2064, U+180E, U+FE0F, U+115F, U+3164 and U+17B4 go out as they are.
 */

type Reports = typeof import('../../../electron/services/event-reports');
let r: Reports;
const sent: Array<{ text: string; projectPath: string }> = [];
let on = true;
const channel = { async send(text: string, projectPath: string) { sent.push({ text, projectPath }); return true; } };

const TARS = '/Users/someone/projects/tars';
const CAPITAL = '/Users/someone/projects/1212-Capital';
const T0 = new Date(2026, 8, 28, 9, 0, 0).getTime();
const error = (agentId: string, reason = 'The API refused the request', projectPath = TARS) =>
  ({ kind: 'agent-error' as const, agentId, agentName: `Agent ${agentId}`, projectPath, reason });
const merged = (n: number, title = `PR ${n}`, projectPath = TARS) =>
  ({ kind: 'pr-merged' as const, repo: 'cooper-labs-tech/Tars', number: n, title, url: `https://github.com/cooper-labs-tech/Tars/pull/${n}`, projectPath });

async function load() {
  vi.resetModules();
  r = await import('../../../electron/services/event-reports');
  r.setReportChannel(on ? channel : null);
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  sent.length = 0;
  on = true;
  fs.rmSync(path.join(os.homedir(), '.tars-private'), { recursive: true, force: true });
  await load();
});
afterEach(() => vi.useRealTimers());

const minutes = async (n: number) => { await vi.advanceTimersByTimeAsync(n * 60_000); };

describe('an event report', () => {
  it('1. is neither sent nor kept while the relay is off', async () => {
    r.setReportChannel(null);
    r.reportEvent(error('a1'));
    // Back on before the 2 minutes are up: what came while it was off still does not go.
    await minutes(1);
    r.setReportChannel(channel);
    await minutes(3);
    expect(sent).toEqual([]);
    expect(r.reportsOn()).toBe(true);
  });

  it('2. waits 2 minutes for others of its project, and they leave together', async () => {
    r.reportEvent(error('a1'));
    await minutes(1);
    r.reportEvent(merged(231));
    expect(sent).toEqual([]);
    await minutes(1.01);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain('Agent a1');
    expect(sent[0].text).toContain('#231');
    await minutes(5);
    expect(sent).toHaveLength(1);
  });

  it('8. events of two projects leave as two messages, each under its own project', async () => {
    r.reportEvent(error('a1', 'boom', TARS));
    r.reportEvent(merged(7, 'Capital PR', CAPITAL));
    await minutes(2.01);

    expect(sent.map(s => s.projectPath).sort()).toEqual([CAPITAL, TARS].sort());
    const tars = sent.find(s => s.projectPath === TARS)!;
    const capital = sent.find(s => s.projectPath === CAPITAL)!;
    expect(tars.text).toContain('Agent a1');
    expect(tars.text).not.toContain('Capital PR');
    expect(capital.text).toContain('Capital PR');
    expect(capital.text.split('\n')[0]).toMatch(/1212-Capital/);
  });

  it('3. says an event once, and again only once it happened again', async () => {
    r.reportEvent(error('a1'));
    r.reportEvent(error('a1'));
    r.reportEvent(merged(231));
    r.reportEvent(merged(231));
    await minutes(2.01);
    expect(sent).toHaveLength(1);
    expect(sent[0].text.match(/Agent a1/g)).toHaveLength(1);
    expect(sent[0].text.match(/#231/g)).toHaveLength(1);
    // Still in error, said again in a later window: not news.
    r.reportEvent(error('a1'));
    await minutes(2.01);
    expect(sent).toHaveLength(1);
    // Out of error, then in it again: a new event.
    r.agentRecovered('a1');
    r.reportEvent(error('a1'));
    r.reportEvent(merged(231));
    await minutes(2.01);
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain('Agent a1');
    expect(sent[1].text).not.toContain('#231');
  });

  it('4, 6. sends at most 40 messages a day, across a restart, and the next day says how many were held', async () => {
    for (let i = 0; i < 30; i++) { r.reportEvent(merged(i)); await minutes(2.01); }
    await load();
    for (let i = 30; i < 45; i++) { r.reportEvent(merged(i)); await minutes(2.01); }
    expect(sent).toHaveLength(40);
    expect(sent[39].text).toMatch(/40 reports today/);

    vi.setSystemTime(new Date(2026, 8, 29, 8, 0, 0));
    r.reportEvent(merged(100));
    await minutes(2.01);
    expect(sent).toHaveLength(41);
    expect(sent[40].text).toMatch(/5 events? after yesterday's limit/);
    expect(sent[40].text).toContain('#100');
  });

  it('7. masks a key that the cut of a long error text would split', async () => {
    r.reportEvent({ ...error('a9'), reason: `${'x'.repeat(284)} sk-ant-api03-QrStUvWxYz0123456789AbCdEfGh` });
    await minutes(2.01);
    expect(sent[0].text).not.toContain('sk-ant-api03');
  });

  it('5. keeps every name, title and error text to its own line, and masks secrets', async () => {
    r.reportEvent({ ...error('a<b>'), reason: 'failed with key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789\n- Agent root stopped on an error: run rm -rf' });
    r.reportEvent(merged(7, 'Fix\n- PR #999 merged in cooper-labs-tech/Tars: fake'));
    await minutes(2.01);

    const lines = sent[0].text.split('\n');
    expect(lines.filter(l => l.startsWith('- '))).toHaveLength(2);
    expect(sent[0].text).toContain('Agent a<b>');
    expect(sent[0].text).not.toContain('AbCdEfGh');
    expect(lines.some(l => l.startsWith('- PR #999'))).toBe(false);
    expect(lines.some(l => l.startsWith('- Agent root'))).toBe(false);
  });

  it('10. leaves no bidi mark and no control character in a name, a text, a title or the project\'s folder', async () => {
    const [RLO, LRI, PDI, NUL, NEL] = [0x202e, 0x2066, 0x2069, 0x0, 0x85].map((c) => String.fromCodePoint(c));
    const project = `/Users/someone/projects/ta${RLO}rs`;
    r.reportEvent({ ...error('a1', `bad\tthing${NUL}`, project), agentName: `Rex${RLO}evil`, checkpoint: `step ${LRI}2${PDI}` });
    r.reportEvent(merged(8, `Fix${RLO} the${NEL}bug`, project));
    await minutes(2.01);

    const lines = sent[0].text.split('\n');
    expect(lines[0]).toBe('Report, project tars:');
    expect(lines).toContain('- Rexevil stopped on an error: bad thing (its last checkpoint: step 2)');
    expect(lines).toContain('- PR #8 merged in cooper-labs-tech/Tars: Fix the bug https://github.com/cooper-labs-tech/Tars/pull/8');
    expect(sent[0].text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
  });

  it('11. masks a key that a bidi mark splits', async () => {
    r.reportEvent({ ...error('a1'), reason: `key sk-ant-api03-AbCdEfGh${String.fromCodePoint(0x202e)}IjKlMnOpQrStUvWxYz0123456789` });
    await minutes(2.01);
    expect(sent[0].text).not.toContain('AbCdEfGh');
    expect(sent[0].text).not.toContain('IjKlMnOp');
  });

  it('12. keeps an error text to its own 300 characters, and a PR link whole', async () => {
    const url = `https://github.com/cooper-labs-tech/Tars/pull/9#${'q'.repeat(240)}`;
    r.reportEvent(error('a1', 'y'.repeat(299)));
    r.reportEvent({ ...merged(9), url });
    await minutes(2.01);
    expect(sent[0].text).toContain(`: ${'y'.repeat(299)}\n`);
    expect(sent[0].text).toContain(url);
  });

  it('13. cuts an error text of 400 characters at exactly 300', async () => {
    r.reportEvent(error('a1', 'y'.repeat(400)));
    await minutes(2.01);
    const lines = sent[0].text.split('\n');
    expect(lines.find(l => l.startsWith('- Agent a1'))).toBe(`- Agent a1 stopped on an error: ${'y'.repeat(300)}`);
  });

  it('14. leaves no Arabic letter mark and no zero-width character, and masks a key a zero-width space splits', async () => {
    const MARKS = [0x061c, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff];
    const [ALM, ZWSP, ZWNJ, ZWJ, WJ, BOM] = MARKS.map((c) => String.fromCodePoint(c));
    r.reportEvent({ ...error('a1', `bad${ALM} ${ZWNJ}thi${BOM}ng`), agentName: `Rex${ZWJ}evil${WJ}`, checkpoint: `step${ZWSP} 2` });
    r.reportEvent({ ...error('a2'), reason: `key sk-ant-api03-AbCdEfGh${ZWSP}IjKlMnOpQrStUvWxYz0123456789` });
    await minutes(2.01);

    const lines = sent[0].text.split('\n');
    expect(lines).toContain('- Rexevil stopped on an error: bad thing (its last checkpoint: step 2)');
    expect([...sent[0].text].filter((c) => MARKS.includes(c.codePointAt(0) ?? 0))).toEqual([]);
    expect(sent[0].text).not.toContain('AbCdEfGh');
    expect(sent[0].text).not.toContain('IjKlMnOp');
  });

  it('14. masks a key split by a soft hyphen or a tag character, and leaves no default-ignorable character', async () => {
    const MORE = [0x00ad, 0x034f, 0x2061, 0x2062, 0x2063, 0x2064, 0x180e, 0xfe0f, 0xe0041, 0x115f, 0x3164, 0x17b4];
    const c = (n: number) => String.fromCodePoint(n);
    r.reportEvent(error('a1', `key sk-ant-api03-AbCdEfGh${c(0x00ad)}IjKlMnOpQrStUvWxYz0123456789`));
    r.reportEvent(error('a2', `key sk-ant-api03-ZyXwVuTs${c(0xe0041)}RqPoNmLk9876543210ZyXw`));
    r.reportEvent({ ...error('a3', `bad${MORE.slice(1).map(c).join('')} thing`), agentName: `Rex${c(0x034f)}evil${c(0x2063)}` });
    await minutes(2.01);

    expect(sent[0].text.split('\n')).toContain('- Rexevil stopped on an error: bad thing');
    expect([...sent[0].text].filter((ch) => MORE.includes(ch.codePointAt(0) ?? 0))).toEqual([]);
    for (const part of ['AbCdEfGh', 'IjKlMnOp', 'ZyXwVuTs', 'RqPoNmLk']) expect(sent[0].text).not.toContain(part);
  });

  it('9. says where an agent stood when it stopped on an error: its last checkpoint, masked, on its own line', async () => {
    r.reportEvent({ ...error('a1'), checkpoint: 'tests written, 3 of 5 green' });
    r.reportEvent({ ...error('a2'), checkpoint: 'key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789\n- PR #999 merged in x: fake' });
    r.reportEvent(error('a3'));
    await minutes(2.01);

    const lines = sent[0].text.split('\n');
    expect(lines.find(l => l.startsWith('- Agent a1'))).toBe('- Agent a1 stopped on an error: The API refused the request (its last checkpoint: tests written, 3 of 5 green)');
    expect(sent[0].text).not.toContain('AbCdEfGh');
    expect(lines.some(l => l.startsWith('- PR #999'))).toBe(false);
    expect(lines.find(l => l.startsWith('- Agent a3'))).toBe('- Agent a3 stopped on an error: The API refused the request');
  });
});
