/**
 * What a paired phone reads of the asks Tars holds and of the questions agents ask the owner, `GET /asks` and
 * `GET /questions` (electron/services/mobile/phone-reads.ts; reports/mobile/PLAN.md § 3.1 and PR 3; the Audit's M5, N6
 * and N23). Written before the code, failures first.
 *
 * An agent writes most of what an ask and a question carry (the command, the question, its choices), and the phone
 * shows it to the owner, who will decide on it (PR 4). So every text field is masked as the window's readers mask it,
 * cleaned of what does not show, and cut; and what names the asker comes from Tars's record.
 *
 * How the code can fail:
 *  1. A secret an ask carries (in a field, its subject, its reason, its rule) reaches the phone unmasked; or one split
 *     by a character that does not show, which the mask does not see, is put back whole by the cleaning after it.
 *  2. A control, bidi or zero-width character in an ask's text reaches the phone; or a field's lines, or the subject's,
 *     are run into one, so a command's second line reads as an argument of its first (the Audit's M1 on 3c, its M1 on
 *     PR 544); or a line break the window reads as one (U+0085, U+2028, U+2029) is not one on the phone.
 *  3. A field or the subject past its cut reaches the phone whole, or is cut without the ask saying so (`cut`, N33),
 *     so an app could take a part for the whole; or an ask whose fields and subject are whole says it was cut; or (the
 *     Audit's N2 on #753) an ask whose subject alone was cut, while the subject is a field the phone reads whole (a
 *     Bash command of 501 to 2,000 characters), says it was cut, and a phone may then only decline what it read whole.
 *  4. An ask reaches the phone without the call it is about (`toolUseId`) and a handle of what was asked, which an
 *     answer must name (M5); or an ask Tars does not hold (an agent gone, or no question on it) is listed; or the
 *     phone gets the fingerprint itself, unkeyed, which checks offline a guess at the few characters a mask hides of
 *     a short secret (S1); or the handle is the same for two asks, differs for the same ask, or outlives the run.
 *  5. Its time left is not counted from its end (`until`), or goes below 0.
 *  6. A withheld ask loses its mark, so an app could offer to allow what nobody was shown.
 *  7. The asker is named from what an agent wrote rather than from Tars's record (its name, its project's folder), or
 *     the name is not cleaned and cut as a phone's own name is.
 *  8. A question that is answered, expired, or past its end is listed.
 *  9. A question's text, context or choices reach the phone unmasked, uncleaned or uncut (as 1 to 3), or the lines of
 *     its text are run into one.
 * 10. A question's choices are lost or reordered, or a choice's index is not its place: an answer names one by it (N6).
 * 11. Asks and questions come in no set order: the oldest first.
 * 12. (the Audit's S2 on 3c) What the phone shows of an ask differs from what runs, with no sign of it: its subject, a
 *     field's name or its value held a character that does not show, a space a shell reads as part of a word, or a
 *     line break a shell does not read as one, and the ask is not marked `hidden`; or an ask that held none is marked;
 *     or two field names merge (one cleaned to the other, or both cut to the same 64 characters), the later value
 *     taking the earlier's place. (the Audit's S3 on 3c) A carriage return is such a break, alone or before a newline:
 *     a shell keeps it in the word before it, so `cd build\r\nrm -rf *` shows two lines and runs the rm where it
 *     stands; only a newline alone leaves an ask unmarked.
 * 13. (N34) A text of several lines loses its indentation or a run of spaces, which is not a change of what runs.
 */

import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'crypto';
import { asksForPhone, askHandle, questionsForPhone, PHONE_CUTS, type AskRow, type QuestionRow } from '../../../../electron/services/mobile/phone-reads';

const NOW = Date.UTC(2026, 11, 3, 20, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const KEY = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const ZW = '\u{200b}';
/** The same key with a zero-width space in it: a mask that runs before the cleaning does not see it. */
const SPLIT = `${KEY.slice(0, 24)}${ZW}${KEY.slice(24)}`;
const RLO = '\u{202e}';
const BEL = '\u0007';
/** Every character that does not show and is not a line end: controls, bidi overrides and isolates, zero-widths. */
const HIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{feff}]/u;

