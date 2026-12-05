/**
 * A phone for the E2E specs (reports/mobile/PLAN.md § 6, PR 1): the Tars app's side of the pairing and of every
 * request, written apart from Tars's own code (electron/services/mobile/), so a spec checks that the two agree on
 * every byte, as the store app will have to.
 *
 * It holds two P-256 keys, a read key and an act key (on a real phone both live in the Secure Enclave or the Keystore,
 * and the act key asks Face ID at each use), and its 32-byte nonce. It commits before it sees the Mac's key, reveals
 * after (the Audit's M8), signs every request (M7) and checks every answer against the Mac key it pinned, refusing
 * one that does not verify. With `k` from the QR it checks the Mac's key against it first, and stops on a mismatch.
 * From PR 3 it pins the record's count of revocations from the pairing's last answer, signed into every answer, and
 * refuses an answer whose count is below the pin (M14): the computer's record of phones went back. It opens the event
 * stream with a proof, and acts on an event only by fetching the route its name gives, through a signed answer (M11).
 */

import * as crypto from 'node:crypto';

export const PAIR_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const TAG = 'tars-pair-v1';

export const b64u = {
  encode: (buf) => Buffer.from(buf).toString('base64url'),
  decode: (s) => Buffer.from(String(s), 'base64url'),
};

const sha256 = (...parts) => {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};
const label = (what) => Buffer.from(`${TAG}/${what}`, 'utf8');

/** A P-256 public key as its 65-byte uncompressed point. */
export function pointOf(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), b64u.decode(jwk.x), b64u.decode(jwk.y)]);
}

/** The 65-byte point back into a key to verify with. */
export function keyOfPoint(point) {
  return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u.encode(point.subarray(1, 33)), y: b64u.encode(point.subarray(33, 65)) }, format: 'jwk' });
}

export const sign = (privateKey, data) => crypto.sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
export const verify = (point, data, sig) => crypto.verify('sha256', data, { key: keyOfPoint(point), dsaEncoding: 'ieee-p1363' }, sig);

export const commitmentOf = (readKey, actKey, np) => sha256(label('commit'), readKey, actKey, np);

