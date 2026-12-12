import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { TraceStore, gateAsSent } from '../../electron/services/trace-store';
import { TraceUploader } from '../../electron/services/trace-upload';
import { parseVerdict, recordVerdict, ciVerdicts, relinkSession, type VerdictDeps } from '../../electron/services/gate-verdicts';
import { registerVerdictRoutes, type VerdictRouteDeps } from '../../electron/services/api-routes/verdict-routes';
import { sessionDocument } from '../../electron/services/trace-export';
import { windowsHomeSpellings } from '../../electron/platform/home-spellings';

/**
 * Gate verdicts as data (trace feature B2): QA's, the Audit's or CI's MERGE or NO-MERGE on a pull request's head,
 * recorded by the agent that gates, linked to the traced turns that made that head or an ancestor of it on the pull
 * request's branch, and carried in those sessions' outcome as `gates`.
 *
 * How it fails, written before the code (27/11):
 * 1. A verdict for a head no traced turn made is refused, or links to a session anyway, or moves one.
 * 2. A head reached by several turns (a turn that made no commit leaves the head as it was), or by several sessions,
 *    links only one of them.
 * 3. Turns whose head is an ancestor of the judged one on the pull request's branch are left out; or, after a force
 *    push, turns whose head is no longer an ancestor are linked; or turns of another branch are.
 * 4. A verdict recorded twice is two records, or moves the sessions' change sequence twice; a changed verdict for the
 *    same gate, pull request and head is a second entry instead of the latest.
 * 5. A verdict recorded without an agent's own token, or naming another agent than the token's, is taken; the record
 *    does not keep who recorded it.
 * 6. gh absent, or slow, makes the record fail or hang; without it and without a branch given, ancestors are guessed.
 * 7. A verdict links to sessions of another project than the recording agent's.
 * 8. A malformed verdict (an unknown gate or verdict, a pull request that is not a number, a head that is not a hash,
 *    a negative count) is written.
 * 9. A deleted session keeps its links.
 * 10. The upload sends a gate's report path (a local path). (Since the Audit's C1 on #723, 02/12: it sends the path as
 *     25 to 27 keep it, never a path that names the account or the folders above the project.)
 * 11. CI: checks all passed are not a MERGE, one failed not a NO-MERGE; checks still running, none at all, or gh
 *     absent record something.
 * Added before its code, once the code above was written and the back office's limit read (27/11):
 * 12. A long session gated on many heads outgrows what the back office takes for an outcome (16 KiB): every verdict
 *     on a head lists every turn before it, so its upload is refused whole. The turns go as ranges, and the newest
 *     gates are kept within a budget, the others counted.
 * Added before their code after the Audit's NO-MERGE at a3047a696 and the orchestrator's decision (28/11):
 * 13. A verdict recorded while the session that made the head still runs is wiped when that session ends (its end
 *     writes a whole new outcome), and its ancestor turns are never linked (the branch was read from the outcome,
 *     which only the end writes).
 * 14. An agent records gate `ci`, over the record Tars read from the pull request's checks.
 * 15. An agent records a qa or audit verdict on its own work: one of its own traced turns moved its checkout to the
 *     judged head or to a linked ancestor. A turn of its own that only sat on the head is not its work.
 * 16. The recorder's name and role are not kept from the fleet with the verdict, or not exported, or taken from the
 *     body; the upload carries the name, which it carries for no agent.
 * 17. An end head from the store that is not a hash reaches git (as an option, for one starting with `-`).
 * 18. The ancestor checks run on past an overall deadline (up to 200 heads, 5 s each).
 * Added before their code, the Audit's two Infos at 88bfcfcd9 (28/11); "own work" is now a commit the recorder's own
 * turn made (one between its start and end heads, committed during that turn), so 15's fixture dates its commits:
 * 19. A recorder that names another branch than its own has its own ancestor commits left out of the check, and
 *     records a verdict on its own work.
 * 20. A traced gate whose own turn only checked out or pulled the judged head (it moved HEAD to a commit made before
 *     the turn) is refused as if that were its work; or one whose own commit is on another line than the judged head
 *     is refused.
 * 21. The check of the recorder's own work, bounded by the same deadline, records the verdict when it could not
 *     finish (it must refuse, and the route say why, 503).
 * Added before their code, the Audit's C5 on the back office's read contract (01/12; the upload API v1, Outcome,
 * `gates[].testCmdHash`):
 * 22. The upload sends a gate's test command as the recorder gave it (paths, arguments, an inline variable), or does
 *     not send `testCmdHash`, the SHA-256 of that command in 64 lowercase hex, exactly (scrubbing must not touch it);
 *     or a gate with no command is given a hash. (QA's gate at 57df67976, after the code, which already met it:) or
 *     the hash is of another text than the command as given: trimmed, it would not match the same command elsewhere.
 * 23. The local record (the window, the export the local reader reads) loses the command.
 * 24. Commands shorter than their hash make the uploaded outcome outgrow the back office's 16 KiB while the stored one
 *     fits its budget.
 * Added before their code, the Audit's C1 on #723 (02/12; the upload API v1, Outcome, `gates[].report`: "a path in the
 * project's reports, relative"); a recorder gives any string up to 1,000 characters, and this project's reports are
 * absolute paths under the owner's home:
 * 25. A report under the recorder's folder or its project is recorded with that folder's absolute path (the account's
 *     name, the folders above it): it must be relative to it, with forward slashes.
 * 26. A report outside them (another absolute path, `~/…`, one that climbs with `..`, a Windows drive or UNC path)
 *     keeps its folders: only its file name stays, as `<path>/<name>`, the form the back office masks to itself. A
 *     relative path that stays inside is kept as given.
 * 27. The upload leaves the report out (the contract names it), or sends one an older build recorded absolute as it
 *     is: it goes masked.
 * Added before their code, the Audit's M1 at 47bb603d2 (02/12: a deny-list keeps missing forms, so an allow-list):
 * 28. A report in a form the deny-list missed is kept, or goes up, as given: a file: or other URL
 *     (file:///Users/<name>/…, FILE:/…, file://localhost/…, vscode://file/…), a home by a user's name (~<name>/…), a
 *     drive-relative Windows path (C:Users\<name>\…), a percent-encoded climb (reports/%2e%2e/…). Only a plain relative
 *     path (segments of letters, digits, dot, dash and underscore, none of them . or ..) is kept as given; anything else
 *     is <path>/<file name>, or <path> when the file name is not of that kind; a relative result under the project too.
 * 29. A path naming the account (a segment equal to the account's user name, case aside, relative or not) is kept or
 *     sent with it: it is masked, to <path> when the file name is the account's name.
 * Added before its code, the Audit's I-1 at 57df67976:
 * 30. The scrub grows the outcome after the size accounting (a known secret of 8 characters or more becomes
 *     <REDACTED:known_secret>, up to 16 characters longer each time): an outcome repeating one fits the 12 KiB budget
 *     before the scrub and passes the back office's 16 KiB after, the batch is refused and the install's upload stalls.
 *     The upload must drop gates, the oldest first, counted in gatesOmitted, until the scrubbed outcome fits.
 *     On qa/traces-stack the masks are numbered and kept with the session: a part of the account's own name (3 letters)
 *     becomes <PERSON_n>, and a trial that numbered on the session's own numbering would keep numbers for the gates it
 *     dropped. Only what is sent may take a number.
 * Added before their code, the Audit's I-3 and I-4 at 880bd04b0 (the owner's name):
 * 31. The name looked for is the account's user name only, while the home folder's own name can differ (a macOS account
 *     renamed, a Windows profile folder `name.DOMAIN`): a segment equal to the home's name is kept, or sent, as given.
 *     The home itself, in each spelling the error reports know (platform/home-spellings.ts), keeps its file name only.
 * 32. Only a segment equal to the name is masked: `<name>-gate.md` or `notes_<NAME>.md` keeps it. A name of 4 letters
 *     or more is looked for inside each segment, case aside; a shorter one only as a whole segment (`kazoo.md` stays).
 Added before its code, QA's NO-MERGE on #896 at 3b0cec7fa8 (12/12, test 21 red now and then):
 * 33. A git call of the own-work check that ran past its time passes as a turn git cannot read, and the verdict is
 *     recorded, when the clock still shows time left: a timer falls at its time give or take a millisecond, and the
 *     check read the clock (`left() <= 0`), not the error. Whether the turn's log or an ancestor check ran late,
 *     safeGit's bound (`killed`) or the check's own, it must refuse as unchecked, whatever time is left.
 *     (The Audit's NO-MERGE at 4240219398, before its code.) Or git fails another way and the check reads it as a no:
 *     an ancestor check that exits 128 (the judged head is not in the folder: pushed over the recorder's own commit
 *     and not fetched, so it contains that commit), or a log that fails for any reason but its commits being gone (git
 *     absent, a signal, a folder no longer a repository). Only exit 1 is a no, and only a log git says has a bad
 *     revision or object (128, in locale C) passes its turn: a turn whose commits git no longer has proves nothing.
 *     (The orchestrator, after the Audit's MERGE at af38d946e2, before its code.) Or the turn's commits are gone and
 *     the judged head is not in the folder either (pruned, or made in another clone): the turn passes as gone with no
 *     ancestor check at all, and the check says clear. A gone turn passes only when the judged head is in the folder.
 */

