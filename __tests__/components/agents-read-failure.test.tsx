import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, settle, elements, ofType, textOf, type Mount } from './hook-runtime';
import { useElectronAgents } from '../../src/hooks/useElectron';
import HomePage from '../../src/components/Home/HomePage';
import { Button, ErrorState } from '../../src/components/ui';
import type { AgentStatus } from '../../src/types/electron';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hook-runtime')).hooks,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
// The terminal in front loads xterm, which needs a DOM. No agent here is at work, so none is in front.
vi.mock('../../src/components/AgentWorld/useAgentDialogTerminal', () => ({
  useAgentDialogTerminal: () => ({ terminalRef: { current: null } }),
}));

/**
 * A read of the agents that fails is not an empty fleet (board 3 of the design review, `3-accueil.html`, "Les
 * états de la page"). When `agent.list()` failed, useElectronAgents wrote it to the console and kept its list empty,
 * so Home said "No agent yet. Add a project, then give it an orchestrator" to someone whose projects and agents were
 * all there, and invited them to make them again.
 *
 * How it can fail, written before the change:
 * 1. the hook keeps nothing of a failed read, so no page can tell it from a fleet with no agent;
 * 2. a rejection that is not an Error (a string, a plain object) is not taken for a failure;
 * 3. a failed read leaves the hook loading, and the page blank for good;
 * 4. a read that succeeds after a failure keeps the failure, so Retry works and the page still says it failed;
 * 5. a read that fails after a good one empties the list, and the agents on screen vanish;
 * 6. a list read without a failure, empty, is taken for a failure;
 * 7. Home still says "No agent yet" and offers Add a project when the read failed;
 * 8. Home's error has no Retry, or its Retry does not ask main again, or what the new read brings never shows;
 * 9. Home's true empty state, no agent and nothing failed, is lost to the error;
 * 10. agents Home read earlier are replaced by the error when a later read fails;
 * 11. what main rejected with reaches the screen: Electron's "Error invoking remote method", a path, a TypeError,
 *     "[object Object]" (the Audit's M1 on #795, measured in Electron 44.10). The page says Tars's own sentence, and
 *     the raw error goes to the console only.
 *
 * Added after the Audit's gate on #795 (reports/audit-795.md): 11, and failure 2 rewritten. The hook keeps a flag,
 * readFailed, where it kept the message, so no page can show it.
 *
 * The hook and Home run on their real code, under the hook runtime: what is served is the preload's surface,
 * `agent.list()` answering as each test says, and the projects.
 */

const TARS = '/Users/you/tars';
/** What `ipcRenderer.invoke` rejects with when main's handler throws, measured in Electron 44.10 (audit-795.md). */
const IPC_FAILURES = [
  new Error("Error invoking remote method 'agent:list': Error: ENOENT: no such file or directory, open '/Users/you/.tars/agents.json'"),
  new Error("Error invoking remote method 'agent:list': TypeError: Cannot read properties of undefined (reading 'ptyId')"),
  new Error("Error invoking remote method 'agent:list': [object Object]"),
];
const RAW = ['Error invoking remote method', '[object Object]', '/Users/you/.tars', 'ENOENT', 'TypeError'];

/** Every string an element of the tree carries in its props, its children's text included: what the page says. */
function said(tree: unknown): string {
  return elements(tree).flatMap(el => Object.values(el.props).flatMap(v => {
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
    return [];
  })).join('\n');
}

function agent(over: Partial<AgentStatus> = {}): AgentStatus {
  return {
    id: 'a1', name: 'Planner', status: 'idle', projectPath: TARS, skills: [], output: [],
    lastActivity: '2026-12-06T09:00:00.000Z', provider: 'claude', cliRunning: false, role: 'orchestrator', ...over,
  } as AgentStatus;
}

type Answer = { list: AgentStatus[] } | { fails: unknown };

const g = globalThis as unknown as { window?: unknown };

