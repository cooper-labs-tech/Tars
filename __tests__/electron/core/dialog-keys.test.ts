import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IPty } from 'node-pty';

/**
 * The witness of an owner's answer (BAC-625, 2.0.8; services/owner-answers.ts): keys the window typed into an agent's
 * terminal while its CLI showed a dialog. core/pty-manager.ts tells one listener of them, and of nothing else.
 *
 * How it can fail, written before the code:
 * K1. A key typed while no dialog shows is told as a dialog key (a prompt typed into the field opens a window).
 * K2. A message Tars types itself (writeProgrammaticInput) is told as a key of the window's: Tars would witness itself.
 * K3. A dialog key is not told, or told for another terminal's agent, or without the key itself.
 * K4. A listener that throws stops the key from reaching the dialog.
 * K5. A terminal with no known owner is told under some other agent's id.
 * And from QA's gate of #884 (its own E2E red on a fast Linux VM), written before the fix:
 * K6. The listener hears the key only after it is written to the terminal: the CLI can take the answer and write it
 *     into its transcript before the witness notes where the transcript ended, and the answer is lost with no word.
 *     The witness must hear the key before the CLI can.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

import {
  onDialogKeys, rememberTerminalOwner, resetTerminalInput, setDialogProbe, writeHumanInput, writeProgrammaticInput,
} from '../../../electron/core/pty-manager';

function makeTerminal() {
  const written: string[] = [];
  const pty = { write: (data: string) => { written.push(data); } } as unknown as IPty;
  return { pty, written };
}

describe('the dialog keys pty-manager tells of', () => {
  let dialogFor: Set<string>;
  let told: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    dialogFor = new Set();
    told = [];
    setDialogProbe(agentId => dialogFor.has(agentId));
    onDialogKeys((agentId, data) => told.push(`${agentId} ${JSON.stringify(data)}`));
  });

  afterEach(() => {
    setDialogProbe(null);
    onDialogKeys(null);
    vi.useRealTimers();
  });

  it('K3: a key typed while the dialog shows is told, under that terminal\'s agent, and reaches the dialog', () => {
    const a = makeTerminal();
    const b = makeTerminal();
    rememberTerminalOwner(a.pty, 'lead-a');
    rememberTerminalOwner(b.pty, 'lead-b');
    dialogFor.add('lead-a');
    writeHumanInput(a.pty, '\x1b[B');
    writeHumanInput(a.pty, '\r');
    expect(told).toEqual(['lead-a "\\u001b[B"', 'lead-a "\\r"']);
    expect(a.written.join('')).toBe('\x1b[B\r');
    resetTerminalInput(a.pty);
    resetTerminalInput(b.pty);
  });

  it('K1: a key typed while no dialog shows is not told', () => {
    const a = makeTerminal();
    rememberTerminalOwner(a.pty, 'lead-a');
    writeHumanInput(a.pty, 'merge it');
    writeHumanInput(a.pty, '\r');
    expect(told).toEqual([]);
    resetTerminalInput(a.pty);
  });

  it('K2: what Tars types itself is never told, dialog or not', async () => {
    const a = makeTerminal();
    rememberTerminalOwner(a.pty, 'lead-a');
    dialogFor.add('lead-a');
    writeProgrammaticInput(a.pty, 'Message from Tars: hello');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told).toEqual([]);
    resetTerminalInput(a.pty);
  });

  it('K4: a listener that throws leaves the key on its way to the dialog', () => {
    onDialogKeys(() => { throw new Error('boom'); });
    const a = makeTerminal();
    rememberTerminalOwner(a.pty, 'lead-a');
    dialogFor.add('lead-a');
    expect(() => writeHumanInput(a.pty, '\r')).not.toThrow();
    expect(a.written).toEqual(['\r']);
    resetTerminalInput(a.pty);
  });

  it('K5: a terminal nobody owns tells nothing', () => {
    setDialogProbe(() => true);
    const a = makeTerminal();
    writeHumanInput(a.pty, '\r');
    expect(told).toEqual([]);
    resetTerminalInput(a.pty);
  });

  it('K6: the listener hears the key before it is written to the terminal', () => {
    const a = makeTerminal();
    rememberTerminalOwner(a.pty, 'lead-a');
    dialogFor.add('lead-a');
    const writtenWhenTold: number[] = [];
    onDialogKeys(() => writtenWhenTold.push(a.written.length));
    writeHumanInput(a.pty, '\r');
    expect(writtenWhenTold).toEqual([0]);
    expect(a.written).toEqual(['\r']);
    resetTerminalInput(a.pty);
  });
});
