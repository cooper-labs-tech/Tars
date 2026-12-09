import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, settle, elements, ofType, textOf, type Mount } from './hook-runtime';
import { useElectronFS } from '../../src/hooks/useElectron';
import HomePage from '../../src/components/Home/HomePage';
import { InstantiateDialog } from '../../src/components/Templates/InstantiateDialog';
import { Button, Dropdown, ErrorState } from '../../src/components/ui';
import type { AgentStatus, AgentTemplate } from '../../src/types/electron';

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
 * A read of the projects that fails is not a machine with no project, the same bug #795 fixes for the agents (the
 * Audit's N3 on #795). When `fs.listProjects()` failed, useElectronFS wrote it to the console and kept its list
 * empty: Home, with no agent, said "no project yet" and "Add a project, then give it an orchestrator" to someone
 * whose projects were all there, and a template's project picker said "No projects yet".
 *
 * How it can fail, written before the change:
 * 1. the hook keeps nothing of a failed read, so no page can tell it from no project;
 * 2. a failed read leaves the hook loading, and Home blank for good;
 * 3. a read that succeeds after a failure keeps the failure, so Retry works and the page still says it failed;
 * 4. a read that fails after a good one empties the list, and the projects on screen vanish;
 * 5. a list read without a failure, empty, is taken for a failure;
 * 6. what main rejected with reaches the screen: Electron's "Error invoking remote method", a path, "[object
 *    Object]" (the Audit's M1 on #795: the page says Tars's own sentence, the raw error goes to the console);
 * 7. Home, with no agent, still says "no project yet" and offers Add a project when the projects could not be read;
 * 8. Home's error has no Retry, or its Retry does not ask main again, or what the new read brings never shows;
 * 9. Home shows the projects' error while it has agents to show (only the empty Home reads the projects' count);
 * 10. Home's true empty state, no agent, no project and nothing failed, is lost to the error;
 * 11. a template's project picker still says "No projects yet" when the projects could not be read;
 * 12. the picker loses its own words when nothing failed: "No projects yet: pick a folder" with none, "Select a
 *     project…" with some.
 *
 * The hook, Home and the dialog run on their real code under the hook runtime: what is served is the preload's
 * surface, `fs.listProjects()` answering as each test says, the way Electron's IPC rejects when main's handler throws.
 */

const TARS = '/Users/you/tars';
/** What `ipcRenderer.invoke` rejects with when main's handler throws, measured in Electron 44.10 (audit-795.md). */
const IPC_FAILURES = [
  new Error("Error invoking remote method 'fs:list-projects': Error: ENOENT: no such file or directory, open '/Users/you/.tars/projects.json'"),
  new Error("Error invoking remote method 'fs:list-projects': [object Object]"),
];
const RAW = ['Error invoking remote method', '[object Object]', '/Users/you/.tars', 'ENOENT'];

function agent(over: Partial<AgentStatus> = {}): AgentStatus {
  return {
    id: 'a1', name: 'Planner', status: 'idle', projectPath: TARS, skills: [], output: [],
    lastActivity: '2026-12-06T09:00:00.000Z', provider: 'claude', cliRunning: false, role: 'orchestrator', ...over,
  } as AgentStatus;
}

const TEMPLATE: AgentTemplate = {
  id: 't-1', builtin: false, displayName: 'Release notes writer', description: '', icon: '🤖', tags: [],
  character: 'robot', provider: 'claude', model: 'sonnet-5', permissionMode: 'normal', skills: [],
  createdAt: '2026-12-06T07:00:00.000Z', updatedAt: '2026-12-06T07:00:00.000Z',
} as AgentTemplate;

type Answer = { list: { path: string; name: string }[] } | { fails: unknown };

const g = globalThis as unknown as { window?: unknown };

/** Every string an element of the tree carries in its props, its children's text included: what the page says. */
function said(tree: unknown): string {
  return elements(tree).flatMap(el => Object.values(el.props).flatMap(v => {
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
    return [];
  })).join('\n');
}