/** The 8 characters both screens show: 40 bits of the transcript, in the pairing alphabet. */
export function comparisonCode({ macKey, readKey, actKey, nm, np, code }) {
  const digest = sha256(label('compare'), macKey, readKey, actKey, nm, np, Buffer.from(code, 'ascii'));
  let v = BigInt(`0x${digest.subarray(0, 5).toString('hex')}`);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out = PAIR_ALPHABET[Number(v & 31n)] + out;
    v >>= 5n;
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

export const extrasDigest = ({ name, platform, pushToken }) =>
  sha256(Buffer.from(JSON.stringify([name, platform, pushToken ?? '']), 'utf8'));

export function revealTranscript({ code, commitment, macKey, nm, readKey, actKey, np, extras }) {
  return Buffer.concat([label('reveal'), sha256(Buffer.from(code, 'ascii')), commitment, macKey, nm, readKey, actKey, np, extras]);
}

/**
 * What the Mac's signature on a pairing answer covers (PR 3): its own tag, the status, the record's count of
 * revocations, the request's body, the answer's body.
 */
export const pairAnswerInput = (requestBody, status, revocations, body) =>
  Buffer.concat([Buffer.from(`tars-pair-v2/answer\n${status}\n${revocations}\n`, 'utf8'), sha256(Buffer.from(requestBody, 'utf8')), sha256(Buffer.from(body, 'utf8'))]);

/** A request's canonical string: what its proof signed, the device apart (the Audit's M7 and S6). */
export const canonicalOf = ({ m, p, t, n, h }) => [m, p, String(t), n, h].join('\n');

/**
 * What the Mac's signature on a device's answer covers (S6; PR 3, M14 and N21): the tag, the device, the request, the
 * status, the record's count of revocations on its own line, the body.
 */
export const deviceAnswerInput = ({ deviceId, canonical, status, revocations, body }) =>
  Buffer.concat([Buffer.from(`tars-answer-v2\n${deviceId}\n${canonical}\n${status}\n${revocations}\n`, 'utf8'), sha256(Buffer.from(body, 'utf8'))]);

/** The `Tars-Revocations` header as the app reads it: a decimal safe whole number, nothing else; null otherwise (N21). */
export function revocationsOf(header) {
  if (typeof header !== 'string' || !/^(0|[1-9][0-9]*)$/.test(header)) return null;
  const n = Number(header);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * An act's prompt as the app builds it (PR 6, PR 8, N23): the act's kind, then the agent's name from Tars's record, then
 * what the act is about, each part cleaned of what does not show, on one line, and cut, so an agent's text cannot make
 * the prompt read as another act.
 */
export function actPrompt(kind, agent, about = '') {
  const clean = (s, max) => {
    const chars = Array.from(String(s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim());
    return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}\u{2026}`;
  };
  const head = `${clean(kind, 24)} for ${clean(agent, 64)}`;
  return about ? `${head}: ${clean(about, 80)}` : head;
}

export class FakePhone {
  /** @param {{ base: string, name?: string, platform?: 'ios' | 'android', pushToken?: string }} o */
  constructor({ base, name = 'Fake phone', platform = 'ios', pushToken = crypto.randomBytes(32).toString('hex') }) {
    this.base = base;
    this.name = name;
    this.platform = platform;
    this.pushToken = pushToken;
    this.read = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.act = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.readKey = pointOf(this.read.publicKey);
    this.actKey = pointOf(this.act.publicKey);
    this.np = crypto.randomBytes(32);
    this.commitment = commitmentOf(this.readKey, this.actKey, this.np);
    /** Every answer whose signature did not verify against the pinned key. */
    this.unverified = [];
    /** The prompt each act signature would show (Face ID's reason, BiometricPrompt's description), in order. */
    this.prompts = [];
  }

  /**
   * One act, signed by the act key: on a real phone, the signature asks the owner at each use, with a prompt that names
   * the act it signs (PLAN.md 4.2, N23). Here the prompt is kept, so a spec reads which act each signature was for.
   * (Not named `act`: `this.act` is the act key's pair, and an own property hides a method of that name.)
   */
  async perform(prompt, method, pathAndQuery, body) {
    this.prompts.push(prompt);
    return this.request(method, pathAndQuery, { body, kid: 'act' });
  }

  async post(body) {
    const text = JSON.stringify(body);
    const r = await fetch(`${this.base}/api/mobile/v1/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text });
    const answer = await r.text();
    return {
      status: r.status, body: answer ? JSON.parse(answer) : null, raw: answer, signature: r.headers.get('tars-answer-signature'), sent: text,
      revocations: revocationsOf(r.headers.get('tars-revocations')),
    };
  }

  signedByMac(r, macKey = this.macKey) {
    return !!(macKey && r.signature && r.revocations !== null
      && verify(macKey, pairAnswerInput(r.sent, r.status, r.revocations, r.raw), b64u.decode(r.signature)));
  }

  /** Step 1: the code and the commitment. With `k` (the QR path), the Mac's key is checked against it. */
  async commit(code, { k } = {}) {
    this.code = String(code).replace(/[\s-]/g, '').toUpperCase();
    const r = await this.post({ step: 'commit', code: this.code, commitment: b64u.encode(this.commitment), name: this.name, platform: this.platform });
    if (r.status !== 200) return r;
    const macKey = b64u.decode(r.body.macKey);
    if (k !== undefined && b64u.encode(sha256(macKey)) !== k) return { ...r, refusedKey: true };
    if (!this.signedByMac(r, macKey)) this.unverified.push('commit');
    this.macKey = macKey;
    this.nm = b64u.decode(r.body.nm);
    this.txid = r.body.txid;
    return r;
  }

  /** Step 2: the keys and the nonce, signed by the act key over the whole transcript. */
  async reveal({ signer, nameSigned } = {}) {
    const extras = extrasDigest({ name: nameSigned ?? this.name, platform: this.platform, pushToken: this.pushToken });
    const transcript = revealTranscript({ code: this.code, commitment: this.commitment, macKey: this.macKey, nm: this.nm, readKey: this.readKey, actKey: this.actKey, np: this.np, extras });
    const r = await this.post({
      step: 'reveal', txid: this.txid, readKey: b64u.encode(this.readKey), actKey: b64u.encode(this.actKey), np: b64u.encode(this.np),
      pushToken: this.pushToken, signature: b64u.encode(sign(signer ?? this.act.privateKey, transcript)),
    });
    this.checkAnswer('reveal', r);
    return r;
  }

  /** The code this phone shows. */
  comparison() {
    return comparisonCode({ macKey: this.macKey, readKey: this.readKey, actKey: this.actKey, nm: this.nm, np: this.np, code: this.code });
  }

  /** Step 3: wait for the owner's decision. */
  async waitForDecision() {
    for (let i = 0; i < 20; i++) {
      const r = await this.post({ step: 'wait', txid: this.txid });
      this.checkAnswer('wait', r);
      if (r.status !== 200 || r.body.state !== 'pending') {
        if (r.body?.deviceId) {
          this.deviceId = r.body.deviceId;
          // The pin starts with the pairing's last answer (M14): the record's count of revocations, as the Mac signed it.
          if (this.signedByMac(r)) this.pin = r.revocations;
        }
        return r;
      }
    }
    throw new Error('the decision never came');
  }

  checkAnswer(what, r) {
    if (r.status === 404) return;
    if (!this.signedByMac(r)) this.unverified.push(what);
  }

  /** A signed proof for one request, with the fields it signed. */
  proof(method, pathAndQuery, body = '', kid = 'read', deviceId = this.deviceId) {
    const header = b64u.encode(Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'tars-proof', kid })));
    const fields = {
      d: deviceId, m: method, p: pathAndQuery, t: Math.floor(Date.now() / 1000), n: b64u.encode(crypto.randomBytes(16)),
      h: b64u.encode(sha256(Buffer.from(body, 'utf8'))),
    };
    const payload = b64u.encode(Buffer.from(JSON.stringify(fields)));
    const key = kid === 'act' ? this.act.privateKey : this.read.privateKey;
    return { header: `${header}.${payload}.${b64u.encode(sign(key, Buffer.from(`${header}.${payload}`)))}`, fields };
  }

  /**
   * One request, signed; `proof` sends a given proof again (a replay). `signed` says whether the answer verified
   * against the pinned key over this request (S6); an answer to a refused proof carries no signature.
   */
  async request(method, pathAndQuery, { body, kid = 'read', proof, headers = {} } = {}) {
    const text = body === undefined ? '' : JSON.stringify(body);
    const p = proof ?? this.proof(method, pathAndQuery, text, kid);
    const r = await fetch(`${this.base}${pathAndQuery}`, {
      method, headers: { 'Tars-Device': this.deviceId ?? '', 'Tars-Proof': p.header, ...(text ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(text ? { body: text } : {}),
    });
    return this.answerOf(r, await r.text(), p);
  }

  /**
   * The event stream, `GET /events`, opened with a proof through `via` (this computer, or a server in between). A 200
   * in `text/event-stream` is a stream that carries no content (M11): its events are kept as they came (`raw`), each
   * one's name in `names`. Anything else is an answer, checked as `request()` checks one, in `answer`.
   */
  async events({ via = this.base } = {}) {
    const pathAndQuery = '/api/mobile/v1/events';
    const p = this.proof('GET', pathAndQuery);
    const aborted = new AbortController();
    const r = await fetch(`${via}${pathAndQuery}`, { headers: { 'Tars-Device': this.deviceId ?? '', 'Tars-Proof': p.header }, signal: aborted.signal });
    if (r.status !== 200 || !(r.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
      return { open: false, answer: await this.answerOf(r, await r.text(), p) };
    }
    const stream = { open: true, status: r.status, headers: Object.fromEntries(r.headers), raw: '', names: [], ended: false, close: () => aborted.abort() };
    const reader = r.body.getReader();
    const text = new TextDecoder();
    let pending = '';
    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = text.decode(value, { stream: true });
          stream.raw += chunk;
          pending += chunk;
          const blocks = pending.split('\n\n');
          pending = blocks.pop() ?? '';
          for (const block of blocks) {
            const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, ''));
            if (data.length) stream.names.push(data.join('\n'));
          }
        }
      } catch { /* closed by this phone */ }
      stream.ended = true;
    })();
    return stream;
  }

  /**
   * What the app does with an event: a name it knows makes it fetch that name's route, through an answer the Mac signs;
   * any other is dropped. Nothing is taken from the event itself, so an event added on the way only makes it fetch (M11).
   */
  async follow(name) {
    const route = name === 'state' ? '/api/mobile/v1/state'
      : name === 'asks' || name === 'questions' || name === 'inbox' ? `/api/mobile/v1/${name}`
        : /^thread [A-Za-z0-9_-]{1,64}$/.test(name) ? `/api/mobile/v1/threads/${name.slice(7)}/history` : null;
    if (!route) return { fetched: null, dropped: name };
    return { fetched: route, answer: await this.request('GET', route) };
  }

  answerOf(r, raw, p) {
    const signature = r.headers.get('tars-answer-signature');
    const revocationsHeader = r.headers.get('tars-revocations');
    const answer = { status: r.status, raw, signature, revocationsHeader, proof: p };
    const signed = this.verifies(answer);
    const revocations = revocationsOf(revocationsHeader);
    // A count below the pin: this computer's record of phones went back (M14, S19). The answer is refused, for good.
    const rollback = signed && this.pin !== undefined && revocations < this.pin;
    if (signed && !rollback && (this.pin === undefined || revocations > this.pin)) this.pin = revocations;
    return { status: r.status, body: raw ? JSON.parse(raw) : null, signed, hasSignature: !!signature, revocations, rollback, accepted: signed && !rollback, answer, proof: p };
  }

  /** Whether an answer verifies against the pinned key, its count read from `revocationsHeader` as the app reads it. */
  verifies({ status, raw, signature, revocationsHeader, proof }) {
    const revocations = revocationsOf(revocationsHeader);
    if (!this.macKey || !signature || revocations === null) return false;
    const input = deviceAnswerInput({ deviceId: this.deviceId, canonical: canonicalOf(proof.fields), status, revocations, body: raw });
    return verify(this.macKey, input, b64u.decode(signature));
  }
}
