import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What the Review page reads when a scan of a project's repositories, or a search across them, fails
 * (electron/handlers/review-handlers.ts): the `done` event of review:repositories and of review:search.
 *
 * A scan reads folders and runs git in each repository it finds: what fails names a folder under the home, an errno,
 * git's command line and its lines. The page shows the event's `error` as it is.
 *
 * How this can fail, written before the code:
 * 1. the event carries the error's own message: a path, an errno, git's command line reach the page;
 * 2. the cause dropped, or its code missing from the event;
 * 3. a cause Tars has no words for said in the error's words rather than not at all;
 * 4. the error not in the log;
 * 5. the event that ends the scan or the search not sent, or sent under another id: the page waits for an end that
 *    never comes;
 * 6. over-correction: the answers given on purpose (a project Tars does not know, nothing to search for) changed.
 *
 * The scan and the search are stood in for: each throws what a test plants, and finds nothing otherwise. The events
 * are caught where they are broadcast.
 */

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<Record<string, unknown>>>(),
  events: [] as Array<{ channel: string; payload: Record<string, unknown> }>,
  fail: { at: '', err: null as unknown },
}));
/** Throws what the test planted, when the channel reaches this call. */
const failAt = (name: string) => {
  if (h.fail.at === name) throw h.fail.err;
};

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<Record<string, unknown>>) => { h.handlers.set(channel, fn); } },
}));
vi.mock('../../../electron/utils/broadcast', () => ({
  broadcastToAllWindows: (channel: string, payload: Record<string, unknown>) => { h.events.push({ channel, payload }); },
}));
vi.mock('../../../electron/core/agent-manager', () => ({ agents: new Map() }));
vi.mock('../../../electron/services/review-repositories', () => ({
  scanProject: async () => {
    failAt('scanProject');
    return { state: 'complete', skipped: [], foldersRead: 0, repos: [] };
  },
  repositoryState: async () => ({}),
  searchRepositories: async () => {
    failAt('searchRepositories');
    return 0;
  },
  mayReview: () => false,
}));

import { registerReviewHandlers } from '../../../electron/handlers/review-handlers';
import { DATA_DIR } from '../../../electron/constants';

const call = (channel: string, ...args: unknown[]) => {
  const fn = h.handlers.get(channel);
  if (!fn) throw new Error(`${channel} is not registered`);
  return fn({}, ...args);
};

const HOME = os.homedir();
const PROJECT = path.join(HOME, 'projects', 'atlas');

beforeAll(() => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'projects.json'), JSON.stringify([PROJECT]));
});

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.handlers.clear();
  h.events.length = 0;
  h.fail = { at: '', err: null };
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  registerReviewHandlers();
});
afterEach(() => {
  errored.mockRestore();
  warned.mockRestore();
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(HOME);
  for (const p of planted) expect(text).not.toContain(p);
}
/** The event that ended the scan or the search, once it is sent. */
async function doneOn(channel: string): Promise<Record<string, unknown>> {
  await vi.waitFor(() => {
    if (!h.events.some(e => e.channel === channel && e.payload.kind === 'done')) throw new Error(`no done event on ${channel} yet`);
  });
  return h.events.find(e => e.channel === channel && e.payload.kind === 'done')!.payload;
}

/** What a scan can throw: [what, the error, the clause Tars adds, its code, words the page must not show]. */
const CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['git\'s command line and its lines',
    () => Object.assign(new Error(`Command failed: git -C ${PROJECT} status --porcelain\nfatal: not a git repository: ${PROJECT}/.git`), { code: 128 }),
    '', undefined, ['Command failed', 'fatal', 'porcelain', 'atlas']],
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, scandir '${PROJECT}'`), { code: 'EACCES', errno: -13, syscall: 'scandir', path: PROJECT }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'atlas']],
  ['a program that is not installed',
    () => Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT', errno: -2, syscall: 'spawn git', path: 'git' }),
    ': the program is not installed', 'not-installed', ['ENOENT', 'spawn']],
];

describe('what the Review page reads when a scan fails', () => {
  it.each(CARRIERS)('on %s: the done event, under the answered id, with its own sentence, the clause and code when they fit',
    async (_what, planted, clause, code, words) => {
      const err = planted();
      h.fail = { at: 'scanProject', err };
      const answer = await call('review:repositories', { projectPath: PROJECT, refresh: true });
      const done = await doneOn('review:repositories:event');
      expect(done).toEqual({
        scanId: answer.scanId, projectPath: PROJECT, kind: 'done',
        error: `Tars could not read this project's repositories${clause}.`, ...(code ? { code } : {}),
      });
      holdsNone(done.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });
});

describe('what the Review page reads when a search fails', () => {
  it.each(CARRIERS)('on %s: the done event, under the answered id, with its own sentence, the clause and code when they fit',
    async (_what, planted, clause, code, words) => {
      const err = planted();
      h.fail = { at: 'searchRepositories', err };
      const answer = await call('review:search', { query: 'login' });
      const done = await doneOn('review:search:event');
      expect(done).toEqual({
        searchId: answer.searchId, kind: 'done',
        error: `Tars could not finish the search${clause}.`, ...(code ? { code } : {}),
      });
      holdsNone(done.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it('6. keeps the answers given on purpose', async () => {
    expect(await call('review:repositories', { projectPath: path.join(HOME, 'unknown') }))
      .toEqual({ error: 'Not a project Tars knows.', code: 'unknown_project' });
    expect(await call('review:search', { query: '  ' })).toEqual({ error: 'Nothing to search for.', code: 'empty_query' });
  });
});