describe('a read of the projects that fails', () => {
  /** What each read of the projects answers, in turn; the last answer repeats. */
  let answers: Answer[];
  let agents: AgentStatus[];
  let reads: number;

  beforeEach(() => {
    answers = [];
    agents = [];
    reads = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const noop = () => () => {};
    g.window = {
      // Home's clock.
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      electronAPI: {
        agent: {
          list: async () => agents,
          onOutput: noop, onError: noop, onStatus: noop, onTick: noop, onComplete: noop,
        },
        fs: {
          listProjects: async () => {
            const answer = answers[Math.min(reads, answers.length - 1)];
            reads += 1;
            if ('fails' in answer) throw answer.fails;
            return answer.list;
          },
        },
      },
    };
  });

  afterEach(() => {
    delete g.window;
    vi.restoreAllMocks();
  });

  describe('useElectronFS', () => {
    let hook: Mount<ReturnType<typeof useElectronFS>>;
    afterEach(() => hook.unmount());

    it('says it failed, and is done loading (1, 2)', async () => {
      answers = [{ fails: IPC_FAILURES[0] }];
      hook = mount(() => useElectronFS());
      await settle();
      expect(hook.result.isLoading).toBe(false);
      expect(hook.result.projects).toEqual([]);
      expect(hook.result.readFailed).toBe(true);
    });

    it('forgets the failure once a read succeeds (3)', async () => {
      answers = [{ fails: IPC_FAILURES[0] }, { list: [{ path: TARS, name: 'tars' }] }];
      hook = mount(() => useElectronFS());
      await settle();
      expect(hook.result.readFailed).toBe(true);
      await hook.result.refresh();
      await settle();
      expect(hook.result.readFailed).toBe(false);
      expect(hook.result.projects.map(p => p.path)).toEqual([TARS]);
    });

    it('keeps the projects it read when a later read fails (4)', async () => {
      answers = [{ list: [{ path: TARS, name: 'tars' }] }, { fails: IPC_FAILURES[1] }];
      hook = mount(() => useElectronFS());
      await settle();
      await hook.result.refresh();
      await settle();
      expect(hook.result.projects.map(p => p.path)).toEqual([TARS]);
      expect(hook.result.readFailed).toBe(true);
    });

    it('has no failure for an empty list read without one (5)', async () => {
      answers = [{ list: [] }];
      hook = mount(() => useElectronFS());
      await settle();
      expect(hook.result.projects).toEqual([]);
      expect(hook.result.readFailed).toBe(false);
    });
  });

  describe('Home', () => {
    let page: Mount<ReturnType<typeof HomePage>>;
    afterEach(() => page.unmount());

    const errorOf = () => ofType(page.result, ErrorState);
    const buttonsSaying = (text: string) => ofType(page.result, Button).filter(b => textOf(b.props.children as never).includes(text));

    for (const [i, failure] of IPC_FAILURES.entries()) {
      it(`with no agent, says the projects could not be read, in Tars's words, never that there is none (6, 7; failure ${i + 1})`, async () => {
        answers = [{ fails: failure }];
        page = mount(() => HomePage());
        await settle();
        expect(errorOf()).toHaveLength(1);
        expect(errorOf()[0].props.title).toBe('Tars could not read your projects');
        const text = said(page.result);
        for (const raw of RAW) expect(text, raw).not.toContain(raw);
        expect(text).not.toContain('no project yet');
        expect(ofType(page.result, 'h1')).toHaveLength(0);
        expect(buttonsSaying('Add a project')).toHaveLength(0);
      });
    }

    it('reads the projects again on Retry, and shows what that read brings (8)', async () => {
      answers = [{ fails: IPC_FAILURES[0] }, { list: [{ path: TARS, name: 'tars' }] }];
      page = mount(() => HomePage());
      await settle();
      const retry = errorOf()[0]?.props.onRetry as (() => unknown) | undefined;
      expect(typeof retry).toBe('function');
      const before = reads;
      await retry!();
      await settle();
      expect(reads).toBe(before + 1);
      expect(errorOf()).toHaveLength(0);
      // One project and no agent: Home's own empty state for that, which names the project's count right.
      expect(said(page.result)).toContain('Give a project an orchestrator');
      expect(said(page.result)).not.toContain('no project yet');
    });

    it('shows its agents when only the projects could not be read (9)', async () => {
      agents = [agent()];
      answers = [{ fails: IPC_FAILURES[0] }];
      page = mount(() => HomePage());
      await settle();
      expect(errorOf()).toHaveLength(0);
      expect(ofType(page.result, 'h1')).toHaveLength(1);
      expect(said(page.result)).not.toContain('No agent yet.');
    });

    it('keeps its empty state for no agent, no project and nothing failed (10)', async () => {
      answers = [{ list: [] }];
      page = mount(() => HomePage());
      await settle();
      expect(errorOf()).toHaveLength(0);
      expect(buttonsSaying('Add a project')).toHaveLength(1);
    });
  });

  describe("a template's project picker", () => {
    let dialog: Mount<ReturnType<typeof InstantiateDialog>>;
    afterEach(() => dialog.unmount());

    const placeholder = () => ofType(dialog.result, Dropdown)[0].props.placeholder as string;

    it('says the projects could not be read, never that there is none (11)', async () => {
      answers = [{ fails: IPC_FAILURES[0] }];
      dialog = mount(() => InstantiateDialog({ template: TEMPLATE, onClose: () => {} }));
      await settle();
      expect(placeholder()).not.toContain('No projects yet');
      expect(placeholder()).toContain('could not read your projects');
      for (const raw of RAW) expect(said(dialog.result), raw).not.toContain(raw);
    });

    it('keeps its own words when nothing failed (12)', async () => {
      answers = [{ list: [] }];
      dialog = mount(() => InstantiateDialog({ template: TEMPLATE, onClose: () => {} }));
      await settle();
      expect(placeholder()).toBe('No projects yet: pick a folder');
      dialog.unmount();
      answers = [{ list: [{ path: TARS, name: 'tars' }] }];
      dialog = mount(() => InstantiateDialog({ template: TEMPLATE, onClose: () => {} }));
      await settle();
      expect(placeholder()).toBe('Select a project…');
    });
  });
});
