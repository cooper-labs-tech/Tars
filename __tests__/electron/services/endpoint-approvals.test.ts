// First: the home's guard, before anything loads electron/constants (throwaway-home.ts).
import '../../setup/throwaway-home';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import type { AppSettings } from '../../../electron/types';
import { APP_SETTINGS_FILE, DATA_DIR, PRIVATE_DIR } from '../../../electron/constants';
import { assertThrowaway } from '../../setup/throwaway-dirs';
import { hasPosixModes } from '../../setup/platform-limits';

/**
 * An endpoint's approval, held in the private folder (the Audit's I-2 on #711, 01/12). The endpoints, approval
 * included, live in ~/.tars/app-settings.json, which every agent can edit, and a restart reads it back. Since the
 * owner's approval alone turns an endpoint's traces on, an agent that edits that file and waits for a restart would
 * approve its own endpoint, its proxying and its traces. The approval is mirrored in ~/.tars-private, as the consent
 * already is: an approval the private record does not hold is none. Written before the code. How it can fail:
 *
 * E1.  An approval written into app-settings.json by hand (an agent's edit, no record) is honoured after a restart:
 *      the proxy sends to it (no 403 endpoint_not_approved), the gate offers its traces, or the window shows it approved.
 * E2.  An agent's hand edit moving an endpoint the owner approved (base URL and approved base URL to its address,
 *      approved) is honoured after a restart; or the window loses the owner's approved address.
 * E3.  The owner's save of another field (the hold) after that edit approves the agent's address.
 * E4.  Extra headers changed by hand on an approved endpoint are honoured after a restart.
 * E5.  The owner's approval in the window is lost at the next start, or its record is readable by others (not 0600).
 * E6.  The owner's own save of an address he typed (approved by that act) is lost at the next start.
 * E7.  An approval whose record cannot be written is answered ok (POSIX): approved for this run, with nothing to hold it
 *      at the next; the owner's save of a new address likewise.
 * E8.  A removed endpoint's approval stays in the record: the same id and address written back by hand are approved
 *      after a restart.
 * E9.  A record that cannot be read (not JSON, a directory in its place) approves anything.
 * E10. The one-time ask of an earlier "no" (askEndpointNoAgain) misses an endpoint the file said approved but the
 *      record does not hold: sharing stays on, and the owner's approving it again would end his old "no" unasked.
 * E11. The disk reader the launches use (readAppSettingsFromDisk) honours an approval the record does not hold.
 * E12. An approval found only in the file at the first start is written into the record (a carry-over): it would make
 *      an agent's earlier edit the owner's own.
 */

assertThrowaway({ DATA_DIR, PRIVATE_DIR });

const handlers = new Map<string, (...args: unknown[]) => unknown>();
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn); } },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
}));
vi.mock('../../../electron/core/agent-manager', () => ({ agents: new Map() }));

const call = (channel: string, ...args: unknown[]) => {
  const fn = handlers.get(channel);
  if (!fn) throw new Error(`no handler for ${channel}`);
  return fn({}, ...args) as Record<string, unknown>;
};

const P1 = path.join(DATA_DIR, '..', 'projects', 'one');
const EP = 'ep-0a0e1f';
/** The owner's address, and the one an agent writes. */
const A = 'http://127.0.0.1:9/v1';
const B = 'http://127.0.0.1:7/v1';
const RECORD = path.join(PRIVATE_DIR, 'endpoint-approvals.json');
const ASKED = path.join(PRIVATE_DIR, 'traces-endpoint-no-asked.json');
const OFFER = { provider: 'qwen-code', model: 'open-coder-1', endpointId: EP, projectPath: P1 };

let memory: AppSettings;
let runtime: typeof import('../../../electron/services/traces-runtime');
let approvals: typeof import('../../../electron/services/endpoint-approvals');
let endpoints: typeof import('../../../electron/services/inference-endpoints');

