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
 *  2. A control, bidi or zero-width character in an ask's text reaches the phone; or a field's lines are run into one,
 *     so a command's second line reads as an argument of its first.
 *  3. A field past its cut reaches the phone whole, or is cut without the ask saying so (`cut`), so an app could take
 *     a part for the whole; or an ask whose fields are whole says it was cut.
 *  4. An ask reaches the phone without the call it is about (`toolUseId`) and the fingerprint of what was asked, which
 *     an answer must name (M5); or an ask Tars does not hold (an agent gone, or no question on it) is listed.
 *  5. Its time left is not counted from its end (`until`), or goes below 0.
 *  6. A withheld ask loses its mark, so an app could offer to allow what nobody was shown.
 *  7. The asker is named from what an agent wrote rather than from Tars's record (its name, its project's folder), or
 *     the name is not cleaned and cut as a phone's own name is.
 *  8. A question that is answered, expired, or past its end is listed.
 *  9. A question's text, context or choices reach the phone unmasked, uncleaned or uncut (as 1 to 3), or the lines of
 *     its text are run into one.
 * 10. A question's choices are lost or reordered, or a choice's index is not its place: an answer names one by it (N6).
 * 11. Asks and questions come in no set order: the oldest first.
 */

import { describe, it, expect } from 'vitest';
import { asksForPhone, questionsForPhone, PHONE_CUTS, type AskRow, type QuestionRow } from '../../../../electron/services/mobile/phone-reads';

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
    // The names and the subject are one line, as a phone's name is.
    expect(ask.subject).toBe('npm test rm -rf ~/build');
    expect(ask.tool).toBe('Bash');
    expect(ask.agent.name).toBe('Tars-Orchestrator');
  });

  it('3. cuts a field past its length and says so; an ask whose fields are whole is not marked', () => {
    const long = 'x'.repeat(PHONE_CUTS.field + 500);
    const [cutAsk, whole] = asksForPhone([
      row('a', { ask: { fields: { command: long } } }),
      row('b', { ask: { subject: 'y'.repeat(PHONE_CUTS.subject + 400), fields: { command: 'npm test' } }, held: {} }),
    ], NOW);
    expect(cutAsk.fields.command.length).toBe(PHONE_CUTS.field);
    expect(cutAsk.fields.command.endsWith('…')).toBe(true);
    expect(cutAsk.cut).toBe(true);
    // A long subject is cut, but the fields an answer rests on are whole.
    expect(whole.subject.length).toBe(PHONE_CUTS.subject);
    expect(whole.cut).toBeUndefined();
  });

  it('4. carries the call and the fingerprint Tars holds, and lists only the asks it holds', () => {
    const asks = asksForPhone([
      row('a', { held: { toolUseId: 'toolu_1', fingerprint: 'a1'.repeat(32) } }),
      { agent: undefined, held: { agentId: 'gone', toolUseId: 'toolu_2', fingerprint: 'b2'.repeat(32) } },
      row('c', { agent: { permissionAsk: undefined } }),
    ], NOW);
    expect(asks.map((x) => [x.agent.id, x.toolUseId, x.fingerprint])).toEqual([['a', 'toolu_1', 'a1'.repeat(32)]]);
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
