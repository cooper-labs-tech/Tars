// First: the home's guard, before anything loads electron/constants (throwaway-home.ts).
import '../../setup/throwaway-home';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import type { AgentStatus, AppSettings } from '../../../electron/types';
import { DATA_DIR, PRIVATE_DIR } from '../../../electron/constants';
import { assertThrowaway } from '../../setup/throwaway-dirs';
import { hasPosixModes } from '../../setup/platform-limits';

/**
 * Traces: one switch (the owner's decision of 01/12). The window keeps a single share switch, on or off; the detailed
 * notice, the preview, the separate training switch and the endpoints' header switches go. Training follows the share
 * switch, on by default: turning sharing off withdraws it, for the sessions already sent too. The session and install
 * headers follow it, for the endpoints whose traces the owner allowed.
 *
 * How it fails, written before the code:
 * S1. A channel the window no longer has still answers: `traces:training`, `traces:setTraining`,
 *     `traces:uploadNotice` or `traces:preview`.
 * S2. Turning sharing on (`traces:giveUploadConsent`) leaves training off: the install's value is not yes, or a session
 *     opened while sharing is on is not trainable.
 * S3. Turning sharing off (`traces:stopSharing`) leaves training on: the install's value stays yes, or the no is not
 *     owed to the back-office (which would go on using what was sent); a session running at the off stays trainable;
 *     a session opened after it is trainable.
 * S4. A session opened while sharing is off reads trainable once sharing is turned back on, or at its opening
 *     (training is on by default, sharing is not).
 * S5. Turning sharing off is taken for a deletion: a deletion owed, a moment before which nothing is sent again, or
 *     the install forgotten, so the no can no longer reach the back-office. Or it keeps sharing on: the consent's file
 *     or the settings still say it.
 * S6. Turning it off when it is off already owes the back-office something new.
 * S7. The session headers go to an endpoint while sharing is off; or they do not go to an approved endpoint while
 *     sharing is on; or the install header goes without them, or with no install registered.
 * S8. An endpoint's own settings still decide: a save naming `sendSessionHeaders`, `sendInstallHeader` or
 *     `allowTraces` keeps them, or the view still shows them; or settings that still say them send the headers while
 *     sharing is off, or keep them from an approved endpoint while sharing is on.
 * S9. Training's no could not be written, and the upload state does not say so (the training switch's view said it).
 * Added before their code (the owner's ruling of 01/12 on allowTraces: the owner's approval of an endpoint turns its
 * traces on; an earlier "no" is asked again, once):
 * S10. At the start, sharing on and an approved endpoint whose stored allowTraces is false: sharing stays on, so what
 *      that endpoint serves would leave under an old "no". It must go off, as the switch turns it off (training's no
 *      owed, nothing deleted), and the ask be recorded in the private folder.
 * S11. Sharing on with no such "no" (allowTraces true or absent, or false only on an endpoint not approved): sharing
 *      goes off.
 * S12. The ask runs twice: after it, the owner turns sharing on again, and the next start turns it off again.
 * S13. Sharing off with a "no": anything changes (training's no owed for nothing).
 * S14. The record of the ask cannot be written: sharing stays on (it must go off all the same; the next start asks
 *      again, which costs a question, never a leak).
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
const EP = 'ep-0a0b0e';
const BASE = 'http://127.0.0.1:9/v1';
const AGENT = 'agent-s';
const TRAINING_FILE = path.join(PRIVATE_DIR, 'traces-training.json');
const ALLOWED_FILE = path.join(PRIVATE_DIR, 'traces-training-allowed.json');
let memory: AppSettings;
let runtime: typeof import('../../../electron/services/traces-runtime');

/** Sharing off: an address set, no consent given. */
const settings = (): AppSettings => ({
  inferenceEndpoints: [{ id: EP, name: 'Local', baseUrl: BASE, allowTraces: true, approved: true, approvedBaseUrl: BASE, models: ['open-coder-1'] }],
  traces: { projects: [P1], pairs: [{ harness: 'qwen-code', models: '*' }], excludeClosedModels: false, uploadUrl: 'https://backoffice.example.com' },
}) as unknown as AppSettings;

