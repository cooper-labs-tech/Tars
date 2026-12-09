/**
 * A paired phone's acts (electron/services/mobile/phone-acts.ts; reports/mobile/PLAN.md § 3.1's answer rows and PR 4;
 * the Audit's M5 and S13 on the plan, S1 and S2 on #750's 3c). Written before the code, on 2026-12-04.
 *
 * The ways an answer to a held permission ask (`POST /api/mobile/v1/asks/:agentId`) can fail:
 *  1. (M5) It is taken for an ask the phone did not read: the ask held for that agent now is another call, or this
 *     call's id with other fields, or none is held any more (answered in the window, ended, or another phone answered
 *     first: S13), and Tars answers the ask held now, rather than 409 with nothing changed and that ask still held.
 *  2. The handle it names is read loosely: one of another length, in capitals or not hex throws (a 500) or is taken.
 *  3. (S2 on 3c, and the orchestrator's decision of 2026-12-04 for `cut`) An allow of an ask a phone marks `hidden`
 *     (what it shows is not exactly what runs), `withheld` (Tars could not show it whole) or `cut` (the phone was shown
 *     part of it) is taken: such an ask may be declined from a phone, never allowed; or its decline is refused; or the
 *     403 does not say which of the three it was; or (the Audit's N2 on #753) an ask whose subject alone was cut, while
 *     the field it is (a Bash command) reached the phone whole, is refused all the same; or one whose subject is more
 *     than a field (a command and its timeout) and was cut is not.
 *  4. A decision a phone may not make is taken: `ask` (back to the terminal's dialog, where nobody may answer), an
 *     "always" rule, or anything else, rather than 400 with nothing changed.
 *  5. A body that is not an object, or a field missing or of the wrong type, throws or is taken, rather than 400.
 *  6. The agent and permissions.log are not told who answered: the decision does not name the phone
 *     (`phone "<name>"`), or names it with characters that do not show, or with a double quote that ends the name
 *     early (the Audit's N1 on #753).
 *  7. A decline's reason reaches the agent with characters that do not show, on several lines, or past 200 characters.
 *  8. An answer taken is not said: the phone is not told 200 with what was done, or the agent does not go on with it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';

vi.mock('../../../../electron/core/agent-manager', () => ({ agents: new Map() }));
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }));

import { agents } from '../../../../electron/core/agent-manager';
import {
  answerPermission, heldAsks, holdPermissionAsk, PERMISSION_LOG, questionFingerprint, resetPermissionAsks,
} from '../../../../electron/services/permission-asks';
import { askHandle } from '../../../../electron/services/mobile/phone-reads';
import { answerAsk } from '../../../../electron/services/mobile/phone-acts';
import type { AgentStatus } from '../../../../electron/types';

const ZW = String.fromCodePoint(0x200b);
const RLO = String.fromCodePoint(0x202e);
const PHONE = { id: 'd1', name: 'Phone A' };
const LONG = 60 * 60_000;

function agent(id = 'a1'): AgentStatus {
  const a = { id, name: 'Backend', status: 'running', projectPath: '/p/tars', skills: [], output: [] } as unknown as AgentStatus;
  (agents as Map<string, AgentStatus>).set(id, a);
  return a;
}

/** The mod asks about a call: held for the window, as hooks-routes holds it. The promise is what the agent gets. */
function hold(a: AgentStatus, toolUseId: string, command: string, more: { withheld?: boolean; timeout?: string } = {}) {
  const fields: Record<string, string> = { command, ...(more.timeout ? { timeout: more.timeout } : {}) };
  const decided = holdPermissionAsk(a, { tool: 'Bash', toolUseId, fields, waitingOn: undefined, ...(more.withheld ? { withheld: true } : {}) }, () => {}, LONG, LONG);
  return { decided, toolUseId, handle: askHandle(questionFingerprint('Bash', fields)) };
}

const body = (h: { toolUseId: string; handle: string }, decision: string, reason?: string) =>
  ({ toolUseId: h.toolUseId, handle: h.handle, decision, ...(reason === undefined ? {} : { reason }) });
const heldIds = () => heldAsks().map((h) => h.toolUseId);

beforeEach(() => {
  vi.useFakeTimers();
  (agents as Map<string, AgentStatus>).clear();
  resetPermissionAsks();
  fs.rmSync(PERMISSION_LOG, { force: true });
});
afterEach(() => {
  resetPermissionAsks();
  vi.useRealTimers();
});

