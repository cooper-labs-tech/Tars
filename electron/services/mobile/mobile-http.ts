import type * as http from 'http';
import type { MobileDevice, MobileRight } from './device-registry';
import { signAnswer, signPairAnswer } from './pair-crypto';
import { mobileService } from './mobile-service';
import { asksForPhone, questionsForPhone } from './phone-reads';
import { historyForPhone, stateForPhone } from './phone-state';
import { agents } from '../../core/agent-manager';
import { allChats, chatById, runnerOf } from '../chat-runners';
import { readChatItems } from '../chat-history';
import { heldAsks } from '../permission-asks';
import { openQuestions } from '../user-questions';
import { ownerInbox } from '../owner-inbox';
import { answerAsk, answerQuestion, replyToInbox, sendMessage } from './phone-acts';

/**
 * `/api/mobile/*`, the paired phones' door (reports/mobile/PLAN.md § 3.2; the Audit's M6 and S6), taken before the
 * bearer token is read (api-server.ts): no route here reads an `Authorization` header, so the shared token, an agent's
 * token and Tars's pass open nothing here, and a phone's headers open nothing anywhere else.
 *
 * - `POST /api/mobile/v1/pair` is gated by the one-time code and the owner's approval instead of a token. Its body is
 *   capped at 8 KB, and it says 404, and nothing else, while no pairing window is open (pairing-window.ts).
 * - Every other route takes a paired phone's proof (device-auth.ts), with a 64 KB cap.
 * - The Mac signs its answers with its sealed pairing key: a pairing answer under `tars-pair-v2/answer`, a phone's
 *   answer under `tars-answer-v2`, and only when the phone's proof held (S6). The door's own 404 (no such route), a 401
 *   and a 413 are never signed; a route's 404 (no such thread) comes after the proof held, and is signed.
 *   Each signed answer carries the record's count of revocations in `Tars-Revocations`, signed with it, read with the
 *   key after the route ran (M14): a phone that saw a revoke refuses a count below it.
 * - `GET /api/mobile/v1/events` is the one answer that is not signed once its proof held: a stream whose body never
 *   ends, so it carries names only, never content (mobile-events.ts, M11). Its refusals are signed as every route's.
 */

const PAIR_PATH = '/api/mobile/v1/pair';
const PAIR_BODY_MAX = 8 * 1024;
const BODY_MAX = 64 * 1024;

type Answer = { status: number; body: Record<string, unknown> };
/**
 * What a route reads of the request: its path's one parameter, when its path is a pattern, the query, and the body as
 * JSON (undefined when there is none or it is not JSON), which the proof covered by its hash.
 */
type Asked = { param?: string; query: URLSearchParams; body: unknown };

/**
 * A route answers once, signed, or opens the event stream, whose 200 is not signed (mobile-events.ts). Its path is a
 * literal, or a pattern whose one group is a parameter of the shape the stream's names allow.
 */
type Route = { method: string; path: string | RegExp; need: 'read' | 'act'; right?: MobileRight } & (
  | { run(device: MobileDevice, asked: Asked): Answer | Promise<Answer> }
  | { open(device: MobileDevice, res: http.ServerResponse): Promise<void> });

