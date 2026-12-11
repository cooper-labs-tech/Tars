import * as path from 'path';
import { MIME_TYPES } from '../../constants';
import { ArtifactError, type ArtifactStore } from './store';

/**
 * What the tars-artifact scheme answers, and what the artifacts session lets through (§5.2 of the artifacts plan,
 * U4). A published page is an agent's code. It runs in a view of its own (view.ts), on an in-memory session whose
 * only handler is artifactResponse, and the measurements of 2026-12-07 (0 HTTP and 0 UDP to the canaries) are
 * these walls:
 * - every answer carries ARTIFACT_CSP, which allows no connection at all (not even to the page's own files),
 *   no form, no frame, no worker, and `nosniff`; never a CORS header, never a redirect;
 * - every request the page makes must be its own artifact's origin, `data:` or `blob:` (requestAllowed): the second
 *   wall, which holds alone when the CSP is taken away;
 * - every navigation must stay in the same artifact (navigationAllowed).
 *
 * An address is `tars-artifact://<artifact id>/v<n>/<logical path>`: each artifact is an origin of its own, and its
 * versions share it. The store serves a file only once its bytes hash to what its row says.
 */

export const ARTIFACT_SCHEME = 'tars-artifact';

export const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
].join('; ');

const ID = /^art-[0-9a-f]{12}$/;

export interface ArtifactAnswer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/** The address of a file of a version, each segment of its path encoded. */
export function artifactUrl(artifactId: string, version: number, filePath: string): string {
  return `${ARTIFACT_SCHEME}://${artifactId}/v${version}/${filePath.split('/').map(encodeURIComponent).join('/')}`;
}

/** The artifact id an address of the scheme names, or null. */
function artifactOf(url: string): string | null {
  const m = /^tars-artifact:\/\/([^/?#]*)(?:[/?#]|$)/.exec(url);
  return m && ID.test(m[1]) ? m[1] : null;
}

function answer(status: number, body: string | Buffer, type = 'text/plain; charset=utf-8'): ArtifactAnswer {
  return {
    status,
    headers: { 'Content-Type': type, 'Content-Security-Policy': ARTIFACT_CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' },
    body: Buffer.isBuffer(body) ? body : Buffer.from(body),
  };
}

/** The scheme's answer to one address: a version's file, or a refusal, always with the walls. */
export function artifactResponse(store: ArtifactStore, url: string): ArtifactAnswer {
  const id = artifactOf(url);
  const m = /^tars-artifact:\/\/[^/]+\/v(\d+)\/([^?#]*)/.exec(url);
  if (!id || !m) return answer(400, 'Not an artifact address.');
  let filePath: string;
  try {
    filePath = m[2].split('/').map(decodeURIComponent).join('/');
  } catch {
    return answer(400, 'Not an artifact address.');
  }
  // A path the store's guard refuses (.., ~tars/, ...) is simply not one of the version's files: readFile says so.
  try {
    const data = store.readFile(id, Number(m[1]), filePath);
    const mime = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    return answer(200, data, mime.startsWith('text/') ? `${mime}; charset=utf-8` : mime);
  } catch (error) {
    if (error instanceof ArtifactError) return answer(error.code === 'corrupt' ? 500 : 404, error.code === 'corrupt' ? 'This file was altered on disk: it is not served.' : 'Not found.');
    return answer(500, 'Not served.');
  }
}

/** Whether a request of the page showing this artifact may go out: its own origin, data: and blob: only. */
export function requestAllowed(url: string, artifactId: string | null): boolean {
  if (!artifactId) return false;
  if (url.startsWith('data:')) return true;
  if (url.startsWith('blob:')) return artifactOf(url.slice('blob:'.length)) === artifactId;
  return artifactOf(url) === artifactId;
}

/** Whether the page may navigate there: within the same artifact only. */
export function navigationAllowed(url: string, artifactId: string | null): boolean {
  return !!artifactId && artifactOf(url) === artifactId;
}