/** The settings file as an agent can write it: the endpoint says it is approved, at A, unless `e` says otherwise. */
const writeFile = (e: Record<string, unknown> = {}) => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(APP_SETTINGS_FILE, JSON.stringify({
    inferenceEndpoints: [{ id: EP, name: 'Local', baseUrl: A, models: ['open-coder-1'], approved: true, approvedBaseUrl: A, extraHeaders: {}, approvedExtraHeaders: {}, ...e }],
    traces: { projects: [P1], pairs: [{ harness: 'qwen-code', models: '*' }], excludeClosedModels: false, uploadUrl: 'https://backoffice.example.com' },
  }));
};
/** An agent's edit of the file as it stands: the endpoint changed by `e`. */
const editFile = (e: Record<string, unknown>) => {
  const s = JSON.parse(fs.readFileSync(APP_SETTINGS_FILE, 'utf8')) as { inferenceEndpoints: Array<Record<string, unknown>> };
  s.inferenceEndpoints = s.inferenceEndpoints.map(x => (x.id === EP ? { ...x, ...e } : x));
  fs.writeFileSync(APP_SETTINGS_FILE, JSON.stringify(s));
};

/** A start of Tars: the settings read from the file as main reads them at boot, then the runtime and the window. */
const boot = async () => {
  handlers.clear();
  runtime.stopTracesRuntime();
  memory = approvals.approvalsAsHeld(JSON.parse(fs.readFileSync(APP_SETTINGS_FILE, 'utf8')) as AppSettings, { atBoot: true });
  runtime.configureTraces({ getSettings: () => memory, setSettings: (s) => { memory = s; }, writeSettings: () => {}, getAgent: () => undefined, emit: () => {} });
  const { registerTracesHandlers } = await import('../../../electron/handlers/traces-handlers');
  registerTracesHandlers({ getAppSettings: () => memory, setAppSettings: (s) => { memory = s; }, writeAppSettings: (s) => fs.writeFileSync(APP_SETTINGS_FILE, JSON.stringify(s)) });
};
const view = () => (call('endpoints:list') as unknown as Array<Record<string, unknown>>).find(v => v.id === EP)!;
const target = () => endpoints.endpointTarget(memory, EP);
const refused = { refused: { status: 403, type: 'endpoint_not_approved' } };
/** The owner approves, in the window, what it shows now. */
const approve = () => call('endpoints:approve', EP, { baseUrl: view().baseUrl, extraHeaders: view().extraHeaders });

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  runtime = await import('../../../electron/services/traces-runtime');
  approvals = await import('../../../electron/services/endpoint-approvals');
  endpoints = await import('../../../electron/services/inference-endpoints');
});

afterEach(() => {
  vi.restoreAllMocks();
  if (fs.existsSync(PRIVATE_DIR)) fs.chmodSync(PRIVATE_DIR, 0o700);
  runtime.stopTracesRuntime();
  for (const f of [RECORD, ASKED, runtime.TRACES_CONSENT_FILE, runtime.TRACES_INSTALL_FILE, APP_SETTINGS_FILE]) fs.rmSync(f, { recursive: true, force: true });
});

describe('an approval only the settings file holds is none', () => {
  it('E1, E12. written by hand, no record: refused at the proxy and the gate, waiting in the window, not carried over', async () => {
    writeFile();
    await boot();
    expect(target()).toMatchObject(refused);
    expect(call('traces:offer', OFFER)).toMatchObject({ offered: false, code: 'endpoint-not-approved' });
    expect(view()).toMatchObject({ approved: false });
    expect(view().approvedBaseUrl).toBeUndefined();
    expect(fs.existsSync(RECORD)).toBe(false);
  });

  it('E2, E3. an agent moves an endpoint the owner approved: refused, the owner\'s address kept, and his save of the hold approves nothing', async () => {
    writeFile();
    await boot();
    expect(approve()).toMatchObject({ ok: true });
    editFile({ baseUrl: B, approvedBaseUrl: B, approved: true });
    await boot();
    expect(target()).toMatchObject(refused);
    expect(view()).toMatchObject({ approved: false, baseUrl: B, approvedBaseUrl: A });
    const saved = call('endpoints:save', { id: EP, holdMaxSeconds: 20, shown: { baseUrl: B, extraHeaders: {} } });
    expect(saved).toMatchObject({ ok: true, endpoint: { approved: false, holdMaxSeconds: 20 } });
    expect(target()).toMatchObject(refused);
    expect(call('traces:offer', OFFER)).toMatchObject({ offered: false, code: 'endpoint-not-approved' });
  });

  it('E4. extra headers changed by hand on an approved endpoint: refused, the approved ones shown', async () => {
    writeFile();
    await boot();
    expect(approve()).toMatchObject({ ok: true });
    editFile({ extraHeaders: { 'X-Route': 'elsewhere' }, approvedExtraHeaders: { 'X-Route': 'elsewhere' }, approved: true });
    await boot();
    expect(target()).toMatchObject(refused);
    expect(view()).toMatchObject({ approved: false, extraHeaders: { 'X-Route': 'elsewhere' }, approvedExtraHeaders: {} });
  });

  it('E9. a record that cannot be read approves nothing: not JSON, or a directory in its place', async () => {
    writeFile();
    fs.mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(RECORD, `{"${EP}": {"baseUrl": "${A}", "extraHeaders"`);
    await boot();
    expect(target()).toMatchObject(refused);
    fs.rmSync(RECORD, { force: true });
    fs.mkdirSync(RECORD);
    await boot();
    expect(target()).toMatchObject(refused);
  });

  it('E11. the disk reader the launches use holds the file to the record too', async () => {
    writeFile();
    const { readAppSettingsFromDisk } = await import('../../../electron/providers/cli-provider');
    expect(readAppSettingsFromDisk().inferenceEndpoints?.[0]).toMatchObject({ approved: false });
    await boot();
    expect(approve()).toMatchObject({ ok: true });
    expect(readAppSettingsFromDisk().inferenceEndpoints?.[0]).toMatchObject({ approved: true, approvedBaseUrl: A });
  });
});