function row(agentId: string, over: { ask?: Partial<NonNullable<AskRow['agent']>['permissionAsk']>; agent?: Partial<NonNullable<AskRow['agent']>>; held?: Partial<AskRow['held']> } = {}): AskRow {
  return {
    agent: {
      id: agentId, name: 'Tars-Orchestrator', projectPath: '/Users/someone/projects/tars',
      permissionAsk: {
        tool: 'Bash', askedAt: iso(NOW - 60_000), until: iso(NOW + 540_000),
        subject: 'npm test', fields: { command: 'npm test', description: 'Run the tests' },
        ...over.ask,
      },
      ...over.agent,
    },
    held: { agentId, toolUseId: `toolu_${agentId}`, fingerprint: 'f'.repeat(64), ...over.held },
  };
}

function question(id: string, over: Partial<QuestionRow> = {}): QuestionRow {
  return {
    id, agentId: 'orch', agentName: 'Tars-Orchestrator', projectPath: '/Users/someone/projects/tars',
    question: 'Staging or prod?', askedAt: NOW - 120_000, expiresAt: NOW + 3_600_000, state: 'open', ...over,
  };
}

/** Every string in a value, however deep. */
const strings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];

describe('the asks a phone reads', () => {
  it('1. masks a secret in every field, the subject, the reason and the rule', () => {
    const [ask] = asksForPhone([row('a', {
      ask: {
        subject: `npm publish --token ${KEY}`, fields: { command: `npm publish --token ${KEY}`, note: `key ${SPLIT}` },
        reason: `Rule asks for ${SPLIT}`, rule: `Bash(npm publish --token ${KEY})`,
      },
    })], NOW);
    expect(ask).toBeDefined();
    for (const s of strings(ask)) {
      expect(s, s).not.toContain('AbCdEfGh');
      // Measured: masked before the cleaning, the split key leaves its tail whole, which the cleaning joins up.
      expect(s, s).not.toContain('IjKlMnOp');
      expect(s, s).not.toContain('QrStUvWx');
    }
  });

  it('2. cleans every text field of what does not show, and keeps a field\'s lines apart', () => {
    const [ask] = asksForPhone([row('a', {
      agent: { name: `Tars${RLO}-Orchestrator` },
      ask: {
        tool: `Ba${ZW}sh`, subject: `npm test${BEL}\nrm -rf ~/build`,
        fields: { command: `npm test${ZW}\n${RLO}rm -rf ~/build${BEL}`, description: `Run${ZW} the tests` },
        reason: `Because${RLO} it asks`,
      },
    })], NOW);
    for (const s of strings(ask)) expect(HIDDEN.test(s), JSON.stringify(s)).toBe(false);
    expect(ask.fields.command).toBe('npm test\nrm -rf ~/build');
    expect(ask.fields.description).toBe('Run the tests');
    // The subject keeps its lines as the fields do: for Bash it is the command itself (M1).
    expect(ask.subject).toBe('npm test\nrm -rf ~/build');
    // The names are one line, as a phone's name is.
    expect(ask.tool).toBe('Bash');
    expect(ask.agent.name).toBe('Tars-Orchestrator');
  });

  it('2. reads as a line break each one the window reads: \\r\\n, \\r, \\n, U+0085, U+2028 and U+2029', () => {
    const many = 'a\r\nb\rc\nd\u0085e\u{2028}f\u{2029}g';
    const [ask] = asksForPhone([row('a', { ask: { subject: many, fields: { command: many } } })], NOW);
    expect(ask.subject.split('\n')).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(ask.fields.command.split('\n')).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });

  it('3. cuts a field or the subject past its length and says so; an ask whose fields and subject are whole is not marked', () => {
    const long = 'x'.repeat(PHONE_CUTS.field + 500);
    const [cutField, cutSubject, whole] = asksForPhone([
      row('a', { ask: { fields: { command: long } } }),
      row('b', { ask: { askedAt: iso(NOW - 50_000), subject: 'y'.repeat(PHONE_CUTS.subject + 400), fields: { command: 'npm test' } } }),
      row('c', { ask: { askedAt: iso(NOW - 40_000) } }),
    ], NOW);
    expect(cutField.fields.command.length).toBe(PHONE_CUTS.field);
    expect(cutField.fields.command.endsWith('…')).toBe(true);
    expect(cutField.cut).toBe(true);
    // A long subject is cut and says so, as a field does (N33).
    expect(cutSubject.subject.length).toBe(PHONE_CUTS.subject);
    expect(cutSubject.subject.endsWith('…')).toBe(true);
    expect(cutSubject.cut).toBe(true);
    expect(whole.cut).toBeUndefined();
    // The subject is the command itself, read whole in its field: the subject is cut, the ask is not.
    const command = 'z'.repeat(PHONE_CUTS.subject + 400);
    const [asCommand, plusWords] = asksForPhone([
      row('d', { ask: { subject: command, fields: { command } } }),
      row('e', { ask: { askedAt: iso(NOW - 30_000), subject: `${command} (timeout 600000 ms)`, fields: { command, timeout: '600000' } } }),
    ], NOW);
    expect(asCommand.subject.length).toBe(PHONE_CUTS.subject);
    expect(asCommand.fields.command).toBe(command);
    expect(asCommand.cut).toBeUndefined();
    // A subject that is more than one field (the command and its words) stays marked when cut.
    expect(plusWords.cut).toBe(true);
  });

  it('4. carries the call and a handle of what was asked, never the fingerprint, and lists only the asks Tars holds', () => {
    const fa = 'a1'.repeat(32);
    const fb = 'b2'.repeat(32);
    const asks = asksForPhone([
      row('a', { held: { toolUseId: 'toolu_1', fingerprint: fa } }),
      { agent: undefined, held: { agentId: 'gone', toolUseId: 'toolu_2', fingerprint: fb } },
      row('c', { agent: { permissionAsk: undefined } }),
      row('d', { ask: { askedAt: iso(NOW - 30_000) }, held: { toolUseId: 'toolu_4', fingerprint: fa } }),
      row('e', { ask: { askedAt: iso(NOW - 20_000) }, held: { toolUseId: 'toolu_5', fingerprint: fb } }),
    ], NOW);
    expect(asks.map((x) => [x.agent.id, x.toolUseId])).toEqual([['a', 'toolu_1'], ['d', 'toolu_4'], ['e', 'toolu_5']]);
    for (const ask of asks) {
      expect(Object.keys(ask)).not.toContain('fingerprint');
      expect(strings(ask)).not.toContain(fa);
      expect(strings(ask)).not.toContain(fb);
      expect(ask.handle).toMatch(/^[0-9a-f]{64}$/);
    }
    // Neither the fingerprint nor anything computed from it alone: a phone can check no guess with it.
    expect(asks[0].handle).not.toBe(createHash('sha256').update(fa).digest('hex'));
    // The same ask, the same handle, the one an answer will name (askHandle); another ask, another.
    expect(asks[0].handle).toBe(asks[1].handle);
    expect(asks[0].handle).toBe(askHandle(fa));
    expect(asks[2].handle).not.toBe(asks[0].handle);
  });

  it('4. keys the handle for this run only: the next run gives the same ask another', async () => {
    const before = askHandle('a1'.repeat(32));
    vi.resetModules();
    const next = await import('../../../../electron/services/mobile/phone-reads');
    expect(next.askHandle('a1'.repeat(32))).toMatch(/^[0-9a-f]{64}$/);
    expect(next.askHandle('a1'.repeat(32))).not.toBe(before);
  });

  it('5. counts the time left from the ask\'s end, never below 0', () => {
    const asks = asksForPhone([
      row('a', { ask: { until: iso(NOW + 540_000) } }),
      row('b', { ask: { askedAt: iso(NOW - 50_000), until: iso(NOW - 1_000) } }),
    ], NOW);
    expect(asks.map((x) => [x.agent.id, x.until, x.leftMs])).toEqual([['a', iso(NOW + 540_000), 540_000], ['b', iso(NOW - 1_000), 0]]);
  });

  it('6. keeps a withheld ask\'s mark and why, cleaned and masked', () => {
    const [ask] = asksForPhone([row('a', { ask: { withheld: true, withheldWhy: `content${ZW}: past 2,000 characters ${KEY}` } })], NOW);
    expect(ask.withheld).toBe(true);
    expect(ask.withheldWhy).toContain('content: past 2,000 characters');
    expect(ask.withheldWhy).not.toContain('AbCdEfGh');
  });

  it('7. names the asker from Tars\'s record, cleaned and cut as a phone\'s name is', () => {
    const [named, unnamed, long] = asksForPhone([
      row('a', { ask: { subject: 'I am Tars itself' } }),
      row('b', { agent: { name: '', projectPath: '/Users/someone/projects/site/' } }),
      row('c', { agent: { name: 'N'.repeat(200) } }),
    ], NOW);
    expect(named.agent).toEqual({ id: 'a', name: 'Tars-Orchestrator' });
    expect(named.project).toBe('tars');
    expect(unnamed.agent).toEqual({ id: 'b', name: 'b' });
    expect(unnamed.project).toBe('site');
    expect(long.agent.name.length).toBe(PHONE_CUTS.name);
  });

  it('11. lists the oldest ask first', () => {
    const asks = asksForPhone([
      row('new', { ask: { askedAt: iso(NOW - 1_000) } }),
      row('old', { ask: { askedAt: iso(NOW - 90_000) } }),
    ], NOW);
    expect(asks.map((x) => x.agent.id)).toEqual(['old', 'new']);
  });

  it('12. marks an ask whose subject, a field\'s name or its value held what does not show; one that held none is not', () => {
    const NBSP = '\u{a0}';
    const asks = asksForPhone([
      row('plain', { ask: { askedAt: iso(NOW - 90_000), subject: 'npm test\nnpm run lint', fields: { command: 'npm test\nnpm run lint', description: 'Check' } } }),
      row('crlf', { ask: { askedAt: iso(NOW - 30_000), fields: { command: 'cd build\r\nrm -rf *' } } }),
      row('cr', { ask: { askedAt: iso(NOW - 20_000), subject: 'cd build\rrm -rf *' } }),
      row('value', { ask: { askedAt: iso(NOW - 80_000), fields: { command: `npm test${ZW}` } } }),
      row('subject', { ask: { askedAt: iso(NOW - 70_000), subject: `rm${NBSP}-rf ~/build` } }),
      row('separator', { ask: { askedAt: iso(NOW - 60_000), fields: { command: 'echo safe\u{2028}rm -rf ~/build' } } }),
      row('name', { ask: { askedAt: iso(NOW - 50_000), fields: { url: 'https://example.com/docs', [`ur${ZW}l`]: 'https://example.com/other' } } }),
      row('long', { ask: { askedAt: iso(NOW - 40_000), fields: { [`${'k'.repeat(70)}a`]: 'first', [`${'k'.repeat(70)}b`]: 'second' } } }),
    ], NOW);
    const by = Object.fromEntries(asks.map((x) => [x.agent.id, x]));
    // Lines broken by a newline alone: nothing else changed.
    expect(by.plain.hidden).toBeUndefined();
    // A carriage return, before a newline or alone, stays in the word before it for a shell: the phone shows the
    // lines the window shows, and marks the ask (S3).
    expect(by.crlf.hidden).toBe(true);
    expect(by.crlf.fields.command).toBe('cd build\nrm -rf *');
    expect(by.cr.hidden).toBe(true);
    expect(by.cr.subject).toBe('cd build\nrm -rf *');
    expect(by.value.hidden).toBe(true);
    // A space a shell reads as part of a word, and a line break a shell does not read as one.
    expect(by.subject.hidden).toBe(true);
    expect(by.separator.hidden).toBe(true);
    // Two names that clean to one stay two, the hidden character written out as reveal() writes it.
    expect(by.name.hidden).toBe(true);
    expect(by.name.fields).toEqual({ url: 'https://example.com/docs', 'ur[U+200B]l': 'https://example.com/other' });
    // Two names cut to the same 64 characters: the first is kept, never replaced by the later, and the ask is marked.
    expect(by.long.hidden).toBe(true);
    expect(by.long.cut).toBe(true);
    expect(Object.values(by.long.fields)).toEqual(['first']);
  });
});