describe('a phone\'s answer to a held ask', () => {
  it('1. is taken only for the ask it read: another call, other fields, or none held is 409, and the ask held stays', async () => {
    const a = agent();
    const first = hold(a, 'toolu_1', 'npm test');
    const second = hold(a, 'toolu_2', 'npm run lint');
    expect(await first.decided).toMatchObject({ decision: 'ask' });
    expect(answerAsk(PHONE, 'a1', body(first, 'allow')).status).toBe(409);
    expect(answerAsk(PHONE, 'a1', body({ toolUseId: 'toolu_2', handle: first.handle }, 'allow')).status).toBe(409);
    expect(answerAsk(PHONE, 'a1', body({ toolUseId: 'toolu_1', handle: second.handle }, 'allow')).status).toBe(409);
    expect(heldIds()).toEqual(['toolu_2']);
    // The same call's id, asked again with other fields: another ask, another handle.
    const changed = hold(a, 'toolu_2', 'npm run lint -- --fix');
    expect(answerAsk(PHONE, 'a1', body(second, 'allow')).status).toBe(409);
    expect(heldIds()).toEqual(['toolu_2']);
    // Answered in the window first: the phone's answer comes second.
    expect(answerPermission('a1', 'deny', 'the user')).toBe(true);
    expect(answerAsk(PHONE, 'a1', body(changed, 'allow')).status).toBe(409);
    expect(answerAsk(PHONE, 'nobody', body(changed, 'deny')).status).toBe(409);
  });

  it('2. reads a handle of another length, in capitals or not hex as no handle: 400, and the ask stays', () => {
    const h = hold(agent(), 'toolu_1', 'npm test');
    for (const handle of [h.handle.slice(1), `${h.handle}0`, h.handle.toUpperCase(), 'z'.repeat(64), 64]) {
      expect(answerAsk(PHONE, 'a1', { toolUseId: 'toolu_1', handle, decision: 'allow' }).status, String(handle)).toBe(400);
    }
    expect(heldIds()).toEqual(['toolu_1']);
  });

  it('3. never allows an ask marked hidden, withheld or cut, says which, and takes its decline', async () => {
    const a = agent();
    const refused = (why: string) => ({ status: 403, body: { why, error: expect.stringMatching(/^This ask can be declined from a phone, never allowed: .+\.$/) } });
    const said: string[] = [];
    const allow = (h: { toolUseId: string; handle: string }) => {
      const r = answerAsk(PHONE, 'a1', body(h, 'allow'));
      said.push(String(r.body.error));
      return r;
    };
    const hidden = hold(a, 'toolu_1', `npm test${ZW}`);
    expect(allow(hidden)).toEqual(refused('hidden'));
    expect(heldIds()).toEqual(['toolu_1']);
    expect(answerAsk(PHONE, 'a1', body(hidden, 'deny')).status).toBe(200);
    expect(await hidden.decided).toMatchObject({ decision: 'deny' });
    const crlf = hold(a, 'toolu_2', 'cd build\r\nrm -rf *');
    expect(allow(crlf)).toEqual(refused('hidden'));
    expect(answerAsk(PHONE, 'a1', body(crlf, 'deny')).status).toBe(200);
    const withheld = hold(a, 'toolu_3', 'npm test', { withheld: true });
    expect(allow(withheld)).toEqual(refused('withheld'));
    expect(heldIds()).toEqual(['toolu_3']);
    expect(answerAsk(PHONE, 'a1', body(withheld, 'deny')).status).toBe(200);
    expect(await withheld.decided).toMatchObject({ decision: 'deny' });
    // A command with a timeout: its subject is more than the command, and past what a phone shows of it (500
    // characters), so the phone read part of it. (A field past 2,000 never reaches a phone: the hook sends that call to
    // the terminal's dialog, ASKED_FIELD_CAP.)
    const cut = hold(a, 'toolu_4', `npm run e2e -- ${'--grep case '.repeat(50)}`, { timeout: '600000' });
    expect(allow(cut)).toEqual(refused('cut'));
    expect(heldIds()).toEqual(['toolu_4']);
    expect(answerAsk(PHONE, 'a1', body(cut, 'deny')).status).toBe(200);
    expect(await cut.decided).toMatchObject({ decision: 'deny' });
    // Each 403 gives its reason in words too: the two for hidden alike, the three reasons apart.
    expect(said[0]).toBe(said[1]);
    expect(new Set(said).size).toBe(3);
    // A command past the subject's 500 characters but within a field's 2,000: the phone read it whole, as the command.
    const long = hold(a, 'toolu_5', `npm run e2e -- ${'--grep case '.repeat(50)}`);
    expect(answerAsk(PHONE, 'a1', body(long, 'allow'))).toEqual({ status: 200, body: { state: 'allowed' } });
    expect(await long.decided).toMatchObject({ decision: 'allow' });
  });

  it('4. takes no decision but allow or deny: 400, and the ask stays', () => {
    const h = hold(agent(), 'toolu_1', 'npm test');
    for (const decision of ['ask', 'always', 'allowAlways', 'Allow', '', undefined]) {
      expect(answerAsk(PHONE, 'a1', body(h, decision as string)).status, String(decision)).toBe(400);
    }
    expect(heldIds()).toEqual(['toolu_1']);
  });

  it('5. reads a body of the wrong shape as 400, never a throw', () => {
    const h = hold(agent(), 'toolu_1', 'npm test');
    for (const b of [null, undefined, [], 'allow', 7, { handle: h.handle, decision: 'allow' }, { toolUseId: 7, handle: h.handle, decision: 'allow' },
      { toolUseId: 'toolu_1', decision: 'allow' }, { ...body(h, 'deny'), reason: 7 }, { ...body(h, 'deny'), reason: { text: 'no' } }]) {
      expect(answerAsk(PHONE, 'a1', b).status, JSON.stringify(b)).toBe(400);
    }
    expect(heldIds()).toEqual(['toolu_1']);
  });

  it('6. tells the agent and the log which phone answered, its name cleaned', async () => {
    const h = hold(agent(), 'toolu_1', 'npm test');
    expect(answerAsk({ id: 'd2', name: `Pho${RLO}ne${ZW} B` }, 'a1', body(h, 'allow'))).toEqual({ status: 200, body: { state: 'allowed' } });
    expect(await h.decided).toMatchObject({ decision: 'allow', reason: 'phone "Phone B" allowed it in Tars' });
    const log = fs.readFileSync(PERMISSION_LOG, 'utf8');
    expect(log).toContain('allow by phone "Phone B"');
    expect(log).not.toMatch(/[\u{200b}\u{202e}]/u);
    // A double quote in the name never ends it early.
    const quoted = hold(agent(), 'toolu_2', 'npm run lint');
    expect(answerAsk({ id: 'd3', name: 'A" B' }, 'a1', body(quoted, 'deny')).status).toBe(200);
    expect(await quoted.decided).toMatchObject({ reason: 'phone "A\' B" refused it in Tars' });
    expect(fs.readFileSync(PERMISSION_LOG, 'utf8')).toContain('deny by phone "A\' B": npm run lint');
  });

  it('7. passes a decline\'s reason on one line, cleaned and cut', async () => {
    const h = hold(agent(), 'toolu_1', 'npm test');
    const reason = `Not${ZW} now,${RLO}\nuse the staging one. ${'x'.repeat(400)}`;
    expect(answerAsk(PHONE, 'a1', body(h, 'deny', reason))).toEqual({ status: 200, body: { state: 'declined' } });
    const got = (await h.decided) as { decision: string; reason: string };
    expect(got.decision).toBe('deny');
    const why = got.reason.replace('phone "Phone A" refused it in Tars: ', '');
    expect(why.startsWith('Not now, use the staging one. x')).toBe(true);
    expect(why).not.toMatch(/[\n\r\u{200b}\u{202e}]/u);
    expect(why.length).toBeLessThanOrEqual(200);
  });

  it('8. says what it did, and the agent goes on with it', async () => {
    const a = agent();
    const h = hold(a, 'toolu_1', 'npm test');
    expect(a.status).toBe('waiting');
    expect(answerAsk(PHONE, 'a1', body(h, 'deny'))).toEqual({ status: 200, body: { state: 'declined' } });
    expect(await h.decided).toMatchObject({ decision: 'deny', reason: 'phone "Phone A" refused it in Tars' });
    expect(a.status).toBe('running');
    expect(heldIds()).toEqual([]);
  });
});
