import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * overseer:attachData, what a paste or a drop on the Hermes page needs (#124,
 * contract 3): the upload overseer:attachFiles does, without its dialog.
 *
 * How it fails, written before the code (2026-09-24):
 * 1. It opens the file dialog anyway, so a paste asks the person to pick the
 *    file they just pasted.
 * 2. The bytes reach the gateway altered: anything but their exact base64.
 * 3. A file over the 12 MB cap goes up anyway, or sinks the ones beside it.
 * 4. Something that is not bytes (a string, an object) is sent as if it were.
 * 5. With Hermes not configured it says nothing about why.
 *
 * And what the page reads when a file fails, overseer:attachFiles as well (written before that code):
 * 6. A file that cannot be read, or sent, is named with the error's own words after it: the path of the file
 *    picked, under the home, an errno, the gateway's address.
 * 7. The cause dropped: the page says the file was not attached and not why, when Tars can say it (it was not
 *    found, the system did not allow it, the server could not be reached); or the error not in the log.
 * 8. A file the gateway refused named twice: its name put before the upload's own sentence, which names it already.
 * 9. A gateway that does not answer, or not in time, said with the bare clause rather than the advice the other Hermes
 *    pages give: where Tars looked for it (the host and port of the settings, never the error's address) and what to
 *    do about it.
 */

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const showOpenDialog = vi.fn();
const upload = vi.fn();
let connection: object | null = { url: 'http://hermes.test', token: 't' };

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler); } },
  dialog: { showOpenDialog: (...args: unknown[]) => showOpenDialog(...args) },
}));
vi.mock('../../../electron/core/window-manager', () => ({ getMainWindow: () => null }));
vi.mock('../../../electron/services/hermes-config', () => ({ usableHermesConnection: () => connection }));
vi.mock('../../../electron/services/hermes-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../electron/services/hermes-client')>()),
  uploadHermesAttachment: (...args: unknown[]) => upload(...args),
}));

type Result = { success: boolean; error?: string; attachments: Array<{ name: string; path: string; bytes: number; isImage: boolean }> };
const attachData = (files: unknown) => handlers.get('overseer:attachData')!(null, files) as Promise<Result>;

beforeEach(async () => {
  handlers.clear();
  showOpenDialog.mockReset();
  upload.mockReset();
  upload.mockImplementation(async (_conn: unknown, file: { name: string; mimeType: string; bytes: number }) => ({
    success: true,
    attachment: { name: file.name, path: `~/.hermes/uploads/${file.name}`, bytes: file.bytes, isImage: file.mimeType.startsWith('image/') },
  }));
  connection = { url: 'http://hermes.test', token: 't' };
  const { registerOverseerHandlers } = await import('../../../electron/handlers/overseer-handlers');
  registerOverseerHandlers();
});