const ROUTES: Route[] = [
  {
    // What changed, as it changes: names only (M11). A revoked or lapsed phone is told so in a signed 410 instead.
    method: 'GET', path: '/api/mobile/v1/events', need: 'read', right: 'read',
    open: async (device, res) => mobileService().events.open(device.id, res),
  },
  {
    // The fleet and its threads, what needs the owner first (phone-state.ts), with this Mac and this phone.
    method: 'GET', path: '/api/mobile/v1/state', need: 'read', right: 'read',
    run: (device) => {
      const svc = mobileService();
      const now = Date.now();
      const { threads } = stateForPhone({
        agents: [...agents.values()], chats: allChats(), runnerOf, asks: heldAsks(), questions: openQuestions(now), now,
      });
      return { status: 200, body: { mac: { name: svc.macName, version: svc.version }, device: { id: device.id, name: device.name, rights: device.rights }, threads } };
    },
  },
  {
    // A chat's conversation, as the window's `chat:history` reads it, masked, cleaned and paged (phone-state.ts). The
    // phone never makes the window follow a chat: no snapshot is noted.
    method: 'GET', path: /^\/api\/mobile\/v1\/threads\/([A-Za-z0-9_-]{1,64})\/history$/, need: 'read', right: 'read',
    run: async (_device, { param, query }) => {
      const chat = param ? chatById(param) : undefined;
      if (!chat) return { status: 404, body: { error: 'No thread has this id.' } };
      const items = await readChatItems(chat, { runner: runnerOf(chat), nameOf: (id) => agents.get(id)?.name });
      return { status: 200, body: historyForPhone(items, { before: query.get('before') ?? undefined, limit: query.get('limit') ?? undefined }) };
    },
  },
  {
    // The asks Tars holds, each with the call it is about and a handle of what was asked (M5, S1), masked, cleaned
    // and cut (N23, phone-reads.ts), and marked when it held what does not show (S2). A withheld ask is listed
    // without its fields, as in the window.
    method: 'GET', path: '/api/mobile/v1/asks', need: 'read', right: 'read',
    run: () => {
      const now = Date.now();
      return { status: 200, body: { asks: asksForPhone(heldAsks().map(held => ({ agent: agents.get(held.agentId), held })), now) } };
    },
  },
  {
    // The questions put to the owner and still open, with their choices in order (N6), masked, cleaned and cut.
    method: 'GET', path: '/api/mobile/v1/questions', need: 'read', right: 'read',
    run: () => {
      const now = Date.now();
      return { status: 200, body: { questions: questionsForPhone(openQuestions(now), now) } };
    },
  },
  {
    // The owner's inbox, newest first: what Tars and the orchestrators sent the owner, each with its sender from Tars's
    // record (S10), kept cleaned, masked and cut (owner-inbox.ts). The window reads the same list (S12).
    method: 'GET', path: '/api/mobile/v1/inbox', need: 'read', right: 'read',
    run: () => ({ status: 200, body: { items: ownerInbox() } }),
  },
  {
    // Allow once or decline the ask held for an agent, the one the phone read (phone-acts.ts: M5, S13), by the act key.
    method: 'POST', path: /^\/api\/mobile\/v1\/asks\/([A-Za-z0-9_-]{1,64})$/, need: 'act', right: 'answer',
    run: (device, { param, body }) => answerAsk(device, param ?? '', body),
  },
  {
    // Answer a question put to the owner, by a choice's index or in words (N6); the first answer wins, on the relay or
    // here (S13); typed in under the phone's own line (S1). By the act key.
    method: 'POST', path: /^\/api\/mobile\/v1\/questions\/([A-Za-z0-9_-]{1,64})\/answer$/, need: 'act', right: 'answer',
    run: (_device, { param, body }) => answerQuestion(param ?? '', body),
  },
  {
    // A message to a chat, typed in under the phone's own line (S1), queued behind what holds the field, its agent
    // started on its own conversation when stopped or asleep, and never one made for it (S9). By the act key.
    method: 'POST', path: /^\/api\/mobile\/v1\/threads\/([A-Za-z0-9_-]{1,64})\/messages$/, need: 'act', right: 'write',
    run: (_device, { param, body }) => sendMessage({ thread: param ?? '' }, body),
  },
  {
    // The same to a project, by the key its rows carry (`GET /state`), into its inbox chat, Main unless the owner made
    // another the inbox, as "@project" on Telegram. By the act key.
    method: 'POST', path: /^\/api\/mobile\/v1\/projects\/([0-9a-f]{16})\/messages$/, need: 'act', right: 'write',
    run: (_device, { param, body }) => sendMessage({ project: param ?? '' }, body),
  },
  {
    // A reply to an item of the owner's inbox, where a reply on Telegram to the same message goes: the chat or the
    // project it came from, the question it asked, the Sentry go-ahead it asked for, the first answer winning (S13).
    // By the act key; a question's answer and a go-ahead's need the right to answer too (phone-acts.ts, the Audit's M1).
    method: 'POST', path: /^\/api\/mobile\/v1\/inbox\/([0-9a-f-]{36})\/reply$/, need: 'act', right: 'write',
    run: (device, { param, body }) => replyToInbox(param ?? '', body, Date.now(), device),
  },
  {
    // The phone unpairs itself: any right, either key. The count of revocations stays (the window's revoke alone raises it).
    method: 'DELETE', path: '/api/mobile/v1/device', need: 'read',
    run: async (device) => {
      const done = await mobileService().unpair(device.id);
      return done.ok ? { status: 200, body: { state: 'revoked' } } : { status: 500, body: { error: done.why } };
    },
  },
];

/** Past this, a body is not even read to its end: the connection is cut, with no answer. */
const DRAIN_MAX = 1024 * 1024;

/**
 * The body, or null past `cap`. A body past the cap is still read to its end, kept nowhere, so the 413 reaches the
 * sender (leaving the stream early cuts the socket before the answer); past DRAIN_MAX the connection is cut.
 */
async function readCapped(req: http.IncomingMessage, cap: number): Promise<Buffer | null | 'cut'> {
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of req) {
    received += (chunk as Buffer).length;
    if (received > DRAIN_MAX) {
      req.destroy();
      return 'cut';
    }
    if (received <= cap) chunks.push(chunk as Buffer);
  }
  return received > cap ? null : Buffer.concat(chunks);
}

/** A signature over an answer, with the count of revocations it was signed with. */
type Signed = { signature: string; revocations: number } | null;

