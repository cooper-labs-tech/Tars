import { agents } from '../../core/agent-manager';
import { chatRunBy } from '../chat-runners';
import { artifactChanged, artifactStore } from '../artifacts';
import { ArtifactError, type ArtifactErrorCode, type ArtifactRecord, type ArtifactStore } from '../artifacts/store';
import type { AgentStatus } from '../../types';
import type { RouteApp, RouteRequest, SendJson } from './types';

/**
 * The artifacts over the local API (A1 of the artifacts plan, §2.4 and §3): what mcp-artifacts calls. Authenticated
 * like every route under /api/ (api-server.ts), and more narrowly here:
 *
 * - Only an agent's own terminal token writes or reads: the shared token names nobody, a delegated run's token is
 *   not its agent's terminal (an artifact belongs to a permanent agent, which comments reach later), a Hermes
 *   gateway's secret opens nothing here, and a token whose agent left the fleet is refused. Tars's own pass (the
 *   super chat) reads, and never writes.
 * - The publisher is the token's agent, with its name, project, the chat it runs and its session from the fleet:
 *   never a field of the body. Only the publisher writes an artifact (the store refuses anyone else, naming it).
 * - An agent reads its own project's artifacts and no other's.
 * - Sharing is "only you": a create that names it is refused, and no route changes it.
 *
 * POST /api/artifacts { kind, title }                     opens an upload for a new artifact (page only in A1)
 * POST /api/artifacts/:id/uploads                          opens an upload for its next version (the publisher)
 * POST /api/artifacts/uploads/:upload/files { path, offset, data }   one part, base64, at most 2.5 MB raw
 * POST /api/artifacts/uploads/:upload/commit { baseVersion, files, entry?, message? }
 * GET  /api/artifacts?scope=mine|project|chat
 * GET  /api/artifacts/:id?version=                        metadata, a version (the head by default), its files
 * GET  /api/artifacts/:id/history
 * GET  /api/artifacts/:id/file?version=&path=             a file's text, or that it is binary
 */

const ID = 'art-[0-9a-f]{12}';
const UPLOAD = 'up-[0-9a-f]{16}';
const A1_KINDS = ['page'];
/** A text file read back to an agent at most this large; a larger one is said, not sent. */
const TEXT_MAX = 1024 * 1024;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const STATUS: Record<ArtifactErrorCode, number> = {
  refused: 400, forbidden: 403, 'not-found': 404, conflict: 409, expired: 410, 'too-large': 413, corrupt: 500,
};

type Caller = { kind: 'agent'; agent: AgentStatus } | { kind: 'tars' };

/** Who may call, and as whom: an agent by its own terminal token, or Tars's own pass for a read. */
function callerOf(req: RouteRequest, sendJson: SendJson, write: boolean): Caller | undefined {
  if (req.callerAgentId) {
    const agent = agents.get(req.callerAgentId);
    if (!agent) {
      sendJson({ error: 'The agent this token was minted for is no longer in Tars\'s fleet.' }, 403);
      return undefined;
    }
    if (!req.callerTerminal) {
      sendJson({ error: 'Artifacts are published and read from an agent\'s own terminal, not from a delegated run.' }, 403);
      return undefined;
    }
    return { kind: 'agent', agent };
  }
  if (req.internal && !write) return { kind: 'tars' };
  sendJson({ error: 'Artifacts take an agent\'s own token (CLAUDE_MGR_API_TOKEN, in its terminal\'s environment).' }, 403);
  return undefined;
}

function storeOr503(sendJson: SendJson): ArtifactStore | undefined {
  const store = artifactStore();
  if (!store) sendJson({ error: 'The artifacts store is not open in this run of Tars: its log says why.' }, 503);
  return store ?? undefined;
}

/** Runs a store call, and answers its refusal with its own status and sentence. */
function answering<T>(sendJson: SendJson, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ArtifactError) {
      sendJson({ error: error.message, code: error.code }, STATUS[error.code]);
      return undefined;
    }
    throw error;
  }
}