describe('a read of the agents that fails', () => {
  /** What each read answers, in turn; the last answer repeats. */
  let answers: Answer[];
  let projects: { path: string; name: string }[];
  let reads: number;
  let complete: (() => void) | undefined;

  beforeEach(() => {
    answers = [];
    projects = [{ path: TARS, name: 'tars' }];
    reads = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const noop = () => () => {};
    g.window = {
      // Home's clock (the Audit's S1 on #795: without them, Home throws on mount).
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      electronAPI: {
        agent: {
          list: async () => {
            const answer = answers[Math.min(reads, answers.length - 1)];
            reads += 1;
            if ('fails' in answer) throw answer.fails;
            return answer.list;
          },
          onOutput: noop, onError: noop, onStatus: noop, onTick: noop,
          onComplete: (cb: () => void) => { complete = cb; return () => { complete = undefined; }; },
        },
        fs: { listProjects: async () => projects },
      },
    };
  });

  afterEach(() => {
    delete g.window;
    vi.restoreAllMocks();
  });

  describe('useElectronAgents', () => {
    let hook: Mount<ReturnType<typeof useElectronAgents>>;
    afterEach(() => hook.unmount());

    it('says it failed, and is done loading (1, 3)', async () => {
      answers = [{ fails: IPC_FAILURES[0] }];
      hook = mount(() => useElectronAgents());
      await settle();
      expect(hook.result.isLoading).toBe(false);
      expect(hook.result.agents).toEqual([]);
      expect(hook.result.readFailed).toBe(true);
    });

    it('takes a rejection that is not an Error for a failure too (2)', async () => {
      answers = [{ fails: 'disk I/O error' }];
      hook = mount(() => useElectronAgents());
      await settle();
      expect(hook.result.readFailed, 'a string').toBe(true);
      hook.unmount();
      answers = [{ fails: { code: 5 } }];
      hook = mount(() => useElectronAgents());
      await settle();
      expect(hook.result.readFailed, 'a plain object').toBe(true);
    });

    it('forgets the failure once a read succeeds (4)', async () => {
      answers = [{ fails: IPC_FAILURES[1] }, { list: [agent()] }];
      hook = mount(() => useElectronAgents());
      await settle();
      expect(hook.result.readFailed).toBe(true);
      await hook.result.refresh();
      await settle();
      expect(hook.result.readFailed).toBe(false);
      expect(hook.result.agents.map(a => a.id)).toEqual(['a1']);
    });

    it('keeps the agents it read when a later read fails (5)', async () => {
      answers = [{ list: [agent()] }, { fails: IPC_FAILURES[2] }];
      hook = mount(() => useElectronAgents());
      await settle();
      await hook.result.refresh();
      await settle();
      expect(hook.result.agents.map(a => a.id)).toEqual(['a1']);
      expect(hook.result.readFailed).toBe(true);
    });

    it('has no error for an empty list read without one (6)', async () => {
      answers = [{ list: [] }];
      hook = mount(() => useElectronAgents());
      await settle();
      expect(hook.result.agents).toEqual([]);
      expect(hook.result.readFailed).toBe(false);
    });
  });

  describe('Home', () => {
    let page: Mount<ReturnType<typeof HomePage>>;
    afterEach(() => page.unmount());

    const errorOf = () => ofType(page.result, ErrorState);
    const buttonsSaying = (text: string) => ofType(page.result, Button).filter(b => textOf(b.props.children as never).includes(text));
    const listed = () => elements(page.result)
      .flatMap(el => (Array.isArray(el.props.agents) ? (el.props.agents as AgentStatus[]) : []))
      .map(a => a.id);

    for (const [i, failure] of IPC_FAILURES.entries()) {
      it(`says the agents could not be read, in Tars's words, never that there is none (7, 11; failure ${i + 1})`, async () => {
        answers = [{ fails: failure }];
        page = mount(() => HomePage());
        await settle();
        expect(errorOf()).toHaveLength(1);
        expect(errorOf()[0].props.title).toBe('Tars could not read your agents');
        const text = said(page.result);
        for (const raw of RAW) expect(text, raw).not.toContain(raw);
        expect(ofType(page.result, 'h1')).toHaveLength(0);
        expect(buttonsSaying('Add a project')).toHaveLength(0);
      });
    }

    it('reads again on Retry, and shows what that read brings (8)', async () => {
      answers = [{ fails: IPC_FAILURES[0] }, { list: [agent()] }];
      page = mount(() => HomePage());
      await settle();
      const retry = errorOf()[0]?.props.onRetry as (() => unknown) | undefined;
      expect(typeof retry).toBe('function');
      const before = reads;
      await retry!();
      await settle();
      expect(reads).toBe(before + 1);
      expect(errorOf()).toHaveLength(0);
      expect(listed()).toEqual(['a1']);
    });

    it('keeps its empty state for a fleet with no agent and nothing failed (9)', async () => {
      answers = [{ list: [] }];
      projects = [];
      page = mount(() => HomePage());
      await settle();
      expect(errorOf()).toHaveLength(0);
      expect(buttonsSaying('Add a project')).toHaveLength(1);
    });

    it('keeps the agents it read when a later read fails (10)', async () => {
      answers = [{ list: [agent()] }, { fails: IPC_FAILURES[0] }];
      page = mount(() => HomePage());
      await settle();
      expect(listed()).toEqual(['a1']);
      complete!();
      await settle();
      expect(reads).toBe(2);
      expect(errorOf()).toHaveLength(0);
      expect(listed()).toEqual(['a1']);
    });
  });
});
