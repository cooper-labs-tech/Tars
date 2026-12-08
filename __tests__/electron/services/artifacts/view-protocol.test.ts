import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { openArtifactStore, type ArtifactStore } from '../../../../electron/services/artifacts/store';
import { ARTIFACT_CSP, artifactResponse, artifactUrl, navigationAllowed, requestAllowed } from '../../../../electron/services/artifacts/view-protocol';

/**
 * What the tars-artifact scheme answers, and what the artifacts session lets through (U4 of the artifacts plan,
 * §5.2). A published page is an agent's code: it runs in a view of its own, on an in-memory session whose only
 * handler is this one. The headers keep it from reaching anything (measured with canaries on 2026-12-07: 0 HTTP,
 * 0 UDP), and the allowlist is the second wall, which holds alone when the CSP is taken away.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. A response goes out without the CSP: a file, a 404, a refused or altered file, a path under `~tars/`, a
 *    version or an artifact that does not exist, a malformed address.
 * 2. A file of an unknown extension is served as anything but application/octet-stream (a page could make the
 *    browser run a `.txt` as HTML), or a known one with another type than the store's map.
 * 3. `X-Content-Type-Options: nosniff` is missing from a response.
 * 4. The allowlist takes a request off the artifact's own origin: another artifact's, `tars-artifact://` with no
 *    id or with a malformed one, `file:`, `app:`, `local-file:`, `http:` or `https:` (loopback included, Tars's
 *    API among them), `ws:`, `about:`; or refuses the artifact's own files, `data:` or `blob:`.
 * 5. A response is a redirect, or carries a CORS header.
 * 6. A path that climbs out (`..`, encoded or not) reaches anything; a file altered on disk is served.
 * 7. A navigation is let through to anything but the same artifact (another artifact's origin, http, file,
 *    javascript:).
 * 8. The address of a version's entry is not under the artifact's own origin, or a path's segments are not encoded
 *    (a space, a `#`, a `?` in a file name would cut the address).
 * 9. Over-correction: the entry, a file in a folder, or a file whose name holds a space, is not served with its
 *    bytes and its type.
 */

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

let root: string;
let store: ArtifactStore;
let id: string;
let other: string;

function publish(files: Record<string, string>): string {
  const who = { agentId: 'agent-a', name: 'A', projectPath: '/p' };
  const { artifactId, uploadId } = store.beginCreate(who, { kind: 'page', title: 'x' });
  for (const [p, d] of Object.entries(files)) store.putPart('agent-a', uploadId, { path: p, offset: 0, data: Buffer.from(d) });
  store.commit('agent-a', uploadId, { baseVersion: 0, files: Object.entries(files).map(([p, d]) => ({ path: p, size: Buffer.byteLength(d), sha256: sha(d) })) });
  return artifactId;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-view-'));
  store = openArtifactStore(path.join(root, 'artifacts'));
  id = publish({ 'index.html': '<h1>hi</h1>', 'assets/app.js': 'js', 'notes.unknownext': '<script>x</script>', 'my page.html': 'spaced', 'data.txt': 't' });
  other = publish({ 'index.html': 'other' });
});

