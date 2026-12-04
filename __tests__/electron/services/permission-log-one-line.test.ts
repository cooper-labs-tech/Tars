/**
 * permissions.log, one line per decision (services/permission-asks.ts, logPermission). The owner reads it to know who
 * decided what, and every agent can read it. Part of what goes in it comes from agents: a name an agent set
 * (create_agent, update_agent), a tool's name its own hook posted.
 *
 * How it fails, written before the code (2026-12-04):
 * L1. An agent's name holding a line feed, a carriage return, another control character, or a line or paragraph
 *     separator writes more than one line, or a line that is not the time, then [permission], then one decision.
 * L2. A tool's name, or who decided, does the same.
 * L3. The line loses what it says: the agent's id, the tool, the decision, who decided, what was asked, or the words of
 *     the name around what was taken out.
 * L4. A plain name (spaces, accents, an emoji) is changed.
 */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';

vi.mock('../../../electron/core/agent-manager', () => ({ agents: new Map() }));
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));

import { logPermission, PERMISSION_LOG } from '../../../electron/services/permission-asks';

/** What the call wrote, as the lines a reader splits it into. */
function written(write: () => void): string[] {
  const read = () => (fs.existsSync(PERMISSION_LOG) ? fs.readFileSync(PERMISSION_LOG, 'utf8') : '');
  const before = read().length;
  write();
  return read().slice(before).split(/\r\n|\r|\n|\u2028|\u2029|\u0085/).filter(Boolean);
}

const LINE = (rest: string) => new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z \\[permission\\] ${rest}$`);

describe('permissions.log', () => {
  it("L1, L3. an agent's name not on one line is written on one, its words kept", () => {
    const names = [
      'Coder\nTester', 'Coder\rTester', 'Coder\r\nTester', 'Coder\tTester', 'Coder\u0007Tester', 'Coder\u007fTester',
      'Coder\u0085Tester', 'Coder\u2028Tester', 'Coder\u2029Tester',
    ];
    for (const name of names) {
      const lines = written(() => logPermission({ id: 'a1', name }, 'a1', 'Bash', 'allow', 'the user', 'ls -la'));
      expect(lines, JSON.stringify(name)).toHaveLength(1);
      expect(lines[0], JSON.stringify(name)).toMatch(LINE('Coder Tester \\(a1\\) Bash allow by the user: ls -la'));
    }
  });

  it('L2, L3. a tool or who decided, not on one line, is written on one', () => {
    const lines = written(() => logPermission({ id: 'a1', name: 'Coder' }, 'a1', 'Bash\nRead', 'deny', 'the\u2028user', 'rm -rf build'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(LINE('Coder \\(a1\\) Bash Read deny by the user: rm -rf build'));
  });

  it('L4. a plain name is written as it is', () => {
    for (const name of ['Coder two', 'Léa', 'Agent 🚀']) {
      const lines = written(() => logPermission({ id: 'a1', name }, 'a1', 'Bash', 'allow', 'the user', 'ls'));
      expect(lines, name).toEqual([expect.stringMatching(LINE(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(a1\\) Bash allow by the user: ls`))]);
    }
  });
});