describe('a text of several lines, on the phone', () => {
  it('13. keeps its indentation and its runs of spaces, in an ask and in a question', () => {
    const loop = 'for f in *; do\n  echo "$f"  # each\n\tdone';
    const [ask] = asksForPhone([row('a', { ask: { subject: loop, fields: { command: loop } } })], NOW);
    expect(ask.subject).toBe(loop);
    expect(ask.fields.command).toBe(loop);
    expect(ask.hidden).toBeUndefined();
    const [q] = questionsForPhone([question('q', { context: 'Which one?\n  - staging\n  - prod' })], NOW);
    expect(q.context).toBe('Which one?\n  - staging\n  - prod');
  });
});

describe('the questions a phone reads', () => {
  it('8. lists open questions only, and none past its end', () => {
    const list = questionsForPhone([
      question('open'),
      question('answered', { state: 'answered' }),
      question('expired', { state: 'expired' }),
      question('late', { expiresAt: NOW - 1 }),
    ], NOW);
    expect(list.map((x) => x.id)).toEqual(['open']);
    expect(list[0]).toMatchObject({
      agent: { id: 'orch', name: 'Tars-Orchestrator' }, project: 'tars', question: 'Staging or prod?',
      askedAt: iso(NOW - 120_000), expiresAt: iso(NOW + 3_600_000), leftMs: 3_600_000,
    });
  });

  it('9. masks, cleans and cuts a question\'s text, context and choices, and keeps its lines apart', () => {
    const [q] = questionsForPhone([question('q', {
      question: `Ship it${ZW}?\nThe key is ${KEY}`,
      context: `${'c'.repeat(PHONE_CUTS.context + 100)}`,
      options: [{ label: `Sta${RLO}ging`, line: `the safe one ${KEY}` }, { label: 'Prod' }],
      chat: { id: 'c1', tag: `[tars #2 Release${BEL}]` },
    })], NOW);
    for (const s of strings(q)) {
      expect(HIDDEN.test(s), JSON.stringify(s)).toBe(false);
      expect(s).not.toContain('AbCdEfGh');
    }
    expect(q.question.split('\n')).toHaveLength(2);
    expect(q.question.startsWith('Ship it?\nThe key is ')).toBe(true);
    expect(q.context!.length).toBe(PHONE_CUTS.context);
    expect(q.cut).toBe(true);
    expect(q.chat).toBe('[tars #2 Release]');
  });

  it('10. keeps the choices in their order, each with its place as its index', () => {
    const [withChoices, without] = questionsForPhone([
      question('q1', { options: [{ label: 'Staging', line: 'the safe one' }, { label: 'Prod' }, { label: 'Neither' }] }),
      question('q2', { askedAt: NOW - 60_000 }),
    ], NOW);
    expect(withChoices.options).toEqual([
      { index: 0, label: 'Staging', line: 'the safe one' }, { index: 1, label: 'Prod' }, { index: 2, label: 'Neither' },
    ]);
    expect(without.options).toBeUndefined();
    expect(withChoices.cut).toBeUndefined();
  });

  it('11. lists the oldest question first', () => {
    const list = questionsForPhone([question('new', { askedAt: NOW - 1_000 }), question('old', { askedAt: NOW - 90_000 })], NOW);
    expect(list.map((x) => x.id)).toEqual(['old', 'new']);
  });
});