const consentOf = (traceId: string) => runtime.traceStore().session(traceId)?.session.consent;
const seen = new Set<string>();
/** The session a terminal just opened: the one trace of the store not seen before. */
const opened = (): string => {
  runtime.openEndpointSession(AGENT);
  const fresh = runtime.traceStore().list({}).sessions.map(s => s.traceId).filter(t => !seen.has(t));
  if (fresh.length !== 1) throw new Error(`expected one new session, found ${fresh.length}`);
  seen.add(fresh[0]);
  return fresh[0];
};
const on = () => expect(call('traces:giveUploadConsent')).toMatchObject({ ok: true });
const off = () => call('traces:stopSharing');

beforeEach(async () => {
  handlers.clear();
  memory = settings();
  fs.rmSync(TRAINING_FILE, { recursive: true, force: true });
  fs.rmSync(ALLOWED_FILE, { force: true });
  runtime = await import('../../../electron/services/traces-runtime');
  fs.rmSync(runtime.TRACES_CONSENT_FILE, { force: true });
  fs.rmSync(runtime.TRACES_INSTALL_FILE, { force: true });
  const getAgent = (id: string) => (id === AGENT ? ({ id, name: 'S', traces: true, projectPath: P1, provider: 'qwen-code', model: 'open-coder-1', endpointId: EP } as unknown as AgentStatus) : undefined);
  runtime.configureTraces({ getSettings: () => memory, setSettings: (s) => { memory = s; }, writeSettings: () => {}, getAgent, emit: () => {} });
  const { registerTracesHandlers } = await import('../../../electron/handlers/traces-handlers');
  registerTracesHandlers({ getAppSettings: () => memory, setAppSettings: (s) => { memory = s; }, writeAppSettings: () => {} });
  seen.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  runtime.stopTracesRuntime();
  fs.rmSync(runtime.TRACES_CONSENT_FILE, { force: true });
  fs.rmSync(runtime.TRACES_INSTALL_FILE, { force: true });
  fs.rmSync(TRAINING_FILE, { recursive: true, force: true });
  fs.rmSync(ALLOWED_FILE, { force: true });
  fs.rmSync(path.dirname(runtime.TRACES_DB_FILE), { recursive: true, force: true });
});

describe('the window has one switch', () => {
  it('S1. the notice, the preview and the training switch have no channel', () => {
    for (const gone of ['traces:training', 'traces:setTraining', 'traces:uploadNotice', 'traces:preview']) {
      expect(handlers.has(gone), gone).toBe(false);
    }
    // The switch itself: on, and off.
    expect(handlers.has('traces:giveUploadConsent')).toBe(true);
    expect(handlers.has('traces:stopSharing')).toBe(true);
  });
});

describe('training follows the switch', () => {
  it('S2. sharing on: the install says yes, and a session opened now is trainable', () => {
    on();
    expect(runtime.readTraining().value).toBe(true);
    expect(consentOf(opened())).toEqual({ training: true });
  });

  it('S3. sharing off: the install\'s no is owed, the session running is no for good, and so is the next one', () => {
    on();
    const running = opened();
    expect(consentOf(running)).toEqual({ training: true });
    expect(off()).toMatchObject({ ok: true });
    expect(runtime.readTraining()).toEqual({ value: false, owed: true });
    expect(consentOf(running)).toEqual({ training: false });
    expect(consentOf(opened())).toEqual({ training: false });
    // On again: the yes is owed, a new session is trainable, the one turned off stays no.
    on();
    expect(runtime.readTraining()).toEqual({ value: true, owed: true });
    expect(consentOf(opened())).toEqual({ training: true });
    expect(consentOf(running)).toEqual({ training: false });
  });

  it('S4. a session opened while sharing was off is no, and stays no once it is on', () => {
    const before = opened();
    expect(consentOf(before)).toEqual({ training: false });
    on();
    expect(consentOf(before)).toEqual({ training: false });
  });

  it('S5. off is a withdrawal, not a deletion: nothing owed but the no, the install kept, sharing off on disk', () => {
    on();
    fs.writeFileSync(runtime.TRACES_INSTALL_FILE, JSON.stringify({ url: 'https://backoffice.example.com', installId: 'in_1', token: 't' }));
    off();
    const t = runtime.traceSettingsOf(memory);
    expect(t.uploadConsentAt).toBeUndefined();
    expect(t.uploadDeletedAt).toBeUndefined();
    expect(t.uploadDeletionOwed).toBeUndefined();
    expect(fs.existsSync(runtime.TRACES_CONSENT_FILE) && fs.readFileSync(runtime.TRACES_CONSENT_FILE, 'utf8') !== '').toBe(false);
    expect(runtime.uploadConsentAt()).toBeUndefined();
    expect(fs.existsSync(runtime.TRACES_INSTALL_FILE)).toBe(true);
  });

  it('S6. off when it is off already owes nothing new', () => {
    expect(off()).toMatchObject({ ok: true });
    expect(runtime.readTraining().owed).toBe(false);
  });

  it.skipIf(!hasPosixModes())('S9. a no that could not be written is in the upload state', () => {
    on();
    // The training file there, and its folder read-only: the off's write fails (a file that cannot be read would
    // read as off already, and leave nothing to write).
    fs.mkdirSync(PRIVATE_DIR, { recursive: true });
    fs.writeFileSync(TRAINING_FILE, JSON.stringify({ training: true, owed: false }), { mode: 0o600 });
    fs.chmodSync(PRIVATE_DIR, 0o500);
    try {
      off();
      expect(runtime.readTraining().value).toBe(false);
      expect(call('traces:uploadState').trainingNote).toMatch(/could not save/i);
    } finally {
      fs.chmodSync(PRIVATE_DIR, 0o700);
    }
  });
});

