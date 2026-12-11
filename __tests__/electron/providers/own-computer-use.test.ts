import { describe, it, expect } from 'vitest';
import { posixWords } from '../../../electron/platform/posix-words';
import { roleToolFlags } from '../../../electron/providers/cli-provider';

/**
 * Claude Code's own computer use, kept off for every agent Tars starts (F10.1 of the computer-use security plan,
 * guard G10; measured on 11/12 on claude 2.1.345: its built-in `computer-use` MCP server is turned on account-wide
 * once a user allows it in all projects, recorded in ~/.claude.json, which every agent can write). An agent of Tars
 * that had it would see and drive the user's whole screen with none of Tars's guards: no session, no consent, no
 * journal, no Stop. Tars's own computer use, when it comes, goes through Tars; the CLI's own never does.
 *
 * How it fails, written before the code (2026-12-11):
 * 1. A worker's claude starts with `computer-use` allowed: no `mcp__computer-use` in its --disallowed-tools.
 * 2. An orchestrator's claude starts with it allowed.
 * 3. The deny is a second --disallowed-tools flag beside the role's own, whose merging by the CLI is not measured:
 *    one --disallowed-tools per line, holding the role's tools and this one.
 * 4. The role's own denials are lost or changed by it (an orchestrator's editing tools, a worker's two peer tools).
 * 5. One of the providers that run the claude binary builds a line without it.
 * 6. It is written as a tool of the server rather than the server (`mcp__computer-use__<tool>`): a tool added by a
 *    later version would pass. The server-level rule `mcp__computer-use` removes all of them.
 * 7. Split or altered on its way to claude (the shell on macOS and Linux, posix-words on Windows).
 */

const DENY = 'mcp__computer-use';

function disallowed(line: string): string[][] {
  const words = posixWords(line);
  const lists: string[][] = [];
  words.forEach((w, i) => {
    if (w !== '--disallowed-tools') return;
    const list: string[] = [];
    for (let j = i + 1; j < words.length && !words[j].startsWith('-'); j++) list.push(words[j]);
    lists.push(list);
  });
  return lists;
}

describe("Claude Code's own computer use, denied to every agent", () => {
  for (const [role, orchestratorMode] of [['a worker', false], ['an orchestrator', true]] as const) {
    it(`1, 2, 3, 6, 7. ${role}: one --disallowed-tools, holding the server-level deny`, () => {
      const lists = disallowed(`'claude'${roleToolFlags(orchestratorMode)}`);
      expect(lists, `${role}: one --disallowed-tools per line`).toHaveLength(1);
      expect(lists[0], `${role} starts with Claude Code's computer use allowed`).toContain(DENY);
      expect(lists[0].filter(t => t.startsWith(`${DENY}__`)), 'a per-tool rule instead of the server').toEqual([]);
    });
  }

  it("4. the role's own denials stay as they were", () => {
    const worker = disallowed(`'claude'${roleToolFlags(false)}`)[0];
    expect(worker).toEqual(expect.arrayContaining(['SendMessage', 'ListAgents']));
    const orchestrator = disallowed(`'claude'${roleToolFlags(true)}`)[0];
    expect(orchestrator).toEqual(expect.arrayContaining(['Edit', 'Write', 'NotebookEdit', 'Task', 'Workflow', 'Grep', 'Glob', 'LSP', 'WebFetch', 'WebSearch']));
    expect(orchestrator, 'an orchestrator given a worker\'s denials').not.toContain('SendMessage');
    expect(worker, 'a worker given an orchestrator\'s denials').not.toContain('Edit');
  });

  it('5. every provider that runs the claude binary carries it, for both roles', async () => {
    const { getAllProviders } = await import('../../../electron/providers');
    const providers = getAllProviders().filter(p => p.binaryName === 'claude');
    expect(providers.length).toBeGreaterThanOrEqual(14);
    for (const provider of providers) {
      for (const orchestratorMode of [false, true]) {
        const line = provider.buildInteractiveCommand({ binaryPath: 'claude', prompt: 'Fix the build', permissionMode: 'bypass', orchestratorMode });
        const lists = disallowed(line);
        expect(lists, `${provider.id}: one --disallowed-tools`).toHaveLength(1);
        expect(lists[0], `${provider.id} (${orchestratorMode ? 'orchestrator' : 'worker'}) leaves Claude Code's computer use on`).toContain(DENY);
      }
    }
  });
});