/** The artifact, when this caller may read it: its own project's, for an agent. */
function readable(store: ArtifactStore, caller: Caller, id: string, sendJson: SendJson): ArtifactRecord | undefined {
  const artifact = store.get(id);
  if (!artifact || artifact.deleted) {
    sendJson({ error: `No artifact ${id}.`, code: 'not-found' }, 404);
    return undefined;
  }
  if (caller.kind === 'agent' && artifact.projectPath !== caller.agent.projectPath) {
    sendJson({ error: `${id} belongs to another project: an agent reads its own project's artifacts.`, code: 'forbidden' }, 403);
    return undefined;
  }
  return artifact;
}

export function registerArtifactsRoutes(app: RouteApp): void {
  app.post('/api/artifacts', (req, sendJson) => {
    const caller = callerOf(req, sendJson, true);
    if (!caller || caller.kind !== 'agent') return;
    const { kind, title, sharing } = req.body as { kind?: unknown; title?: unknown; sharing?: unknown };
    if (sharing !== undefined) {
      sendJson({ error: 'An artifact\'s sharing is "only you": it is seen in Tars\'s window, and no route changes that.' }, 400);
      return;
    }
    if (typeof kind !== 'string' || !A1_KINDS.includes(kind)) {
      sendJson({ error: `This version of Tars publishes ${A1_KINDS.join(', ')} artifacts.` }, 400);
      return;
    }
    const store = storeOr503(sendJson);
    if (!store) return;
    const agent = caller.agent;
    const opened = answering(sendJson, () => store.beginCreate({
      agentId: agent.id,
      name: agent.name || agent.id,
      projectPath: agent.projectPath,
      chatId: chatRunBy(agent)?.id ?? null,
      sessionId: agent.currentSessionId ?? null,
    }, { kind: 'page', title: title as string }));
    if (opened) sendJson({ success: true, ...opened });
  });

  app.post(new RegExp(`^/api/artifacts/(${ID})/uploads$`), (req, sendJson) => {
    const caller = callerOf(req, sendJson, true);
    if (!caller || caller.kind !== 'agent') return;
    const store = storeOr503(sendJson);
    if (!store) return;
    const opened = answering(sendJson, () => store.beginUpdate(caller.agent.id, req.params.id));
    if (opened) sendJson({ success: true, ...opened });
  });

  app.post(new RegExp(`^/api/artifacts/uploads/(${UPLOAD})/files$`), (req, sendJson) => {
    const caller = callerOf(req, sendJson, true);
    if (!caller || caller.kind !== 'agent') return;
    const { path, offset, data } = req.body as { path?: unknown; offset?: unknown; data?: unknown };
    if (typeof data !== 'string' || !BASE64.test(data)) {
      sendJson({ error: 'A part\'s data is its bytes in base64.' }, 400);
      return;
    }
    if (!Number.isSafeInteger(offset) || (offset as number) < 0) {
      sendJson({ error: 'A part\'s offset is where it starts in its file, in bytes.' }, 400);
      return;
    }
    const store = storeOr503(sendJson);
    if (!store) return;
    const done = answering(sendJson, () => store.putPart(caller.agent.id, req.params.id, {
      path: path as string, offset: offset as number, data: Buffer.from(data, 'base64'),
    }));
    if (done) sendJson({ success: true, ...done });
  });

  app.post(new RegExp(`^/api/artifacts/uploads/(${UPLOAD})/commit$`), (req, sendJson) => {
    const caller = callerOf(req, sendJson, true);
    if (!caller || caller.kind !== 'agent') return;
    const store = storeOr503(sendJson);
    if (!store) return;
    const { baseVersion, files, entry, message } = req.body as { baseVersion?: unknown; files?: unknown; entry?: unknown; message?: unknown };
    if (!Number.isSafeInteger(baseVersion) || (baseVersion as number) < 0) {
      sendJson({ error: 'baseVersion is the version this one follows: 0 for a new artifact, else the head you read.' }, 400);
      return;
    }
    const done = answering(sendJson, () => store.commit(caller.agent.id, req.params.id, {
      baseVersion: baseVersion as number,
      files: files as never,
      entry: typeof entry === 'string' ? entry : undefined,
      message: typeof message === 'string' ? message : undefined,
    }));
    if (!done) return;
    artifactChanged({ id: done.artifactId, version: done.version, what: done.version === 1 ? 'published' : 'version' });
    sendJson({ success: true, ...done });
  });

  app.get('/api/artifacts', (req, sendJson) => {
    const caller = callerOf(req, sendJson, false);
    if (!caller) return;
    const store = storeOr503(sendJson);
    if (!store) return;
    const scope = req.url.searchParams.get('scope') ?? 'project';
    if (!['mine', 'project', 'chat'].includes(scope)) {
      sendJson({ error: 'scope is mine, project or chat.' }, 400);
      return;
    }
    if (caller.kind === 'tars') {
      sendJson({ success: true, artifacts: store.list({}) });
      return;
    }
    const agent = caller.agent;
    const project = store.list({ projectPath: agent.projectPath });
    const chat = chatRunBy(agent)?.id;
    const artifacts = scope === 'mine' ? project.filter(a => a.publisherId === agent.id)
      : scope === 'chat' ? (chat ? project.filter(a => a.chatId === chat) : [])
        : project;
    sendJson({ success: true, artifacts });
  });

  app.get(new RegExp(`^/api/artifacts/(${ID})$`), (req, sendJson) => {
    const caller = callerOf(req, sendJson, false);
    if (!caller) return;
    const store = storeOr503(sendJson);
    if (!store) return;
    const artifact = readable(store, caller, req.params.id, sendJson);
    if (!artifact) return;
    const asked = req.url.searchParams.get('version');
    const n = asked === null ? artifact.head : Number(asked);
    const version = store.history(artifact.id).find(v => v.version === n);
    if (!version) {
      sendJson({ error: `${artifact.id} has no version ${asked}: its head is ${artifact.head}.`, code: 'not-found' }, 404);
      return;
    }
    sendJson({ success: true, artifact, version, files: store.versionFiles(artifact.id, n) });
  });

  app.get(new RegExp(`^/api/artifacts/(${ID})/history$`), (req, sendJson) => {
    const caller = callerOf(req, sendJson, false);
    if (!caller) return;
    const store = storeOr503(sendJson);
    if (!store) return;
    const artifact = readable(store, caller, req.params.id, sendJson);
    if (!artifact) return;
    sendJson({ success: true, artifact, versions: store.history(artifact.id) });
  });

  app.get(new RegExp(`^/api/artifacts/(${ID})/file$`), (req, sendJson) => {
    const caller = callerOf(req, sendJson, false);
    if (!caller) return;
    const store = storeOr503(sendJson);
    if (!store) return;
    const artifact = readable(store, caller, req.params.id, sendJson);
    if (!artifact) return;
    const n = Number(req.url.searchParams.get('version') ?? artifact.head);
    const filePath = req.url.searchParams.get('path') ?? '';
    const file = store.versionFiles(artifact.id, n).find(f => f.path === filePath);
    const data = answering(sendJson, () => store.readFile(artifact.id, n, filePath));
    if (!data || !file) return;
    const text = data.length <= TEXT_MAX && !data.includes(0) ? new TextDecoder('utf-8', { fatal: true }) : undefined;
    let decoded: string | undefined;
    try { decoded = text?.decode(data); } catch { decoded = undefined; }
    sendJson(decoded !== undefined
      ? { success: true, path: file.path, mime: file.mime, size: file.size, text: decoded }
      : { success: true, path: file.path, mime: file.mime, size: file.size, binary: true });
  });
}