describe('the endpoint headers follow the switch', () => {
  const target = async (over: Record<string, unknown>, installId: string | null, sharing: boolean) => {
    const { endpointTarget } = await import('../../../electron/services/inference-endpoints');
    const s = { inferenceEndpoints: [{ id: EP, name: 'Local', baseUrl: BASE, approved: true, approvedBaseUrl: BASE, models: [], ...over }] } as unknown as AppSettings;
    return endpointTarget(s, EP, installId, sharing) as { sendSessionHeaders?: boolean; installId?: string };
  };

  it('S7. an approved endpoint: the headers while sharing is on, the install\'s with them once registered; none while off', async () => {
    expect(await target({}, null, true)).toMatchObject({ sendSessionHeaders: true });
    expect((await target({}, null, true)).installId).toBeUndefined();
    expect(await target({}, 'in_1', true)).toMatchObject({ sendSessionHeaders: true, installId: 'in_1' });
    for (const id of [null, 'in_1']) {
      const t = await target({}, id, false);
      expect(t.sendSessionHeaders, String(id)).toBeFalsy();
      expect(t.installId, String(id)).toBeUndefined();
    }
  });

  it('S8. an endpoint\'s old settings decide nothing', async () => {
    const old = { allowTraces: true, sendSessionHeaders: true, sendInstallHeader: true };
    expect((await target(old, 'in_1', false)).sendSessionHeaders, 'sharing off').toBeFalsy();
    for (const no of [{ allowTraces: false }, { sendSessionHeaders: false, sendInstallHeader: false }]) {
      expect(await target(no, 'in_1', true), JSON.stringify(no)).toMatchObject({ sendSessionHeaders: true, installId: 'in_1' });
    }
  });

  it('S8. a save naming the old settings keeps none, and the view shows none', () => {
    const r = call('endpoints:save', { id: EP, name: 'Local', baseUrl: BASE, allowTraces: false, sendSessionHeaders: true, sendInstallHeader: true, shown: { baseUrl: BASE, extraHeaders: {} } });
    expect(r).toMatchObject({ ok: true });
    const kept = (memory.inferenceEndpoints ?? []).find(e => e.id === EP) as unknown as Record<string, unknown>;
    for (const field of ['allowTraces', 'sendSessionHeaders', 'sendInstallHeader']) {
      expect(kept[field], `${field} kept`).toBeUndefined();
      expect(r.endpoint as Record<string, unknown>, `${field} in the view`).not.toHaveProperty(field);
    }
  });
});

