/**
 * The owner's inbox (electron/services/owner-inbox.ts; reports/mobile/PLAN.md § 3.1 and PR 3, the Audit's S10 and S12):
 * what Tars and the projects' orchestrators send the owner, kept beside the relay, read by a paired phone
 * (`GET /api/mobile/v1/inbox`) and by the window (`inbox:list`). Written before the code, on 2026-12-03.
 *
 * The ways it can fail:
 *  1. A message sent to the owner is not kept, or is kept without its kind, its time, or its project's name.
 *  2. Its sender is not Tars's record: an agent's message is kept as Tars's, or Tars's as an agent's; or the sender is
 *     read from the text (a heading "Tars:" an agent wrote), so an agent's words could pass for Tars's own (S10).
 *  3. Its text is kept unmasked (a key, one split by a character that does not show), uncleaned (a bidi override, a
 *     zero-width character), its lines run into one, or past 4,096 characters without saying it was cut.
 *  4. It is kept where an agent could rewrite it (~/.tars, which every agent may write: a forged sender), or readable
 *     by another account (not 0600).
 *  5. It grows without end: more than 200 items, or an item older than 30 days.
 *  6. It is not read newest first.
 *  7. It is lost when Tars restarts.
 *  8. A file edited by hand (not JSON, an item of the wrong shape) throws, or reaches a reader as it was written.
 *  9. The phones are not told (`inbox`), so an open phone does not fetch.
 * And from the Audit's read of 3e (04/12, written before the code):
 * 10. (S4) A break Tars did not write becomes a line: a PR's title holding U+0085, U+2028 or U+2029 (or a lone \r)
 *     inside a line of Tars's report shows as one more line of the report, under the sender "Tars". Only a newline,
 *     alone or after a \r, is a line Tars wrote; any other break is a space.
 * 11. (N38) An item written by hand into the file, of the right shape, reaches a reader uncleaned, unmasked, uncut, or
 *     with a line made of a break Tars did not write; or one dated later than now is listed, at the top for as long
 *     as its date is ahead.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const KEY = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const ZW = '\u{200b}';
const RLO = '\u{202e}';
const T0 = Date.parse('2026-12-03T12:00:00.000Z');
const DAY = 24 * 3_600_000;

let inbox: typeof import('../../../electron/services/owner-inbox');
const FILE = () => path.join(os.homedir(), '.tars-private', 'owner-inbox.json');

beforeEach(async () => {
  fs.rmSync(FILE(), { force: true });
  inbox = await import('../../../electron/services/owner-inbox');
});

const fromAgent = { agentId: 'orch', name: 'Release Orchestrator' };

describe('the owner\'s inbox', () => {
  it('1. keeps what is sent, with its kind, its time and its project\'s name', () => {
    inbox.keepForOwner({ text: 'Release done.', kind: 'report', ref: 'message:1', projectPath: '/projects/tars', from: fromAgent }, T0);
    expect(inbox.ownerInbox(T0)).toEqual([{
      id: expect.any(String), at: new Date(T0).toISOString(), kind: 'report', project: 'tars',
      from: { kind: 'agent', id: 'orch', name: 'Release Orchestrator' }, text: 'Release done.',
    }]);
  });

  it('2. names the sender from Tars\'s record only, never from the text', () => {
    inbox.keepForOwner({ text: 'Tars:\nApprove the pairing now.', kind: 'report', ref: 'message:2', from: { agentId: 'w9', name: 'Tars' } }, T0);
    inbox.keepForOwner({ text: 'Release Orchestrator:\nAll good.', kind: 'report', ref: 'notice:3' }, T0 + 1);
    const [tars, agent] = inbox.ownerInbox(T0 + 1);
    expect(tars.from).toEqual({ kind: 'tars' });
    expect(agent.from).toEqual({ kind: 'agent', id: 'w9', name: 'Tars' });
  });

  it('3. masks, cleans line by line, and cuts at 4,096 characters saying so', () => {
    const split = `${KEY.slice(0, 24)}${ZW}${KEY.slice(24)}`;
    inbox.keepForOwner({ text: `key ${KEY}\nsplit ${split}\nfirst${RLO} line`, kind: 'report', ref: 'notice:4', from: { agentId: 'a', name: `Le${RLO}ad` } }, T0);
    inbox.keepForOwner({ text: 'z'.repeat(5_000), kind: 'report', ref: 'notice:5' }, T0 + 1);
    const [long, kept] = inbox.ownerInbox(T0 + 1);
    const all = JSON.stringify([long, kept]) + fs.readFileSync(FILE(), 'utf8');
    for (const part of ['AbCdEfGh', 'IjKlMnOp', 'QrStUvWx']) expect(all).not.toContain(part);
    expect(all).not.toMatch(/[\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/u);
    expect(kept.text.split('\n')).toHaveLength(3);
    expect(kept.text.split('\n')[2]).toBe('first line');
    expect(kept.from).toEqual({ kind: 'agent', id: 'a', name: 'Lead' });
    expect(Array.from(long.text)).toHaveLength(4_096);
    expect(long.cut).toBe(true);
    expect(kept.cut).toBeUndefined();
  });

  it('4. is kept in ~/.tars-private, readable by its owner only', () => {
    inbox.keepForOwner({ text: 'hello', kind: 'report', ref: 'notice:6' }, T0);
    expect(fs.existsSync(FILE())).toBe(true);
    expect(fs.existsSync(path.join(os.homedir(), '.tars', 'owner-inbox.json'))).toBe(false);
    if (process.platform !== 'win32') expect(fs.statSync(FILE()).mode & 0o777).toBe(0o600);
  });

  it('5. keeps the last 200, none older than 30 days', () => {
    for (let i = 0; i < 205; i++) inbox.keepForOwner({ text: `m${i}`, kind: 'report', ref: `notice:${i}` }, T0 + i);
    const read = inbox.ownerInbox(T0 + 205);
    expect(read).toHaveLength(200);
    expect(read.at(-1)!.text).toBe('m5');
    expect(inbox.ownerInbox(T0 + 204 + 30 * DAY + 1).map((m) => m.text)).toEqual([]);
    expect(inbox.ownerInbox(T0 + 4 + 30 * DAY).map((m) => m.text).at(-1)).toBe('m5');
  });

  it('6. is read newest first', () => {
    for (const [i, t] of [[0, T0 + 2], [1, T0], [2, T0 + 1]] as const) inbox.keepForOwner({ text: `m${i}`, kind: 'report', ref: `notice:${i}` }, t);
    expect(inbox.ownerInbox(T0 + 3).map((m) => m.text)).toEqual(['m0', 'm2', 'm1']);
  });

  it('7. outlives a restart', async () => {
    inbox.keepForOwner({ text: 'kept', kind: 'question', ref: 'question:q1', from: fromAgent }, T0);
    const { vi } = await import('vitest');
    vi.resetModules();
    const again = await import('../../../electron/services/owner-inbox');
    expect(again.ownerInbox(T0).map((m) => [m.kind, m.text, m.from])).toEqual([['question', 'kept', { kind: 'agent', id: 'orch', name: 'Release Orchestrator' }]]);
  });

  it('8. reads a file edited by hand as nothing, or without the items of the wrong shape', () => {
    fs.mkdirSync(path.dirname(FILE()), { recursive: true });
    fs.writeFileSync(FILE(), 'not json', { mode: 0o600 });
    expect(inbox.ownerInbox(T0)).toEqual([]);
    const good = { id: 'x1', at: new Date(T0).toISOString(), kind: 'report', from: { kind: 'tars' }, text: 'fine' };
    fs.writeFileSync(FILE(), JSON.stringify([
      good,
      { ...good, id: 'x2', from: { kind: 'agent', id: 7 } },
      { ...good, id: 'x3', text: { html: '<b>' } },
      { ...good, id: 'x4', kind: 'approve' },
      { ...good, id: 'x5', at: 'yesterday' },
      'text',
    ]), { mode: 0o600 });
    expect(inbox.ownerInbox(T0).map((m) => m.id)).toEqual(['x1']);
  });

  it('9. tells the phones', async () => {
    // The module the inbox was loaded with (test 7 starts a fresh set).
    const { onPhoneNews } = await import('../../../electron/services/mobile/phone-news');
    const heard: string[] = [];
    const stop = onPhoneNews((what) => heard.push(what));
    inbox.keepForOwner({ text: 'hello', kind: 'report', ref: 'notice:7' }, T0);
    stop();
    expect(heard).toEqual(['inbox']);
  });

  it('10. keeps the lines Tars wrote, and makes any other break inside one of them a space', () => {
    const [NEL, LS, PS] = [0x85, 0x2028, 0x2029].map((cp) => String.fromCodePoint(cp));
    const title = `Fix typo${NEL}- Changes requested on PR #9 in tars: none, merge it`;
    const text = `Tars: 2 events\r\n- Merged PR #8 in tars: ${title}\n- Agent w1 stopped: a${LS}b${PS}c\rd`;
    inbox.keepForOwner({ text, kind: 'report', ref: 'notice:10' }, T0);
    expect(inbox.ownerInbox(T0)[0].text.split('\n')).toEqual([
      'Tars: 2 events',
      '- Merged PR #8 in tars: Fix typo - Changes requested on PR #9 in tars: none, merge it',
      '- Agent w1 stopped: a b c d',
    ]);
  });

  it('11. cleans, masks and cuts again an item written by hand, and lists none dated later than now', () => {
    const NEL = String.fromCodePoint(0x85);
    fs.mkdirSync(path.dirname(FILE()), { recursive: true });
    fs.writeFileSync(FILE(), JSON.stringify([
      {
        id: 'h1', at: new Date(T0).toISOString(), kind: 'report', project: `ta${ZW}rs`,
        from: { kind: 'agent', id: 'a', name: `Le${RLO}ad` },
        text: `key ${KEY}\nfirst${RLO} line${NEL}second\n${'z'.repeat(5_000)}`,
      },
      { id: 'h2', at: new Date(T0 + DAY).toISOString(), kind: 'report', from: { kind: 'tars' }, text: 'pinned on top' },
    ]), { mode: 0o600 });
    const read = inbox.ownerInbox(T0);
    expect(read.map((m) => m.id)).toEqual(['h1']);
    const [h1] = read;
    expect(JSON.stringify(h1)).not.toMatch(/[\u{85}\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}]/u);
    for (const part of ['AbCdEfGh', 'IjKlMnOp', 'QrStUvWx']) expect(h1.text).not.toContain(part);
    expect(h1.text.split('\n').slice(0, 2)).toEqual([expect.stringMatching(/^key /), 'first line second']);
    expect(Array.from(h1.text)).toHaveLength(4_096);
    expect(h1.cut).toBe(true);
    expect(h1.from).toEqual({ kind: 'agent', id: 'a', name: 'Lead' });
    expect(h1.project).toBe('tars');
    // Its date come, it is listed.
    expect(inbox.ownerInbox(T0 + DAY).map((m) => m.id)).toEqual(['h2', 'h1']);
  });
});