afterEach(() => {
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const answer = (url: string) => artifactResponse(store, url);

describe('what the scheme answers', () => {
  it('9. serves the entry, a file in a folder and a spaced name, with their bytes and types', () => {
    const entry = answer(artifactUrl(id, 1, 'index.html'));
    expect(entry.status).toBe(200);
    expect(entry.body.toString()).toBe('<h1>hi</h1>');
    expect(entry.headers['Content-Type']).toMatch(/^text\/html/);
    expect(answer(artifactUrl(id, 1, 'assets/app.js')).headers['Content-Type']).toBe('application/javascript');
    expect(answer(artifactUrl(id, 1, 'my page.html')).body.toString()).toBe('spaced');
  });

  it('1, 3, 5. puts the CSP and nosniff on every answer, and never a redirect or a CORS header', () => {
    const urls = [
      artifactUrl(id, 1, 'index.html'), artifactUrl(id, 1, 'missing.html'), `tars-artifact://${id}/v1/~tars/frame.html`,
      `tars-artifact://${id}/v9/index.html`, 'tars-artifact://art-000000000000/v1/index.html', `tars-artifact://${id}/index.html`,
      `tars-artifact://${id}/vx/index.html`, 'tars-artifact:///v1/index.html', `tars-artifact://${id}/v1/`,
    ];
    for (const url of urls) {
      const a = answer(url);
      expect(a.headers['Content-Security-Policy'], url).toBe(ARTIFACT_CSP);
      expect(a.headers['X-Content-Type-Options'], url).toBe('nosniff');
      expect(a.status < 300 || a.status >= 400, url).toBe(true);
      expect(Object.keys(a.headers).filter((h) => /^access-control-|^location$/i.test(h)), url).toEqual([]);
    }
    expect(answer(artifactUrl(id, 1, 'missing.html')).status).toBe(404);
    expect(ARTIFACT_CSP).toMatch(/default-src 'none'/);
    expect(ARTIFACT_CSP).toMatch(/connect-src 'none'/);
  });

  it('2. serves an unknown extension as octet-stream', () => {
    expect(answer(artifactUrl(id, 1, 'notes.unknownext')).headers['Content-Type']).toBe('application/octet-stream');
    expect(answer(artifactUrl(id, 1, 'data.txt')).headers['Content-Type']).toMatch(/^text\/plain/);
  });

  it('6. never climbs out, and never serves a file altered on disk', () => {
    for (const url of [`tars-artifact://${id}/v1/../../etc/passwd`, `tars-artifact://${id}/v1/%2e%2e/%2e%2e/etc/passwd`, `tars-artifact://${id}/v1/assets/..%2f..%2findex.html`]) {
      const a = answer(url);
      expect(a.status, url).toBeGreaterThanOrEqual(400);
      expect(a.body.toString(), url).not.toContain('root:');
    }
    fs.writeFileSync(path.join(root, 'artifacts', 'blobs', sha('<h1>hi</h1>').slice(0, 2), sha('<h1>hi</h1>')), '<h1>forged</h1>');
    const altered = answer(artifactUrl(id, 1, 'index.html'));
    expect(altered.status).toBe(500);
    expect(altered.body.toString()).not.toContain('forged');
  });
});

describe('what the session lets through', () => {
  it('4. takes the artifact\'s own origin, data: and blob:, and nothing else', () => {
    for (const url of [artifactUrl(id, 1, 'index.html'), `tars-artifact://${id}/v1/assets/app.js`, 'data:text/plain,x', `blob:tars-artifact://${id}/0000-1111`]) {
      expect(requestAllowed(url, id), url).toBe(true);
    }
    for (const url of [
      artifactUrl(other, 1, 'index.html'), 'tars-artifact:///v1/index.html', 'tars-artifact://ART-x/v1/index.html', `tars-artifact://${id}.evil/v1/x`,
      'file:///etc/passwd', 'app://-/index.html', 'local-file:///etc/passwd', 'http://127.0.0.1:31415/api/health', 'https://example.com/',
      'http://localhost:3000/', 'ws://127.0.0.1:9/ws', 'about:blank', 'javascript:alert(1)', 'not a url',
      // Another origin's blob (the mutation bench of 2026-12-08: the case was missing).
      `blob:tars-artifact://${other}/0000-1111`, 'blob:http://127.0.0.1:9/0000-1111', 'blob:null/0000',
    ]) {
      expect(requestAllowed(url, id), url).toBe(false);
    }
    expect(requestAllowed(artifactUrl(id, 1, 'index.html'), null)).toBe(false);
  });

  it('7. lets a navigation stay in the same artifact only', () => {
    expect(navigationAllowed(artifactUrl(id, 2, 'other.html'), id)).toBe(true);
    for (const url of [artifactUrl(other, 1, 'index.html'), 'http://127.0.0.1:9/self-nav?leak=x', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'about:blank']) {
      expect(navigationAllowed(url, id), url).toBe(false);
    }
  });

  it('8. addresses an entry under its own origin, each segment encoded', () => {
    expect(artifactUrl(id, 3, 'index.html')).toBe(`tars-artifact://${id}/v3/index.html`);
    expect(artifactUrl(id, 1, 'my page#1?.html')).toBe(`tars-artifact://${id}/v1/my%20page%231%3F.html`);
    expect(artifactUrl(id, 1, 'dir/a b.html')).toBe(`tars-artifact://${id}/v1/dir/a%20b.html`);
  });
});
