import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as http from 'http';
import { uploadHermesAttachment } from '../../../electron/services/hermes-client';
import type { HermesConnection } from '../../../electron/types/hermes';

/**
 * The upload path, against a real server rather than a mocked request.
 *
 * What matters here is the chain, and every link in it is a decision the
 * gateway actually enforces: an image has to reach /api/chat/image-upload,
 * because /api/files/upload would store it somewhere the chat cannot show it;
 * anything else has to reach /api/files/upload with an absolute path, because
 * the image endpoint answers "Upload payload must be an image" and a relative
 * path answers "Path must be absolute". Both of those 400s were observed
 * against JeanBrasse's gateway, and a mocked `hermesRequest` would assert none of it.
 *
 * What the page reads when the gateway refuses a file, written before that code:
 * - the gateway's own words as the error: its detail can name its paths, quote its stack or a key it read, and
 *   the page shows the error as it is;
 * - the cause dropped: the page says the file was not attached and not why, when the status says it (a sign-in
 *   refused, the gateway failing, the gateway timing out);
 * - the gateway's words lost: they are not in the log either, and nobody can find why;
 * - the file not named: the page lists several files, and an error that does not say which one is no answer.
 * - a sign-in refused said in the words of a file the system would not let Tars touch: for an expired session,
 *   that sends the person to their files rather than to Settings, where the other Hermes calls send them.
 */

interface Received {
  pathname: string;
  body: Record<string, unknown>;
}

let server: http.Server;
let baseUrl = '';
let received: Received[] = [];
/** What the fake gateway answers next. */
let reply: { status: number; body: unknown } = { status: 200, body: {} };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(raw); } catch { /* leave empty */ }
      received.push({ pathname: req.url ?? '', body });
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});

function conn(): HermesConnection {
  return { mode: 'remote', url: baseUrl };
}

function reset(): void {
  received = [];
  reply = { status: 200, body: {} };
}

describe('uploadHermesAttachment', () => {
  it('sends an image to the image endpoint as a data URL', async () => {
    reset();
    reply = { status: 200, body: { ok: true, path: '/root/.hermes/images/x_shot.png', bytes: 70 } };

    const result = await uploadHermesAttachment(conn(), {
      name: 'shot.png', mimeType: 'image/png', base64: 'aGk=', bytes: 3,
    });

    expect(result.success).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].pathname).toBe('/api/chat/image-upload');
    expect(received[0].body.data_url).toBe('data:image/png;base64,aGk=');
    expect(received[0].body.filename).toBe('shot.png');
    if (result.success) {
      expect(result.attachment.path).toBe('/root/.hermes/images/x_shot.png');
      expect(result.attachment.isImage).toBe(true);
    }
  });

  it('sends anything else to the file endpoint at an absolute path', async () => {
    reset();
    reply = { status: 200, body: { ok: true, path: '/root/.hermes/uploads/brief.pdf' } };

    const result = await uploadHermesAttachment(conn(), {
      name: 'brief.pdf', mimeType: 'application/pdf', base64: 'aGk=', bytes: 3,
    });

    expect(result.success).toBe(true);
    expect(received[0].pathname).toBe('/api/files/upload');
    // `~`-rooted counts as absolute to the gateway; a bare relative path does not.
    expect(received[0].body.path).toBe('~/.hermes/uploads/brief.pdf');
    expect(received[0].body.overwrite).toBe(true);
    if (result.success) expect(result.attachment.isImage).toBe(false);
  });

  it('cannot be made to write outside the upload directory', async () => {
    reset();
    reply = { status: 200, body: { ok: true, path: '/root/.hermes/uploads/passwd' } };

    await uploadHermesAttachment(conn(), {
      name: '../../../etc/passwd', mimeType: 'text/plain', base64: 'aGk=', bytes: 3,
    });

    expect(received[0].body.path).toBe('~/.hermes/uploads/passwd');
  });

  it('keeps the name intact', async () => {
    reset();
    reply = { status: 200, body: { ok: true, path: '/root/.hermes/uploads/x' } };

    await uploadHermesAttachment(conn(), {
      name: 'Q3 Report v2.final.pdf', mimeType: 'application/pdf', base64: 'aGk=', bytes: 3,
    });

    // Written out because an over-eager sanitiser is easy to get wrong and
    // silent when it is: an earlier one stripped digits, capitals and every
    // letter in "f", turning brief.pdf into brie.pd.
    expect(received[0].body.path).toBe('~/.hermes/uploads/Q3 Report v2.final.pdf');
  });

  it('says the gateway refused the file in Tars\'s words, and logs the gateway\'s own', async () => {
    reset();
    reply = { status: 400, body: { detail: 'Upload payload must be an image' } };
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const result = await uploadHermesAttachment(conn(), {
        name: 'notes.txt', mimeType: 'text/plain', base64: 'aGk=', bytes: 3,
      });

      expect(result).toEqual({ success: false, error: 'notes.txt was not attached.', needsSignIn: false });
      expect(warned.mock.calls.flat().join('\n')).toContain('Upload payload must be an image');
    } finally {
      warned.mockRestore();
    }
  });

  it('treats a 401 as needing a sign-in', async () => {
    reset();
    reply = { status: 401, body: { detail: 'Unauthorized' } };

    const result = await uploadHermesAttachment(conn(), {
      name: 'notes.txt', mimeType: 'text/plain', base64: 'aGk=', bytes: 3,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.needsSignIn).toBe(true);
  });

  it('refuses a 200 that carries no path, rather than staging a file that is nowhere', async () => {
    reset();
    reply = { status: 200, body: { ok: true } };

    const result = await uploadHermesAttachment(conn(), {
      name: 'notes.txt', mimeType: 'text/plain', base64: 'aGk=', bytes: 3,
    });

    expect(result.success).toBe(false);
  });
});