describe('a file pasted or dropped on the Hermes page', () => {
  it('goes up with its exact bytes, and no dialog', async () => {
    const result = await attachData([{ name: 'shot.png', mimeType: 'image/png', data: new Uint8Array([137, 80, 78, 71]) }]);

    expect(result.success, result.error).toBe(true);
    expect(showOpenDialog).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][1]).toMatchObject({
      name: 'shot.png', mimeType: 'image/png', bytes: 4, base64: Buffer.from([137, 80, 78, 71]).toString('base64'),
    });
    expect(result.attachments).toEqual([{ name: 'shot.png', path: '~/.hermes/uploads/shot.png', bytes: 4, isImage: true }]);
  });

  it('refuses what is too large or not bytes, names it, and sends the rest', async () => {
    const result = await attachData([
      { name: 'big.bin', mimeType: 'application/octet-stream', data: new Uint8Array(12 * 1024 * 1024 + 1) },
      { name: 'odd.txt', mimeType: 'text/plain', data: 'hello' },
      { name: 'ok.txt', mimeType: 'text/plain', data: new Uint8Array([104, 105]) },
    ]);

    expect(result.success).toBe(true);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.attachments.map(a => a.name)).toEqual(['ok.txt']);
    expect(result.error).toMatch(/big\.bin/);
    expect(result.error).toMatch(/odd\.txt/);
  });

  it('says Hermes is not configured when it is not', async () => {
    connection = null;
    const result = await attachData([{ name: 'a.txt', mimeType: 'text/plain', data: new Uint8Array([1]) }]);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not configured/i);
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('what the page reads when a file fails', () => {
  let errored: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { errored = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { errored.mockRestore(); });
  const logged = () => errored.mock.calls.flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
  const attachFiles = () => handlers.get('overseer:attachFiles')!(null) as Promise<Result>;

  it('6, 7, 9. names a paste or a drop that did not go up, in Tars\'s words or the board\'s advice, and sends the rest', async () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8642'), { code: 'ECONNREFUSED', address: '127.0.0.1', port: 8642 });
    const slow = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    const odd = new Error(`request to http://hermes.test/api/files/upload failed, reason: ${os.homedir()}/.hermes/uploads`);
    upload.mockImplementation(async (_conn: unknown, file: { name: string; bytes: number }) => {
      if (file.name === 'a.png') throw refused;
      if (file.name === 'b.png') throw slow;
      if (file.name === 'c.png') throw odd;
      return { success: true, attachment: { name: file.name, path: `~/.hermes/uploads/${file.name}`, bytes: file.bytes, isImage: true } };
    });
    const bytes = new Uint8Array([1, 2]);
    const result = await attachData(['a.png', 'b.png', 'c.png', 'ok.png'].map(name => ({ name, mimeType: 'image/png', data: bytes })));

    expect(result).toEqual({
      success: true,
      attachments: [{ name: 'ok.png', path: '~/.hermes/uploads/ok.png', bytes: 2, isImage: true }],
      error: 'a.png was not attached. Hermes does not answer at hermes.test. Start Hermes, or check its address in Settings.'
        + ' b.png was not attached. Hermes did not answer in time at hermes.test. It may be offline, or out of the network\'s reach.'
        + ' c.png was not attached.',
    });
    // The advice names the gateway of the settings, by its host: never the address the error carries.
    for (const word of ['ECONNREFUSED', '127.0.0.1', '8642', '/api/files/upload', os.homedir(), 'timeout']) expect(result.error).not.toContain(word);
    for (const err of [refused, slow, odd]) expect(logged()).toContain(err.message);
  });

  it('9. gives the board\'s advice for a picked file when the gateway does not answer', async () => {
    const dir = fs.mkdtempSync(path.join(os.homedir(), 'picked-'));
    const picked = path.join(dir, 'a.png');
    fs.writeFileSync(picked, 'x');
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [picked] });
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8642'), { code: 'ECONNREFUSED' });
    upload.mockRejectedValue(refused);

    expect(await attachFiles()).toEqual({
      success: false,
      attachments: [],
      error: 'a.png was not attached. Hermes does not answer at hermes.test. Start Hermes, or check its address in Settings.',
    });
    expect(logged()).toContain(refused.message);
  });

  it('8. gives the upload\'s own sentence for a file the gateway refused, which names it once', async () => {
    upload.mockImplementation(async (_conn: unknown, file: { name: string; bytes: number }) => (file.name === 'a.png'
      ? { success: false, error: 'a.png was not attached: the service failed on its side.', needsSignIn: false }
      : { success: true, attachment: { name: file.name, path: `~/.hermes/uploads/${file.name}`, bytes: file.bytes, isImage: true } }));
    const bytes = new Uint8Array([1, 2]);
    const result = await attachData(['a.png', 'ok.png'].map(name => ({ name, mimeType: 'image/png', data: bytes })));

    expect(result).toEqual({
      success: true,
      attachments: [{ name: 'ok.png', path: '~/.hermes/uploads/ok.png', bytes: 2, isImage: true }],
      error: 'a.png was not attached: the service failed on its side.',
    });
  });

  it('8. gives the upload\'s own sentence for a picked file the gateway refused, which names it once', async () => {
    const dir = fs.mkdtempSync(path.join(os.homedir(), 'picked-'));
    const picked = path.join(dir, 'a.png');
    fs.writeFileSync(picked, 'x');
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [picked] });
    upload.mockResolvedValue({ success: false, error: 'a.png was not attached: the service failed on its side.', needsSignIn: false });

    expect(await attachFiles()).toEqual({ success: false, attachments: [], error: 'a.png was not attached: the service failed on its side.' });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('6, 7. names a picked file that cannot be read, in Tars\'s words, and sends the rest', async () => {
    const dir = fs.mkdtempSync(path.join(os.homedir(), 'picked-'));
    const locked = path.join(dir, 'locked.txt');
    const ok = path.join(dir, 'ok.txt');
    fs.writeFileSync(locked, 'x');
    fs.chmodSync(locked, 0o000);
    fs.writeFileSync(ok, 'hi');
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path.join(dir, 'gone.png'), locked, ok] });
    try {
      const result = await attachFiles();
      expect(result).toEqual({
        success: true,
        attachments: [{ name: 'ok.txt', path: '~/.hermes/uploads/ok.txt', bytes: 2, isImage: false }],
        error: 'gone.png was not attached: it was not found. locked.txt was not attached: the system did not allow it.',
      });
      for (const word of ['ENOENT', 'EACCES', 'picked-', os.homedir()]) expect(result.error).not.toContain(word);
      expect(logged()).toMatch(/ENOENT/);
      expect(logged()).toMatch(/EACCES/);
    } finally {
      fs.chmodSync(locked, 0o600);
    }
  });
});