describe('an endpoint\'s earlier "no" is asked again, once (the owner\'s ruling of 01/12)', () => {
  const ASKED = path.join(PRIVATE_DIR, 'traces-endpoint-no-asked.json');
  /** Two endpoints: EP approved, and another approved or not, with the stored allowTraces given. */
  const withEndpoints = (endpoints: Array<Record<string, unknown>>) => {
    memory = { ...memory, inferenceEndpoints: endpoints } as unknown as AppSettings;
  };
  const approved = (id: string, allowTraces?: boolean) => ({ id, name: id, baseUrl: BASE, approved: true, approvedBaseUrl: BASE, models: ['open-coder-1'], ...(allowTraces === undefined ? {} : { allowTraces }) });
  const unapproved = (id: string, allowTraces?: boolean) => ({ ...approved(id, allowTraces), approved: false, approvedBaseUrl: undefined });
  beforeEach(() => { fs.rmSync(ASKED, { force: true }); });
  afterEach(() => { fs.rmSync(ASKED, { force: true }); });

  it('S10. sharing on and an approved endpoint\'s stored no: sharing goes off as the switch does, and the ask is recorded', () => {
    on();
    withEndpoints([approved(EP, true), approved('ep-0b0b0b', false)]);
    fs.writeFileSync(runtime.TRACES_INSTALL_FILE, JSON.stringify({ url: 'https://backoffice.example.com', installId: 'in_1', token: 't' }));
    runtime.askEndpointNoAgain();
    expect(runtime.uploadConsentAt(), 'sharing').toBeUndefined();
    expect(runtime.traceSettingsOf(memory).uploadConsentAt).toBeUndefined();
    expect(runtime.traceSettingsOf(memory).uploadDeletedAt, 'nothing deleted').toBeUndefined();
    expect(fs.existsSync(runtime.TRACES_INSTALL_FILE), 'the install kept').toBe(true);
    expect(runtime.readTraining(), "training's no owed").toEqual({ value: false, owed: true });
    expect(JSON.parse(fs.readFileSync(ASKED, 'utf8'))).toMatchObject({ sharingTurnedOff: true, endpoints: ['ep-0b0b0b'] });
  });

  it('S10. it runs at the start, after the consent is read', async () => {
    on();
    withEndpoints([approved(EP, false)]);
    runtime.stopTracesRuntime();
    const getAgent = () => undefined;
    runtime.startTracesRuntime({ getSettings: () => memory, setSettings: (s) => { memory = s; }, writeSettings: () => {}, getAgent, emit: () => {} });
    expect(runtime.uploadConsentAt()).toBeUndefined();
    expect(fs.existsSync(ASKED)).toBe(true);
  });

  it('S11. sharing on with no stored no on an approved endpoint: untouched, and the ask recorded', () => {
    on();
    withEndpoints([approved(EP, true), approved('ep-0c0c0c'), unapproved('ep-0d0d0d', false)]);
    runtime.askEndpointNoAgain();
    expect(typeof runtime.uploadConsentAt()).toBe('string');
    expect(runtime.readTraining()).toEqual({ value: true, owed: false });
    expect(JSON.parse(fs.readFileSync(ASKED, 'utf8'))).toMatchObject({ sharingTurnedOff: false });
  });

  it('S12. once: sharing turned on again after the ask stays on at the next start', () => {
    on();
    withEndpoints([approved(EP, false)]);
    runtime.askEndpointNoAgain();
    expect(runtime.uploadConsentAt()).toBeUndefined();
    on();
    runtime.askEndpointNoAgain();
    expect(typeof runtime.uploadConsentAt(), 'the owner\'s new yes').toBe('string');
  });

  it('S13. sharing off with a stored no: untouched', () => {
    withEndpoints([approved(EP, false)]);
    const before = structuredClone(memory);
    runtime.askEndpointNoAgain();
    expect(memory).toEqual(before);
    expect(runtime.readTraining()).toEqual({ value: true, owed: false });
    expect(JSON.parse(fs.readFileSync(ASKED, 'utf8'))).toMatchObject({ sharingTurnedOff: false });
  });

  it.skipIf(!hasPosixModes())('S14. a record that cannot be written: sharing goes off all the same', () => {
    on();
    withEndpoints([approved(EP, false)]);
    fs.chmodSync(PRIVATE_DIR, 0o500);
    try {
      runtime.askEndpointNoAgain();
      expect(runtime.uploadConsentAt()).toBeUndefined();
      expect(fs.existsSync(ASKED)).toBe(false);
    } finally {
      fs.chmodSync(PRIVATE_DIR, 0o700);
    }
  });
});