/** The signature waits for the sealed registry's key (async), so the answer is written once it came. */
async function send(res: http.ServerResponse, status: number, body: Record<string, unknown>, sign?: (text: string) => Promise<Signed>): Promise<void> {
  const text = JSON.stringify(body);
  const signed = (await sign?.(text)) ?? null;
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...(signed ? { 'Tars-Answer-Signature': signed.signature, 'Tars-Revocations': String(signed.revocations) } : {}),
  });
  res.end(text);
}

export async function handleMobileRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const svc = mobileService();
  const rawUrl = req.url || '/';
  const pathname = new URL(rawUrl, 'http://localhost').pathname;
  const isPair = pathname === PAIR_PATH;
  const body = await readCapped(req, isPair ? PAIR_BODY_MAX : BODY_MAX);
  if (body === 'cut') return;
  if (body === null) {
    await send(res, 413, { error: 'Request body too large' });
    return;
  }

  if (isPair) {
    if (req.method !== 'POST') {
      await send(res, 404, { error: 'Not found' });
      return;
    }
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(body.toString('utf8'));
    } catch {
      parsed = null;
    }
    const step = parsed && typeof parsed === 'object' ? (parsed as { step?: unknown }).step : undefined;
    const answer = step === 'commit' ? svc.windows.commit(parsed)
      : step === 'reveal' ? svc.windows.reveal(parsed)
        : step === 'wait' ? await svc.windows.wait(parsed)
          : svc.windows.status().open ? { status: 400, body: { error: 'A pairing request names its step: commit, reveal or wait.' } } : { status: 404, body: { error: 'Not found' } };
    const mac = answer.status === 404 ? null : await svc.registry.macKey();
    await send(res, answer.status, answer.body, async (text) => (mac?.ok
      ? { signature: signPairAnswer(mac.privateKey, body, answer.status, mac.revocations, text), revocations: mac.revocations } : null));
    return;
  }

  let param: string | undefined;
  const route = ROUTES.find((r) => {
    if (r.method !== req.method) return false;
    if (typeof r.path === 'string') return r.path === pathname;
    const found = r.path.exec(pathname);
    param = found?.[1];
    return !!found;
  });
  if (!route) {
    await send(res, 404, { error: 'Not found' });
    return;
  }
  const checked = await svc.verifier.verify({
    method: req.method ?? '', rawUrl, body, deviceHeader: req.headers['tars-device'], proofHeader: req.headers['tars-proof'],
    need: route.need, right: route.right,
  });
  if (!checked.ok && checked.status === 401) {
    await send(res, 401, { error: checked.error });
    return;
  }
  // The key and the count from one read, made once the route ran: the answer says the record as it is now.
  const signer = (device: MobileDevice, canonical: string, status: number) => async (text: string): Promise<Signed> => {
    const mac = await svc.registry.macKey();
    if (!mac.ok) return null;
    return { signature: signAnswer(mac.privateKey, { deviceId: device.id, canonical, status, revocations: mac.revocations, body: text }), revocations: mac.revocations };
  };
  if (!checked.ok) {
    const said = checked.status === 410 ? { state: checked.standing } : { error: checked.error };
    await send(res, checked.status, said, signer(checked.device, checked.canonical, checked.status));
    return;
  }
  // The phone read again in the touch's own turn, after the proof's: a revoke or "Forget all phones" that came between
  // them ends it before its route runs, told as the proof's check would have told it (the Audit's S1 on #803).
  // So a request opens the sealed record three times, in three turns queued with every other step on it (the proof's
  // lookup, this touch, the key its answer is signed with): apart on purpose, each reading the record as it is then,
  // so no open is shared. Fine at three phones; to weigh again if the push code adds steps (the Audit's N4 on #803).
  const standing = await svc.registry.touch(checked.device.id);
  if (standing === 'unknown') {
    await send(res, 401, { error: 'Unauthorized' });
    return;
  }
  if (standing !== 'live') {
    await send(res, 410, { state: standing }, signer(checked.device, checked.canonical, 410));
    return;
  }
  if ('open' in route) {
    await route.open(checked.device, res);
    return;
  }
  // The door is outside the API's own catch (api-server.ts): a route that reads files (a thread's transcripts) answers
  // a 500 when it throws, never an uncaught rejection.
  let json: unknown;
  try {
    json = body.length ? JSON.parse(body.toString('utf8')) : undefined;
  } catch {
    json = undefined;
  }
  let out: Answer;
  try {
    out = await route.run(checked.device, { param, query: new URL(rawUrl, 'http://localhost').searchParams, body: json });
  } catch (err) {
    console.error(`[mobile] a phone's ${route.need === 'act' ? 'act' : 'read'} failed:`, err instanceof Error ? err.message : err);
    out = { status: 500, body: { error: route.need === 'act' ? 'Tars could not do this.' : 'Tars could not read this.' } };
  }
  await send(res, out.status, out.body, signer(checked.device, checked.canonical, out.status));
}
