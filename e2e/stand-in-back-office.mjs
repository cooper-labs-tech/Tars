/**
 * A stand-in of the trace back office's load proposals (backoffice API.md § 9), loopback only, no network: the feed an
 * install reads (`GET /v1/installs/me/proposals`, from its cursor) and the answers it gives (`PUT
 * /v1/installs/me/proposals/:id`: taken, refused with its code, stopped with why), the states moving as the back
 * office moves them (proposed to taken or refused, taken to stopped; proposed or taken to withdrawn, the proposer's),
 * and as #715 checks them: a taken answer says when its window started (`startedAt`), or it is refused 422.
 * The specs of the load windows (e2e/load-window-*.spec.ts) propose through it, as the outside project would.
 *
 * Anything else an install asks (the trace uploads) is answered 503 with a Retry-After of an hour: the uploader waits,
 * quietly, and nothing of a trace is kept. Every request is logged, one JSON line each, to `log`: method, path, the
 * Authorization it carried, and the body.
 *
 * seedInstall() writes, into a sandbox home, what a consented share to this address leaves (the install's file and the
 * consent's, in ~/.tars-private) and returns the `traces` settings that go with them: the install Tars reads its
 * proposals with, with no registration round trip.
 */
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

export async function startBackOffice({ log }) {
  const installId = randomUUID();
  const token = `tbi_${randomBytes(24).toString('base64url')}`;
  /** The change log of the feed: a change is the proposal as it stands after it, its cursor its index. */
  const changes = [];
  const states = new Map();
  const answers = [];
  const note = (entry) => { if (log) fs.appendFileSync(log, `${JSON.stringify({ at: Date.now(), ...entry })}\n`); };
  const snapshot = (id) => {
    const s = states.get(id);
    return { ...s.body, state: s.state, reason: s.reason, proposedAt: s.proposedAt, decidedAt: s.decidedAt, startedAt: s.startedAt ?? null, endedAt: s.endedAt, report: s.report ?? null };
  };
  /** § 9.6 (#724): exactly the five keys and the four reasons, each a whole number of 0 or more. */
  const validReport = (r) => {
    const whole = (v) => Number.isSafeInteger(v) && v >= 0;
    if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
    const b = r.blocked;
    return JSON.stringify(Object.keys(r).sort()) === JSON.stringify(['blocked', 'ended', 'killedAtCap', 'offered', 'started'])
      && whole(r.offered) && whole(r.started) && whole(r.ended) && whole(r.killedAtCap)
      && !!b && typeof b === 'object' && JSON.stringify(Object.keys(b).sort()) === JSON.stringify(['busy_cap', 'heavy_slot', 'max_concurrent', 'no_harness'])
      && Object.values(b).every(whole);
  };
  /** Stored once: the same again changes nothing, another is refused (409 report_exists). */
  const storeReport = (s, r) => {
    if (s.report && JSON.stringify(s.report) !== JSON.stringify(r)) return false;
    s.report = r;
    return true;
  };
  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      note({ method: req.method, path: url.pathname + url.search, auth: req.headers.authorization ?? null, body: raw || undefined });
      if (req.headers.authorization !== `Bearer ${token}`) return json(res, 401, { error: 'unauthorized' });
      if (req.method === 'GET' && url.pathname === '/v1/installs/me/proposals') {
        const from = Number(url.searchParams.get('cursor') ?? '0');
        return json(res, 200, { proposals: changes.slice(from), nextCursor: String(changes.length) });
      }
      // § 9.6: a window's report alone, on a window withdrawn after it was taken; any other is 409 proposal_state.
      const r = /^\/v1\/installs\/me\/proposals\/([^/]+)\/report$/.exec(url.pathname);
      if (req.method === 'PUT' && r) {
        const s = states.get(decodeURIComponent(r[1]));
        if (!s) return json(res, 404, { error: 'not_found' });
        if (s.state !== 'withdrawn' || s.startedAt === undefined) return json(res, 409, { error: 'proposal_state' });
        let body;
        try { body = JSON.parse(raw); } catch { return json(res, 422, { error: 'invalid_answer' }); }
        if (!validReport(body)) return json(res, 422, { error: 'invalid_answer', details: ['report'] });
        if (!storeReport(s, body)) return json(res, 409, { error: 'report_exists' });
        changes.push(snapshot(decodeURIComponent(r[1])));
        return json(res, 200, snapshot(decodeURIComponent(r[1])));
      }
      const m = /^\/v1\/installs\/me\/proposals\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'PUT' && m) {
        const id = decodeURIComponent(m[1]);
        const s = states.get(id);
        if (!s) return json(res, 404, { error: 'not_found' });
        let a;
        try { a = JSON.parse(raw); } catch { return json(res, 422, { error: 'invalid_answer' }); }
        const reason = a.reason ?? null;
        // § 9.6: a report with stopped only, strictly checked, stored once.
        if (a.report !== undefined && (a.state !== 'stopped' || !validReport(a.report))) return json(res, 422, { error: 'invalid_answer', details: ['report'] });
        const keepReport = () => a.report === undefined || storeReport(s, a.report);
        // #715 (API.md § 9.5): startedAt with taken only, whole ms from 5 minutes before notBefore to 5 minutes after
        // notAfter, else 422; the same taken with another startedAt is a 409.
        if ((a.state === 'taken') !== (a.startedAt !== undefined)) return json(res, 422, { error: 'invalid_answer', details: ['startedAt'] });
        if (a.state === 'taken') {
          const at = a.startedAt;
          if (typeof at !== 'number' || !Number.isInteger(at) || at < s.body.notBefore - 300_000 || at > s.body.notAfter + 300_000) {
            return json(res, 422, { error: 'invalid_answer', details: ['startedAt'] });
          }
          if (s.state === 'taken' && s.startedAt !== at) return json(res, 409, { error: 'proposal_state', proposal: snapshot(id) });
        }
        if (s.state === a.state && s.reason === reason) return keepReport() ? json(res, 200, snapshot(id)) : json(res, 409, { error: 'report_exists' });
        const allowed = (s.state === 'proposed' && (a.state === 'taken' || a.state === 'refused')) || (s.state === 'taken' && a.state === 'stopped');
        if (!allowed) return json(res, 409, { error: 'proposal_state', proposal: snapshot(id) });
        if (!keepReport()) return json(res, 409, { error: 'report_exists' });
        s.state = a.state;
        s.reason = reason;
        if (a.state === 'taken') s.startedAt = a.startedAt;
        if (a.state === 'taken' || a.state === 'refused') s.decidedAt = Date.now();
        if (a.state !== 'taken') s.endedAt = Date.now();
        answers.push({ id, state: a.state, ...(reason ? { reason } : {}) });
        changes.push(snapshot(id));
        return json(res, 200, snapshot(id));
      }
      // The uploads: not this stand-in's, and nothing kept. The uploader waits an hour.
      return json(res, 503, { error: 'unavailable' }, { 'retry-after': '3600' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    baseUrl, installId, token,
    /** A proposal to this install, as the outside project would make it (its fields as § 9.2 has them). */
    propose(id, fields) {
      states.set(id, { body: { proposalId: id, install: installId, ...fields }, state: 'proposed', reason: null, proposedAt: Date.now(), decidedAt: null, endedAt: null });
      changes.push(snapshot(id));
    },
    /** The proposer withdraws it. */
    withdraw(id) {
      const s = states.get(id);
      s.state = 'withdrawn';
      s.reason = null;
      s.endedAt = Date.now();
      changes.push(snapshot(id));
    },
    stateOf: (id) => (states.has(id) ? snapshot(id) : null),
    /** Every answer the install gave, in order. */
    answers: () => answers.slice(),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * What a consented share to the stand-in leaves in a sandbox home: the install's file and the consent's, in the
 * private folder. Returns the `traces` settings that go with them (merge them into app-settings.json's traces).
 */
export function seedInstall(home, bo) {
  const at = new Date().toISOString();
  const priv = path.join(home, '.tars-private');
  fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(priv, 'traces-install.json'), JSON.stringify({ url: bo.baseUrl, installId: bo.installId, token: bo.token, secret: randomBytes(32).toString('base64url'), registeredAt: Date.now() }), { mode: 0o600 });
  fs.writeFileSync(path.join(priv, 'traces-upload-consent'), at, { mode: 0o600 });
  return { uploadUrl: bo.baseUrl, uploadConsentAt: at };
}