describe('what the page reads when the gateway refuses a file', () => {
  const STACK = 'Traceback (most recent call last): File "/home/hermes/.hermes/gateway/upload.py", line 41, KeyError: \'api_key\'';
  /** [status, the gateway's detail, what the page reads, whether signing in would fix it]. */
  const REFUSALS: Array<[number, unknown, string, boolean]> = [
    [500, { detail: STACK }, 'notes.txt was not attached: the service failed on its side.', false],
    [503, { detail: [{ msg: 'worker at /home/hermes/.hermes busy' }] }, 'notes.txt was not attached: the service failed on its side.', false],
    [504, 'upstream timed out after 120 s', 'notes.txt was not attached: it took too long to answer.', false],
    [401, { detail: 'Unauthorized: session hm_planted_0042 expired' }, 'notes.txt was not attached: sign in to Hermes in Settings.', true],
    [403, { detail: 'Forbidden: /home/hermes/.hermes/uploads is read-only' }, 'notes.txt was not attached: sign in to Hermes in Settings.', true],
    [404, {}, 'notes.txt was not attached.', false],
    [413, { detail: 'Request body of 13 MB over /home/hermes limit' }, 'notes.txt was not attached.', false],
  ];

  it.each(REFUSALS)('on a %i: the file named, the cause when the status says it, the gateway\'s words only in the log', async (status, body, sentence, needsSignIn) => {
    reset();
    reply = { status, body };
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const result = await uploadHermesAttachment(conn(), {
        name: 'notes.txt', mimeType: 'text/plain', base64: 'aGk=', bytes: 3,
      });

      expect(result).toEqual({ success: false, error: sentence, needsSignIn });
      if (!result.success) for (const word of ['/home/hermes', 'Traceback', 'api_key', 'hm_planted_0042', 'upstream', 'HTTP']) expect(result.error).not.toContain(word);
      const log = warned.mock.calls.flat().join('\n');
      expect(log).toContain(String(status));
      expect(log).toContain('notes.txt');
    } finally {
      warned.mockRestore();
    }
  });

  it('logs what the gateway said, word for word', async () => {
    reset();
    reply = { status: 500, body: { detail: STACK } };
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await uploadHermesAttachment(conn(), { name: 'notes.txt', mimeType: 'text/plain', base64: 'aGk=', bytes: 3 });
      expect(warned.mock.calls.flat().join('\n')).toContain(STACK);
    } finally {
      warned.mockRestore();
    }
  });

  it('names the file when the gateway took it and gave back no path', async () => {
    reset();
    reply = { status: 200, body: { ok: true } };

    const result = await uploadHermesAttachment(conn(), {
      name: 'notes.txt', mimeType: 'text/plain', base64: 'aGk=', bytes: 3,
    });

    expect(result).toEqual({ success: false, error: 'notes.txt was not attached: the gateway returned no path for it.' });
  });
});