let home: string;
let repo: string;
let store: TraceStore;
const T = 1_800_000_000_000;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgSign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const commit = (file: string, text: string, msg: string) => { fs.writeFileSync(path.join(repo, file), text); git('add', '-A'); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };
/** A commit git dates at `atMs` (author and committer), as one a turn running then made. */
const commitAt = (file: string, text: string, msg: string, atMs: number) => {
  fs.writeFileSync(path.join(repo, file), text);
  git('add', '-A');
  const date = `@${Math.floor(atMs / 1000)} +0000`;
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgSign=false', 'commit', '-q', '-m', msg], { cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  return git('rev-parse', 'HEAD');
};

/**
 * A session of `project` on `branch` whose turns ended on these heads (started on `starts`, unknown when not given),
 * by `agentId`; still running when `end` is false.
 */
function session(traceId: string, project: string, branch: string, heads: string[], startedAt = T, opts: { agentId?: string; starts?: string[]; end?: boolean } = {}) {
  const agentId = opts.agentId ?? 'worker';
  store.openTrace({ traceId, projectPath: project, agentId, harness: 'qwen-code', endpointId: 'ep-000001', model: 'm', startedAt });
  const body = (v: unknown) => Buffer.from(JSON.stringify(v));
  // Each turn carries the turns before it, words and answers, as a harness sends them: a request with its words alone
  // would read as a rewrite of the session's history (trace feature C2), which opens no turn.
  const history: unknown[] = [{ role: 'system', content: 's' }];
  heads.forEach((h, i) => {
    const at = startedAt + 1000 * (i + 1);
    history.push({ role: 'user', content: `turn ${i}` });
    store.ingest({
      traceId, agentId, surface: 'openai_chat', startedAt: at, endedAt: at + 10, status: 200, contentType: 'application/json',
      requestBody: body({ model: 'm', messages: [...history], tools: [{ type: 'function', function: { name: 'bash' } }] }),
      responseBody: body({ choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      attempts: 1, heldMs: 0,
    });
    history.push({ role: 'assistant', content: 'done' });
    store.setTurnWorkspace(traceId, at, { endHead: h, ...(opts.starts ? { startHead: opts.starts[i] } : {}) });
  });
  if (opts.end !== false) store.endTrace(traceId, startedAt + 100_000, { branch, head: heads[heads.length - 1] });
}

const gatesOf = (traceId: string) => (store.session(traceId)!.outcome?.gates ?? []) as Array<Record<string, unknown>>;
const noGh: VerdictDeps['gh'] = () => Promise.reject(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));

let c0: string; let c1: string; let c2: string; let c2b: string; let other: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-verdicts-'));
  repo = path.join(home, 'project-a');
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  c0 = commit('readme.md', 'base\n', 'c0');
  git('checkout', '-q', '-b', 'feat/x');
  c1 = commit('a.txt', 'one\n', 'c1');
  c2 = commit('a.txt', 'one\ntwo\n', 'c2');
  // The branch force-pushed: c2 rewritten as c2b, on c1.
  git('checkout', '-q', '-b', 'rewritten', c1);
  c2b = commit('a.txt', 'one\nTWO\n', 'c2 rewritten');
  git('checkout', '-q', '-b', 'feat/other', 'main');
  other = commit('b.txt', 'other\n', 'other branch');
  store = new TraceStore(path.join(home, 'traces.db'));
  session('s1', repo, 'feat/x', [c1, c2, c2]);
  session('s2', repo, 'feat/x', [c2], T + 200_000);
  session('s3', repo, 'feat/other', [other], T + 300_000);
  // On main, ended on c0: an ancestor of every head here, but not on the pull request's branch.
  session('s4', repo, 'main', [c0], T + 350_000);
  session('q1', '/elsewhere/project-q', 'feat/x', [c2], T + 400_000);
});
afterEach(() => {
  store.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const caller = () => ({ agentId: 'qa-agent', projectPath: repo, folder: repo });
const deps = (over: Partial<VerdictDeps> = {}): VerdictDeps => ({ store, gh: noGh, now: () => T + 1_000_000, ...over });
const v = (over: Record<string, unknown> = {}) => {
  const p = parseVerdict({ gate: 'qa', pr: 12, head: c2, verdict: 'merge', branch: 'feat/x', testCommand: 'npm test', passed: 40, failed: 0, skipped: 2, report: '/home/someone/reports/qa-12.md', ...over });
  if (!p.ok) throw new Error(p.error);
  return p.verdict;
};

describe('gate verdicts', () => {
  it('1: a verdict for a head no traced turn made is kept, links nothing, and moves no session', async () => {
    const seq = store.seqOf('s1');
    const r = await recordVerdict(deps(), caller(), v({ head: 'f'.repeat(40) }));
    expect(r.recorded).toBe(true);
    expect(r.linked).toEqual([]);
    expect(store.seqOf('s1')).toBe(seq);
    expect(gatesOf('s1')).toEqual([]);
  });

  it('2 and 3: every turn on the head, in every session of the project, and the ancestors on the branch', async () => {
    const seq = store.seqOf('s1')!;
    const r = await recordVerdict(deps(), caller(), v());
    expect(r.linked.map(l => `${l.traceId}:${l.turnIndex}`).sort()).toEqual(['s1:0', 's1:1', 's1:2', 's2:0']);
    expect(gatesOf('s1')).toEqual([{ kind: 'qa', verdict: 'merge', at: T + 1_000_000, pr: 12, head: c2, turns: [[0, 2]], by: 'qa-agent', testCommand: 'npm test', passed: 40, failed: 0, skipped: 2, report: '<path>/qa-12.md' }]);
    expect(store.seqOf('s1')!).toBeGreaterThan(seq);
    expect(gatesOf('s3'), 'another branch').toEqual([]);
    expect(gatesOf('s4'), 'an ancestor on another branch').toEqual([]);
  });

  it('3: after a force push, the old head\'s turns are not linked, the common ancestor\'s are', async () => {
    const r = await recordVerdict(deps(), caller(), v({ head: c2b, branch: 'feat/x' }));
    expect(r.linked.map(l => `${l.traceId}:${l.turnIndex}`)).toEqual(['s1:0']);
  });

  it('4: recorded twice is one record; a changed verdict replaces it; the sequence moves only on a change', async () => {
    await recordVerdict(deps(), caller(), v());
    const seq = store.seqOf('s1');
    const again = await recordVerdict(deps(), caller(), v());
    expect(again.changed).toBe(false);
    expect(store.seqOf('s1')).toBe(seq);
    expect(gatesOf('s1')).toHaveLength(1);
    const changed = await recordVerdict(deps({ now: () => T + 2_000_000 }), caller(), v({ verdict: 'no_merge', failed: 3 }));
    expect(changed.changed).toBe(true);
    expect(gatesOf('s1')).toHaveLength(1);
    expect(gatesOf('s1')[0]).toMatchObject({ verdict: 'no_merge', failed: 3, at: T + 2_000_000 });
    expect(store.seqOf('s1')!).toBeGreaterThan(seq!);
    // Another gate on the same head is a gate of its own.
    await recordVerdict(deps(), { ...caller(), agentId: 'audit-agent' }, v({ gate: 'audit' }));
    expect(gatesOf('s1').map(g => `${g.kind}:${g.verdict}:${g.by}`).sort()).toEqual(['audit:merge:audit-agent', 'qa:no_merge:qa-agent']);
  });

  it('5: the route takes an agent\'s own token only, never a claimed name, and keeps who recorded', async () => {
    const recorded: unknown[] = [];
    const routes: Array<{ pattern: unknown; handler: (req: unknown, send: (d: unknown, s?: number) => void) => Promise<void> }> = [];
    registerVerdictRoutes({ post: (p: unknown, h: never) => routes.push({ pattern: p, handler: h }), get: () => undefined } as never, {
      callerOf: (id) => (id === 'qa-agent' ? { agentId: id, projectPath: repo, folder: repo } : undefined),
      record: async (c, verdict) => { recorded.push({ by: c.agentId, verdict }); return { recorded: true, changed: true, linked: [] }; },
    });
    const route = routes.find(r => r.pattern === '/api/verdicts')!;
    const call = async (req: Record<string, unknown>) => {
      let out: { data: unknown; status: number } = { data: null, status: 0 };
      await route.handler({ body: {}, ...req }, (data, status = 200) => { out = { data, status }; });
      return out;
    };
    const body = { gate: 'qa', pr: 12, head: c2, verdict: 'merge' };
    expect((await call({ body })).status, 'the shared token').toBe(403);
    expect((await call({ body, callerAgentId: 'qa-agent', internal: false })).status).toBe(200);
    expect((await call({ body: { ...body, agentId: 'audit-agent' }, callerAgentId: 'qa-agent' })).status, 'another agent named').toBe(403);
    expect((await call({ body: { ...body, by: 'audit-agent' }, callerAgentId: 'qa-agent' })).status, 'another recorder named').toBe(403);
    expect((await call({ body: { ...body, pr: 'twelve' }, callerAgentId: 'qa-agent' })).status, 'malformed').toBe(400);
    expect(recorded).toEqual([{ by: 'qa-agent', verdict: expect.objectContaining({ gate: 'qa', pr: 12, head: c2, verdict: 'merge' }) }]);
  });

  it('6: gh absent or slow: recorded at once, by the exact head alone when no branch is given', async () => {
    const r = await recordVerdict(deps(), caller(), v({ branch: undefined }));
    expect(r.linked.map(l => `${l.traceId}:${l.turnIndex}`).sort()).toEqual(['s1:1', 's1:2', 's2:0']);
    const slow: VerdictDeps['gh'] = () => new Promise(() => undefined);
    const at = Date.now();
    const s = await recordVerdict(deps({ gh: slow, ghTimeoutMs: 200, now: () => T + 3_000_000 }), caller(), v({ branch: undefined, gate: 'audit' }));
    expect(Date.now() - at).toBeLessThan(5_000);
    expect(s.recorded).toBe(true);
    // gh answering with the branch: the ancestors on it come in.
    const fast: VerdictDeps['gh'] = async (args) => (args.includes('view') ? JSON.stringify({ headRefName: 'feat/x' }) : '[]');
    const f = await recordVerdict(deps({ gh: fast }), caller(), v({ branch: undefined, gate: 'ci' }));
    expect(f.linked.map(l => `${l.traceId}:${l.turnIndex}`).sort()).toEqual(['s1:0', 's1:1', 's1:2', 's2:0']);
  });

  it('7: never a session of another project', async () => {
    await recordVerdict(deps(), caller(), v());
    expect(gatesOf('q1')).toEqual([]);
  });

  it('8: a malformed verdict is refused with its reason', () => {
    for (const bad of [{ gate: 'lint' }, { verdict: 'maybe' }, { pr: 'twelve' }, { pr: -1 }, { head: 'not-a-hash' }, { passed: -2 }, { failed: 1.5 }, { testCommand: 'x'.repeat(2000) }]) {
      const p = parseVerdict({ gate: 'qa', pr: 12, head: c2, verdict: 'merge', ...bad });
      expect(p.ok, JSON.stringify(bad)).toBe(false);
    }
    expect(parseVerdict({ gate: 'audit', pr: 12, head: c2.toUpperCase(), verdict: 'no_merge' })).toMatchObject({ ok: true, verdict: { head: c2 } });
  });

  it('9: a deleted session takes its links with it', async () => {
    await recordVerdict(deps(), caller(), v());
    store.remove({ traceIds: ['s1'] });
    expect(store.verdictLinksOf('s1')).toEqual([]);
    expect(store.verdictLinksOf('s2').length).toBe(1);
  });

  it('10, 27: the upload carries the gates and each report as recorded, never an absolute path', async () => {
    await recordVerdict(deps(), caller(), v());
    const u = new TraceUploader({
      store, installFile: path.join(home, 'private', 'traces-install.json'), settings: () => ({ url: '' }), setDeletion: () => {},
      eligible: () => true, scrubContext: () => ({ homeDirs: [os.homedir()], knownSecrets: [], envValues: [] }), withdrawConsent: () => {},
      client: { name: 'tars', version: '0', platform: process.platform },
    });
    const doc = u.preview('s1')!;
    const sessionRow = (doc.document.batches[0].body as { sessions: Array<{ outcome?: { gates?: Array<Record<string, unknown>> } }> }).sessions[0];
    expect(sessionRow.outcome?.gates?.[0]).toMatchObject({ kind: 'qa', verdict: 'merge', pr: 12, turns: [[0, 2]], report: '<path>/qa-12.md' });
    expect(JSON.stringify(doc.document)).not.toContain('/home/someone');
  });

  it('11: CI from the pull request\'s checks: all passed is MERGE, one failed NO-MERGE, running, none or no gh nothing', async () => {
    const checks = (list: unknown[]): VerdictDeps['gh'] => async (args) => (args.includes('checks') ? JSON.stringify(list) : JSON.stringify({ headRefName: 'feat/x', headRefOid: c2 }));
    expect((await ciVerdicts(deps({ gh: checks([{ name: 'test', bucket: 'pass' }, { name: 'lint', bucket: 'pass' }]) }), caller(), 12))?.verdict).toBe('merge');
    expect(gatesOf('s1').find(g => g.kind === 'ci')).toMatchObject({ verdict: 'merge', by: 'tars', head: c2 });
    expect((await ciVerdicts(deps({ gh: checks([{ name: 'test', bucket: 'pass' }, { name: 'lint', bucket: 'fail' }]) }), caller(), 12))?.verdict).toBe('no_merge');
    expect(await ciVerdicts(deps({ gh: checks([{ name: 'test', bucket: 'pending' }]) }), caller(), 13)).toBeNull();
    expect(await ciVerdicts(deps({ gh: checks([]) }), caller(), 14)).toBeNull();
    expect(await ciVerdicts(deps(), caller(), 15)).toBeNull();
  });

  it('12: a long session gated on many heads keeps an outcome the back office takes: ranges, the newest gates, the rest counted', async () => {
    const heads = Array.from({ length: 400 }, (_, i) => (i < 200 ? c1 : c2));
    session('long', repo, 'feat/x', heads, T + 500_000);
    for (let pr = 1; pr <= 80; pr++) {
      await recordVerdict(deps({ now: () => T + 2_000_000 + pr }), caller(), v({ pr, head: pr % 2 ? c2 : c1, testCommand: 'npm test -- --reporter=dot', report: `/home/someone/reports/qa-${pr}.md` }));
    }
    const outcome = store.session('long')!.outcome as { gates?: Array<Record<string, unknown>>; gatesOmitted?: number };
    expect(JSON.stringify(outcome).length, 'the stored outcome').toBeLessThanOrEqual(12 * 1024);
    const kept = outcome.gates ?? [];
    expect(kept.length).toBeGreaterThan(10);
    expect(kept.length + (outcome.gatesOmitted ?? 0), 'every gate kept or counted').toBe(80);
    expect(kept.map(g => g.pr), 'the newest gates kept').toContain(80);
    expect(kept.map(g => g.pr)).not.toContain(1);
    expect(kept.find(g => g.pr === 80)!.turns, 'a head on c1 (pr 80): the first 200 turns, one range').toEqual([[0, 199]]);
    expect(kept.find(g => g.pr === 79)!.turns, 'a head on c2: every turn, c1 an ancestor').toEqual([[0, 399]]);
    const u = new TraceUploader({
      store, installFile: path.join(home, 'private', 'traces-install.json'), settings: () => ({ url: '' }), setDeletion: () => {},
      eligible: () => true, scrubContext: () => ({ homeDirs: [os.homedir()], knownSecrets: [], envValues: [] }), withdrawConsent: () => {},
      client: { name: 'tars', version: '0', platform: process.platform },
    });
    const row = (u.preview('long')!.document.batches[0].body as { sessions: Array<{ outcome?: unknown }> }).sessions[0];
    expect(Buffer.byteLength(JSON.stringify(row.outcome)), 'the uploaded outcome, under the back office\'s 16 KiB').toBeLessThanOrEqual(16 * 1024);
  }, 60_000);

  /** The route, with these deps: a call gives its status and answer. */
  function routeWith(rd: VerdictRouteDeps) {
    const routes: Array<{ pattern: unknown; handler: (req: unknown, send: (d: unknown, s?: number) => void) => Promise<void> }> = [];
    registerVerdictRoutes({ post: (p: unknown, h: never) => routes.push({ pattern: p, handler: h }), get: () => undefined } as never, rd);
    const route = routes.find(r => r.pattern === '/api/verdicts')!;
    return async (req: Record<string, unknown>) => {
      let out: { data: unknown; status: number } = { data: null, status: 0 };
      await route.handler({ body: {}, ...req }, (data, status = 200) => { out = { data, status }; });
      return out;
    };
  }
  const fleet: VerdictRouteDeps['callerOf'] = (id) => ({ agentId: id, projectPath: repo, folder: repo, name: id === 'qa-agent' ? 'QA' : 'Someone', role: 'worker' });
  /** The session's outcome as the upload sends it. */
  function uploadedOutcome(traceId: string) {
    const u = new TraceUploader({
      store, installFile: path.join(home, 'private', 'traces-install.json'), settings: () => ({ url: '' }), setDeletion: () => {},
      eligible: () => true, scrubContext: () => ({ homeDirs: [os.homedir()], knownSecrets: [], envValues: [] }), withdrawConsent: () => {},
      client: { name: 'tars', version: '0', platform: process.platform },
    });
    return (u.preview(traceId)!.document.batches[0].body as { sessions: Array<{ outcome?: { gates?: Array<Record<string, unknown>> } }> }).sessions[0].outcome;
  }

  it('13: a verdict recorded while the session runs survives its end, with the ancestors on its branch', async () => {
    // Its branch while it runs: from the folder its workspace is recorded in.
    session('run1', repo, 'feat/x', [c1, c2], T + 600_000, { end: false });
    const r = await recordVerdict(deps({ branchOf: async (id) => (id === 'run1' ? 'feat/x' : null) }), caller(), v({ pr: 21 }));
    expect(r.linked.filter(l => l.traceId === 'run1').map(l => l.turnIndex), 'while it runs').toEqual([0, 1]);
    store.endTrace('run1', T + 700_000, { branch: 'feat/x', head: c2 });
    expect(gatesOf('run1').find(g => g.pr === 21)?.turns, 'kept through its end').toEqual([[0, 1]]);
    // Its branch unknown while it ran: the exact head, then the ancestors once it ended.
    session('run2', repo, 'feat/x', [c1, c2], T + 800_000, { end: false });
    await recordVerdict(deps(), caller(), v({ pr: 22 }));
    expect(gatesOf('run2').find(g => g.pr === 22)?.turns).toEqual([[1, 1]]);
    store.endTrace('run2', T + 900_000, { branch: 'feat/x', head: c2 });
    expect(gatesOf('run2').find(g => g.pr === 22)?.turns, 'kept through its end').toEqual([[1, 1]]);
    const seq = store.seqOf('run2')!;
    expect(await relinkSession(deps(), 'run2', repo), 'linked again at its end').toBe(true);
    expect(gatesOf('run2').find(g => g.pr === 22)?.turns, 'the ancestor on its branch').toEqual([[0, 1]]);
    expect(store.seqOf('run2')!).toBeGreaterThan(seq);
    expect(await relinkSession(deps(), 'run2', repo), 'again: nothing moves').toBe(false);
  });

  it('14: only Tars records CI: an agent\'s ci is refused at the route, and Tars\'s record stays', async () => {
    const checks: VerdictDeps['gh'] = async (args) => (args.includes('checks') ? JSON.stringify([{ name: 't', bucket: 'pass' }]) : JSON.stringify({ headRefName: 'feat/x', headRefOid: c2 }));
    await ciVerdicts(deps({ gh: checks }), caller(), 12);
    const call = routeWith({ callerOf: fleet, record: (c, x) => recordVerdict(deps(), c, x) });
    const out = await call({ body: { gate: 'ci', pr: 12, head: c2, verdict: 'no_merge' }, callerAgentId: 'qa-agent' });
    expect(out.status).toBe(403);
    expect(gatesOf('s1').filter(g => g.kind === 'ci')).toEqual([expect.objectContaining({ verdict: 'merge', by: 'tars' })]);
  });

  it('15: a qa or audit verdict on the recorder\'s own work is refused; a turn that only sat on the head is not its work', async () => {
    // qa-agent's own traced turn made `mine` on feat/x, from c2 (its turn opens at T + 601 s); another commit follows.
    git('checkout', '-q', 'feat/x');
    const mine = commitAt('m.txt', 'mine\n', 'mine', T + 601_500);
    const after = commit('n.txt', 'after\n', 'after');
    session('own', repo, 'feat/x', [mine], T + 600_000, { agentId: 'qa-agent', starts: [c2] });
    expect(await recordVerdict(deps(), caller(), v({ pr: 31, head: mine })), 'the head itself').toMatchObject({ recorded: false, refused: 'own-work' });
    expect(await recordVerdict(deps(), caller(), v({ pr: 32, head: after })), 'an ancestor on the branch').toMatchObject({ recorded: false, refused: 'own-work' });
    expect(store.verdictLinksOf('s1'), 'nothing written').toEqual([]);
    const call = routeWith({ callerOf: fleet, record: (c, x) => recordVerdict(deps(), c, x) });
    const out = await call({ body: { gate: 'qa', pr: 32, head: after, verdict: 'merge', branch: 'feat/x' }, callerAgentId: 'qa-agent' });
    expect(out.status).toBe(403);
    expect(JSON.stringify(out.data)).toContain('own work');
    // audit-agent's own turn only sat on c2 (it started there): not its work.
    session('sat', repo, 'feat/x', [c2], T + 700_000, { agentId: 'audit-agent', starts: [c2] });
    const audit = await recordVerdict(deps(), { ...caller(), agentId: 'audit-agent' }, v({ gate: 'audit', pr: 33, head: c2, branch: undefined }));
    expect(audit.recorded).toBe(true);
  });

  it('16: the recorder\'s name and role come from the fleet, are exported, and only the role is uploaded', async () => {
    const call = routeWith({ callerOf: fleet, record: (c, x) => recordVerdict(deps(), c, x) });
    const out = await call({ body: { gate: 'qa', pr: 41, head: c2, verdict: 'merge', branch: 'feat/x', byName: 'Boss', byRole: 'orchestrator' }, callerAgentId: 'qa-agent' });
    expect(out.status).toBe(200);
    expect(gatesOf('s1').find(g => g.pr === 41), 'from the fleet, never the body').toMatchObject({ by: 'qa-agent', byName: 'QA', byRole: 'worker' });
    const doc = sessionDocument(store, 's1')!;
    expect((doc.trace.outcome as { gates: Array<Record<string, unknown>> }).gates.find(g => g.pr === 41), 'the read API').toMatchObject({ byName: 'QA', byRole: 'worker' });
    const up = uploadedOutcome('s1')!.gates!.find(g => g.pr === 41)!;
    expect(up.byRole, 'the upload').toBe('worker');
    expect(up).not.toHaveProperty('byName');
  });

  it('17: an end head from the store that is not a hash never reaches git', async () => {
    store.setTurnWorkspace('s1', T + 1000, { endHead: '--output=/tmp/x' });
    session('more', repo, 'feat/x', [c1], T + 600_000);
    const calls: string[][] = [];
    const spy: VerdictDeps['git'] = async (_dir, args) => { calls.push(args); throw new Error('not an ancestor'); };
    await recordVerdict(deps({ git: spy }), caller(), v({ pr: 51 }));
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.slice(2), JSON.stringify(c)).toEqual([expect.stringMatching(/^[0-9a-f]{40}$/), c2]);
  });

  it('18: the ancestor checks stop at an overall deadline, and the answer says so', async () => {
    const heads = Array.from({ length: 12 }, (_, i) => `${'a'.repeat(38)}${i.toString(16).padStart(2, '0')}`);
    session('wide', repo, 'feat/x', heads, T + 600_000);
    const slow: VerdictDeps['git'] = () => new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 300));
    const at = Date.now();
    const r = await recordVerdict(deps({ git: slow, deadlineMs: 700 }), caller(), v({ pr: 61 }));
    expect(Date.now() - at).toBeLessThan(2_000);
    expect(r).toMatchObject({ recorded: true, incomplete: true });
  });

  it('19: a recorder that names another branch than its own is still refused on its own work', async () => {
    git('checkout', '-q', 'feat/x');
    const mine = commitAt('m.txt', 'mine\n', 'mine', T + 601_500);
    const after = commit('n.txt', 'after\n', 'after');
    session('own', repo, 'feat/x', [mine], T + 600_000, { agentId: 'qa-agent', starts: [c2] });
    expect(await recordVerdict(deps(), caller(), v({ pr: 71, head: after, branch: 'feat/other' })), 'another branch named').toMatchObject({ recorded: false, refused: 'own-work' });
    expect(await recordVerdict(deps(), caller(), v({ pr: 72, head: after, branch: undefined })), 'no branch, gh absent').toMatchObject({ recorded: false, refused: 'own-work' });
  });

  it('20: a gate whose own turn only checked out the head records; so does one whose own commit is on another line', async () => {
    // audit-agent's traced turn moved its checkout from c1 to c2, a commit made long before that turn.
    session('checkout', repo, 'feat/x', [c2], T + 600_000, { agentId: 'audit-agent', starts: [c1] });
    const audit = { ...caller(), agentId: 'audit-agent' };
    expect((await recordVerdict(deps(), audit, v({ gate: 'audit', pr: 73, head: c2 }))).recorded, 'a checkout is no work').toBe(true);
    // qa-agent's own turn made a commit on another branch, during that turn.
    git('checkout', '-q', '-b', 'side', 'main');
    const side = commitAt('s.txt', 'side\n', 'side', T + 801_500);
    session('side-s', repo, 'side', [side], T + 800_000, { agentId: 'qa-agent', starts: [c0] });
    expect((await recordVerdict(deps(), caller(), v({ pr: 74, head: c2 }))).recorded, 'its own commit on another line').toBe(true);
  });

  it('21: the check of the recorder\'s own work, not finished at the deadline, refuses, and the route says 503', async () => {
    git('checkout', '-q', 'feat/x');
    const mine = commitAt('m.txt', 'mine\n', 'mine', T + 601_500);
    session('own', repo, 'feat/x', [mine], T + 600_000, { agentId: 'qa-agent', starts: [c2] });
    const slow: VerdictDeps['git'] = () => new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 400));
    const at = Date.now();
    expect(await recordVerdict(deps({ git: slow, deadlineMs: 300 }), caller(), v({ pr: 75, head: c2, branch: undefined }))).toMatchObject({ recorded: false, refused: 'unchecked' });
    expect(Date.now() - at).toBeLessThan(2_000);
    const call = routeWith({ callerOf: fleet, record: (c, x) => recordVerdict(deps({ git: slow, deadlineMs: 300 }), c, x) });
    const out = await call({ body: { gate: 'qa', pr: 75, head: c2, verdict: 'merge' }, callerAgentId: 'qa-agent' });
    expect(out.status).toBe(503);
  });

  /** 33: qa-agent's own turn made `mine` on c2; the judged head is c2, which `mine` is no ancestor of. */
  const ownTurnOnC2 = () => {
    git('checkout', '-q', 'feat/x');
    const mine = commitAt('m.txt', 'mine\n', 'mine', T + 601_500);
    session('own', repo, 'feat/x', [mine], T + 600_000, { agentId: 'qa-agent', starts: [c2] });
  };
  /** As safeGit fails a call past its bound: killed, at once. */
  const pastItsTime = () => Promise.reject(Object.assign(new Error('git: past its 300 ms'), { killed: true }));

  it('33: the turn\'s log past its time refuses as unchecked, with nearly all of the deadline left', async () => {
    ownTurnOnC2();
    expect(await recordVerdict(deps({ git: pastItsTime, deadlineMs: 60_000 }), caller(), v({ pr: 81, head: c2, branch: undefined })))
      .toMatchObject({ recorded: false, refused: 'unchecked' });
    expect(store.verdictLinksOf('s1'), 'nothing written').toEqual([]);
  });

  it('33: an ancestor check past its time refuses as unchecked, never reads as a no', async () => {
    ownTurnOnC2();
    // The log answers (`mine` was made in the turn); whether `mine` is an ancestor of c2 is asked, and that runs late.
    const logThenLate: VerdictDeps['git'] = async (dir, args) => (args[0] === 'log' ? { stdout: execFileSync('git', args, { cwd: dir, encoding: 'utf8' }) } : pastItsTime());
    expect(await recordVerdict(deps({ git: logThenLate, deadlineMs: 60_000 }), caller(), v({ pr: 82, head: c2, branch: undefined })))
      .toMatchObject({ recorded: false, refused: 'unchecked' });
  });

  it('33: the check\'s own bound (5 s a call) falling with a second of the deadline left refuses as unchecked', async () => {
    ownTurnOnC2();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const never: VerdictDeps['git'] = () => new Promise(() => undefined);
      const r = recordVerdict(deps({ git: never, deadlineMs: 6_000 }), caller(), v({ pr: 83, head: c2, branch: undefined }));
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await r).toMatchObject({ recorded: false, refused: 'unchecked' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('33: the judged head not in the folder, over the turn\'s own commit, refuses as unchecked, never reads as a no', async () => {
    ownTurnOnC2();
    // The developer pushed over the recorder's commit; the recorder never fetched it: its folder lacks the head.
    const theirs = path.join(home, 'their-clone');
    execFileSync('git', ['clone', '-q', '--branch', 'feat/x', repo, theirs]);
    execFileSync('git', ['-c', 'user.name=d', '-c', 'user.email=d@example.com', '-c', 'commit.gpgSign=false', 'commit', '-q', '--allow-empty', '-m', 'over'], { cwd: theirs });
    const over = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: theirs, encoding: 'utf8' }).trim();
    expect(await recordVerdict(deps(), caller(), v({ pr: 84, head: over, branch: undefined })))
      .toMatchObject({ recorded: false, refused: 'unchecked' });
  });

  it('33: a turn\'s log that fails for another reason than its commits being gone refuses as unchecked', async () => {
    ownTurnOnC2();
    const absent: VerdictDeps['git'] = () => Promise.reject(Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }));
    expect(await recordVerdict(deps({ git: absent }), caller(), v({ pr: 85, head: c2, branch: undefined })))
      .toMatchObject({ recorded: false, refused: 'unchecked' });
  });

  it('33: a turn whose commits git no longer has proves nothing, and the verdict is recorded', async () => {
    session('gone', repo, 'feat/x', ['f'.repeat(40)], T + 600_000, { agentId: 'qa-agent', starts: [c2] });
    expect((await recordVerdict(deps(), caller(), v({ pr: 86, head: c2, branch: undefined }))).recorded).toBe(true);
  });

  it('33: a turn whose commits are gone, with the judged head not in the folder either, refuses as unchecked', async () => {
    session('gone', repo, 'feat/x', ['f'.repeat(40)], T + 600_000, { agentId: 'qa-agent', starts: ['e'.repeat(40)] });
    expect(await recordVerdict(deps(), caller(), v({ pr: 87, head: 'd'.repeat(40), branch: undefined })))
      .toMatchObject({ recorded: false, refused: 'unchecked' });
  });

  it('22, 23: the command stays here, its SHA-256 goes; a gate with no command gets no hash', async () => {
    // With the spaces and the line end a recorder may leave around it: hashed as given, never trimmed.
    const command = '  API_SEED=4711 npx vitest run __tests__/x.test.ts --reporter=dot\n';
    await recordVerdict(deps(), caller(), v({ testCommand: command }));
    await recordVerdict(deps({ now: () => T + 1_000_001 }), caller(), v({ pr: 13, testCommand: undefined }));
    const up = uploadedOutcome('s1')!.gates!;
    const withCommand = up.find(g => g.pr === 12)!;
    expect(withCommand.testCmdHash).toBe(createHash('sha256').update(command).digest('hex'));
    expect(withCommand.testCmdHash).toMatch(/^[0-9a-f]{64}$/);
    expect(up.some(g => 'testCommand' in g), 'a command in the upload').toBe(false);
    expect(up.find(g => g.pr === 13), 'no command, no hash').not.toHaveProperty('testCmdHash');
    expect(JSON.stringify(uploadedOutcome('s1')), 'the command\'s words in the upload').not.toContain('API_SEED');
    // 23. Here, it stays: the stored outcome the window reads, and the export the local reader reads.
    expect(gatesOf('s1').find(g => g.pr === 12)?.testCommand).toBe(command);
    expect((sessionDocument(store, 's1')!.trace.outcome as { gates: Array<Record<string, unknown>> }).gates.find(g => g.pr === 12)?.testCommand).toBe(command);
  });

  it('24: commands shorter than their hash keep the uploaded outcome under the back office\'s 16 KiB', async () => {
    const heads = Array.from({ length: 40 }, () => c2);
    session('short', repo, 'feat/x', heads, T + 500_000);
    // Gates as small as a recorder makes them: a one-character command, no report, no counts.
    for (let pr = 1; pr <= 150; pr++) {
      await recordVerdict(deps({ now: () => T + 2_000_000 + pr }), caller(), v({ pr, testCommand: 't', report: undefined, passed: undefined, failed: undefined, skipped: undefined, branch: undefined }));
    }
    const stored = store.session('short')!.outcome as { gates?: unknown[] };
    expect((stored.gates ?? []).length, 'the stored outcome holds many gates').toBeGreaterThan(30);
    expect(Buffer.byteLength(JSON.stringify(uploadedOutcome('short'))), 'the uploaded outcome').toBeLessThanOrEqual(16 * 1024);
  }, 60_000);

  /** Records a gate on pr with this report, from `who` (the recorder's folder may be a worktree of the project), and
   *  gives the report as the session's outcome keeps it. */
  async function recordedReport(pr: number, report: string, who = caller()) {
    await recordVerdict(deps({ now: () => T + 3_000_000 + pr }), who, v({ pr, report }));
    return gatesOf('s1').find(g => g.pr === pr)?.report;
  }

  it('25: a report under the recorder\'s folder or its project is kept relative to it', async () => {
    expect(await recordedReport(251, path.join(repo, 'reports', 'qa-251.md'))).toBe('reports/qa-251.md');
    const worktree = path.join(repo, '.worktrees', 'gate');
    expect(await recordedReport(252, path.join(worktree, 'reports', 'qa-252.md'), { ...caller(), folder: worktree })).toBe('reports/qa-252.md');
    expect(JSON.stringify(sessionDocument(store, 's1')!.trace.outcome), 'the local export').not.toContain(repo);
  });

  it('26: a report outside them keeps only its file name; a relative one inside is kept as given', async () => {
    expect(await recordedReport(261, '/home/someone/reports/qa-261.md')).toBe('<path>/qa-261.md');
    expect(await recordedReport(262, '~/Documents/notes/qa-262.md')).toBe('<path>/qa-262.md');
    expect(await recordedReport(263, '../elsewhere/qa-263.md')).toBe('<path>/qa-263.md');
    expect(await recordedReport(264, 'C:\\Users\\someone\\reports\\qa-264.md')).toBe('<path>/qa-264.md');
    expect(await recordedReport(265, '\\\\server\\share\\qa-265.md')).toBe('<path>/qa-265.md');
    expect(await recordedReport(266, 'reports/qa-266.md')).toBe('reports/qa-266.md');
  });

  it('27: the upload masks a report an older build recorded absolute, and keeps a relative one', () => {
    const gate = { kind: 'qa', verdict: 'merge', pr: 1, head: c2, turns: [[0, 0]], by: 'qa-agent' };
    expect(gateAsSent({ ...gate, report: '/Users/someone/projects/x/reports/qa-1.md' })).toMatchObject({ report: '<path>/qa-1.md' });
    expect(gateAsSent({ ...gate, report: 'reports/qa-1.md' })).toMatchObject({ report: 'reports/qa-1.md' });
    expect(gateAsSent({ ...gate })).not.toHaveProperty('report');
  });

  it('28, 29: the forms a deny-list missed, and the account\'s name, are masked, as kept and as sent', async () => {
    // The account's own name, read here at run time, never written into the tree.
    const user = os.userInfo().username;
    const cases: Array<[string, string]> = [
      ['file:///Users/someone/proj/reports/gate.md', '<path>/gate.md'],
      ['FILE:/Users/someone/proj/gate.md', '<path>/gate.md'],
      ['file://localhost/Users/someone/proj/gate.md', '<path>/gate.md'],
      ['vscode://file/Users/someone/proj/gate.md', '<path>/gate.md'],
      ['~someone/proj/reports/gate.md', '<path>/gate.md'],
      ['C:Users\\someone\\gate.md', '<path>/gate.md'],
      ['reports/%2e%2e/%2e%2e/Users/someone/gate.md', '<path>/gate.md'],
      ['reports/a $HOME b.md', '<path>'],
      ['reports/my report.md', '<path>'],
      [`Users/${user}/reports/gate.md`, '<path>/gate.md'],
      [`reports/${user.toUpperCase()}/gate.md`, '<path>/gate.md'],
      [`/Users/${user}`, '<path>'],
      ['reports/qa-28.md', 'reports/qa-28.md'],
    ];
    let pr = 280;
    for (const [given, expected] of cases) {
      expect(await recordedReport(++pr, given), `kept: ${given}`).toBe(expected);
      expect(gateAsSent({ kind: 'qa', report: given }), `sent: ${given}`).toMatchObject({ report: expected });
    }
    // A report under the project whose relative path is not plain is masked too.
    expect(await recordedReport(++pr, path.join(repo, 'reports', 'my report.md')), 'under the project').toBe('<path>');
  });

  it('31, 32: the home folder\'s name is the owner\'s too, and a name of 4 letters or more is looked for inside a segment', async () => {
    // The home, as os.homedir() reads it (HOME, or USERPROFILE on Windows), named unlike the account: renamed, or a
    // Windows profile folder of a domain account. The account's own user name is read by the code at run time.
    const cases: Array<[string, Array<[string, string]>]> = [
      ['/Users/Kazimierz', [
        ['reports/Kazimierz/gate.md', '<path>/gate.md'],
        ['reports/kazimierz-gate.md', '<path>'],
        ['reports/2026/notes_KAZIMIERZ.md', '<path>'],
        ['Kazimierz', '<path>'],
        ['reports/qa-31.md', 'reports/qa-31.md'],
      ]],
      ['C:\\Users\\Kazimierz.CORP', [
        ['reports/Kazimierz.CORP/gate.md', '<path>/gate.md'],
        ['reports/kazimierz.corp-gate.md', '<path>'],
        ...windowsHomeSpellings('C:\\Users\\Kazimierz.CORP').map(h => [`${h}/proj/gate.md`, '<path>/gate.md'] as [string, string]),
        ['C:\\Users\\Kazimierz.CORP\\proj\\gate.md', '<path>/gate.md'],
      ]],
      ['/home/Kaz', [
        ['reports/Kaz/gate.md', '<path>/gate.md'],
        ['reports/kazoo.md', 'reports/kazoo.md'],
      ]],
    ];
    let pr = 310;
    try {
      for (const [home, reports] of cases) {
        vi.stubEnv('HOME', home);
        vi.stubEnv('USERPROFILE', home);
        for (const [given, expected] of reports) {
          expect(await recordedReport(++pr, given), `kept, home ${home}: ${given}`).toBe(expected);
          expect(gateAsSent({ kind: 'qa', report: given }), `sent, home ${home}: ${given}`).toMatchObject({ report: expected });
        }
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('30: the scrubbed outcome fits the back office\'s 16 KiB: the oldest gates dropped and counted until it does', async () => {
    // On qa/traces-stack the masks are numbered (`<SECRET_n>`, `<PERSON_n>`, kept with the session): an 8 character
    // secret grows by 2 only, so what grows here is a part of the account's own name, 3 letters to `<PERSON_n>`. Each
    // gate has its own, so a trial that numbered on the session's own numbering would leave numbers behind for the
    // gates it dropped (RESOLUTIONS.md, #689 × the numbered masks).
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const part = (pr: number) => `Q${letters[Math.floor(pr / 26)]}${letters[pr % 26]}`;
    session('secret', repo, 'feat/x', Array.from({ length: 10 }, () => c2), T + 500_000);
    // A report the scrub grows: the gate's name part, 240 times, in a plain relative path (kept as given).
    for (let pr = 1; pr <= 40; pr++) {
      const report = `reports/${`${part(pr)}/`.repeat(240)}x.md`;
      await recordVerdict(deps({ now: () => T + 4_000_000 + pr }), caller(), v({ pr, report, branch: undefined }));
    }
    const stored = store.session('secret')!.outcome as { gates?: Array<{ pr: number }>; gatesOmitted?: number };
    expect(Buffer.byteLength(JSON.stringify(stored)), 'the stored outcome, within its budget').toBeLessThanOrEqual(12 * 1024);
    const ownNames = Array.from({ length: 40 }, (_, i) => `${part(i + 1)} Nowak`);
    const u = new TraceUploader({
      store, installFile: path.join(home, 'private', 'traces-install.json'), settings: () => ({ url: '' }), setDeletion: () => {},
      eligible: () => true, scrubContext: () => ({ homeDirs: [os.homedir()], knownSecrets: [], envValues: [], ownNames }), withdrawConsent: () => {},
      client: { name: 'tars', version: '0', platform: process.platform },
    });
    const sent = (u.preview('secret')!.document.batches[0].body as { sessions: Array<{ outcome?: { gates?: Array<{ pr: number }>; gatesOmitted?: number } }> }).sessions[0].outcome!;
    expect(Buffer.byteLength(JSON.stringify(sent)), 'the scrubbed outcome').toBeLessThanOrEqual(16 * 1024);
    expect(JSON.stringify(sent), 'the name parts themselves').not.toMatch(/Q[a-z]{2}\//);
    expect(sent.gates?.length ?? 0, 'some gates kept').toBeGreaterThan(0);
    expect((sent.gates?.length ?? 0) + (sent.gatesOmitted ?? 0), 'every gate kept or counted').toBe(40);
    expect(sent.gates!.map(g => g.pr), 'the newest kept').toContain(40);
    expect(sent.gates!.map(g => g.pr), 'the oldest stored dropped first').not.toContain(Math.min(...stored.gates!.map(g => g.pr)));
    // Only what is sent took a number: one per kept gate, 1 to their count, and the session keeps no other.
    const kept = sent.gates!.length;
    const numbers = [...new Set([...JSON.stringify(sent).matchAll(/<PERSON_(\d+)>/g)].map(m => Number(m[1])))].sort((a, b) => a - b);
    expect(numbers, 'the numbers sent').toEqual(Array.from({ length: kept }, (_, i) => i + 1));
    expect(store.maskNumbers('secret').filter(r => r.type === 'PERSON').length, 'the numbers kept').toBe(kept);
  }, 60_000);
});