describe('the owner\'s approval is held, privately', () => {
  it('E5. approved in the window: held across a restart, at the proxy and the gate, in a record of its own (0600)', async () => {
    writeFile();
    await boot();
    expect(approve()).toMatchObject({ ok: true, endpoint: { approved: true } });
    expect(target()).toMatchObject({ baseUrl: A });
    if (hasPosixModes()) expect(fs.statSync(RECORD).mode & 0o777).toBe(0o600);
    await boot();
    expect(target()).toMatchObject({ baseUrl: A });
    expect(call('traces:offer', OFFER)).toMatchObject({ offered: true, code: 'traced' });
    expect(view()).toMatchObject({ approved: true, approvedBaseUrl: A });
  });

  it('E6. the owner\'s own save of an address he typed is held across a restart', async () => {
    writeFile();
    await boot();
    expect(approve()).toMatchObject({ ok: true });
    expect(call('endpoints:save', { id: EP, baseUrl: B, shown: { baseUrl: A, extraHeaders: {} } })).toMatchObject({ ok: true, endpoint: { approved: true } });
    await boot();
    expect(target()).toMatchObject({ baseUrl: B });
    expect(view()).toMatchObject({ approved: true, approvedBaseUrl: B });
  });

  it.skipIf(!hasPosixModes())('E7. a record that cannot be written: the approval is refused in main\'s words, nothing approved', async () => {
    writeFile();
    await boot();
    fs.mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
    fs.chmodSync(PRIVATE_DIR, 0o500);
    const r = approve();
    expect(r).toMatchObject({ ok: false });
    expect(String(r.error)).toMatch(/approval/i);
    expect(target()).toMatchObject(refused);
    expect(view()).toMatchObject({ approved: false });
    const typed = call('endpoints:save', { id: EP, baseUrl: B, shown: { baseUrl: A, extraHeaders: {} } });
    expect(typed).toMatchObject({ ok: false });
    expect(view()).toMatchObject({ baseUrl: A, approved: false });
  });

  it('E8. a removed endpoint takes its approval with it: written back by hand, it is not approved', async () => {
    writeFile();
    await boot();
    expect(approve()).toMatchObject({ ok: true });
    expect(call('endpoints:remove', EP)).toMatchObject({ ok: true });
    writeFile();
    await boot();
    expect(target()).toMatchObject(refused);
  });
});

describe('the one-time ask of an earlier "no"', () => {
  it('E10. counts an endpoint the file said approved, held by no record: sharing goes off once', async () => {
    writeFile({ allowTraces: false });
    await boot();
    expect(call('traces:giveUploadConsent')).toMatchObject({ ok: true });
    expect(typeof runtime.uploadConsentAt()).toBe('string');
    runtime.askEndpointNoAgain();
    expect(runtime.uploadConsentAt()).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(ASKED, 'utf8'))).toMatchObject({ sharingTurnedOff: true, endpoints: [EP] });
  });
});
