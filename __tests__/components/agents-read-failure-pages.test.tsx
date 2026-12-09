import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, settle, elements, ofType, textOf, type Mount } from './hook-runtime';
import AgentsPage from '../../src/app/agents/page';
import ProjectPage from '../../src/app/project/page';
import { NewChatRecord } from '../../src/components/NewShell/NewChatRecord';
import { Button, ErrorState, PageHeader } from '../../src/components/ui';
import { knownFleetIds } from '../../src/lib/fleet-ids';
import type { AgentStatus } from '../../src/types/electron';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hook-runtime')).hooks,
}));

/**
 * The other pages that read the agents, after the Audit's gate on #795 (reports/audit-795.md): a failed read with
 * nothing read is said, in Tars's words, wherever a page would claim an empty fleet. Home's own cases are in
 * agents-read-failure.test.tsx; the Workspace's condition is held by the E2E spec (its page mounts 63 hooks, dnd-kit
 * and portals, out of reach of the hook runtime).
 *
 * How it can fail, written before the change:
 * 1. Agents says "No agents yet" and Create your first agent when the read failed (the Audit's N1, R6);
 * 2. Agents shows the error while it has agents read earlier (R6's other side);
 * 3. a project's page says "No project yet" when the read failed (N1);
 * 4. a project's page shows the error while it has agents to show;
 * 5. New chat marks every project "no orchestrator" and turns Create off when the read failed (S2);
 * 6. New chat shows the error while it has agents read earlier, or when nothing failed;
 * 7. Hermes' fleet is an empty set after a failed first read, so every approval card says its agent left the fleet
 *    and offers only dismiss (M2): it must be unknown (null) until a read brings agents or succeeds;
 * 8. the fleet is unknown when it is known: read and empty, or agents read before a later failure;
 * 9. Retry gives no sign it ran (N2): the button stays the same while the read is out, and a second click asks
 *    again; or it stays pending after the read has answered, failed or not;
 * 10. any of these pages shows a detail under the error, the place where the raw IPC error was shown (M1).
 */

const TARS_PATH = vi.hoisted(() => '/Users/you/tars');
const fleet = vi.hoisted(() => ({
  agents: [] as AgentStatus[],
  readFailed: false,
  refreshes: 0,
}));

vi.mock('../../src/hooks/useElectron', () => ({
  useElectronAgents: () => ({
    agents: fleet.agents,
    isLoading: false,
    readFailed: fleet.readFailed,
    refresh: async () => { fleet.refreshes += 1; },
    isElectron: true,
    createAgent: async () => ({ id: 'new' }),
    updateAgent: async () => {},
    startAgent: async () => {},
    stopAgent: async () => {},
    removeAgent: async () => {},
  }),
  useElectronFS: () => ({ projects: [], readFailed: false, openFolderDialog: async () => null, refresh: async () => {} }),
  useElectronSkills: () => ({ installedSkills: [], refresh: () => {} }),
  isElectron: () => true,
}));
vi.mock('../../src/hooks/useElectronTemplates', () => ({ useElectronTemplates: () => ({ create: async () => ({ success: true }) }) }));
vi.mock('../../src/hooks/useClaude', () => ({ useClaude: () => ({ data: null }) }));
vi.mock('../../src/hooks/useSuperAgent', () => ({ useSuperAgent: () => ({ superAgent: null }) }));
vi.mock('../../src/hooks/useChats', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/hooks/useChats')>()),
  useChats: () => ({ chats: [{ id: 'c1', projectPath: TARS_PATH, title: 'Release', number: 1 }], at: () => null }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => ({ get: () => null }) }));
// Dialogs the Agents page mounts closed. The terminal one loads xterm, which needs a DOM.
vi.mock('../../src/components/NewChatModal', () => ({ default: () => null }));
vi.mock('../../src/components/AgentWorld/AgentTerminalDialog', () => ({ default: () => null }));
vi.mock('../../src/components/Templates/TemplatesManagerDialog', () => ({ TemplatesManagerDialog: () => null }));


function agent(over: Partial<AgentStatus> = {}): AgentStatus {
  return {
    id: 'a1', name: 'Planner', status: 'idle', projectPath: TARS_PATH, skills: [], output: [],
    lastActivity: '2026-12-06T09:00:00.000Z', provider: 'claude', cliRunning: false, role: 'orchestrator', ...over,
  } as AgentStatus;
}

/** Every string an element of the tree carries in its props, its children's text included: what the page says. */
function said(tree: unknown): string {
  return elements(tree).flatMap(el => Object.values(el.props).flatMap(v => {
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
    return [];
  })).join('\n');
}

const TITLE = 'Tars could not read your agents';

beforeEach(() => {
  fleet.agents = [];
  fleet.readFailed = false;
  fleet.refreshes = 0;
  vi.stubGlobal('window', {});
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a failed read of the agents, on the pages that read them', () => {
  let page: Mount<unknown>;
  afterEach(() => page?.unmount());

  const errors = () => ofType(page.result, ErrorState);
  const expectTheError = async () => {
    expect(errors()).toHaveLength(1);
    expect(errors()[0].props.title).toBe(TITLE);
    expect(errors()[0].props.detail ?? null, 'no detail: the raw error was shown there (10)').toBeNull();
    const before = fleet.refreshes;
    await (errors()[0].props.onRetry as () => Promise<void>)();
    expect(fleet.refreshes).toBe(before + 1);
  };

  it('Agents says it could not read them, not that there is none (1, 10)', async () => {
    fleet.readFailed = true;
    page = mount(() => AgentsPage());
    await expectTheError();
    expect(said(page.result)).not.toContain('No agents yet');
    expect(said(page.result)).not.toContain('Create your first agent');
  });

  it('Agents shows the agents it read earlier (2)', () => {
    fleet.readFailed = true;
    fleet.agents = [agent()];
    page = mount(() => AgentsPage());
    expect(errors()).toHaveLength(0);
  });

  /** The project page's body: its default export is a Suspense around it, which the hook runtime does not enter. */
  const projectPage = () => {
    const inner = elements(ProjectPage()).find(el => (el.type as { name?: string }).name === 'ProjectPageInner')!;
    return mount(() => (inner.type as (p: unknown) => unknown)(inner.props));
  };

  it('a project\'s page says it could not read them, not "No project yet" (3, 10)', async () => {
    fleet.readFailed = true;
    page = projectPage();
    await expectTheError();
    expect(ofType(page.result, PageHeader)).toHaveLength(0);
    expect(said(page.result)).not.toContain('No project yet');
  });

  it('a project\'s page shows its agents when only a later read failed (4)', () => {
    fleet.readFailed = true;
    fleet.agents = [agent()];
    page = projectPage();
    expect(errors()).toHaveLength(0);
  });

  it('New chat says it could not read them, never "no orchestrator" with Create off (5, 10)', async () => {
    fleet.readFailed = true;
    page = mount(() => NewChatRecord({ initialProject: TARS_PATH }));
    await expectTheError();
    expect(said(page.result)).not.toContain('no orchestrator');
    expect(ofType(page.result, Button).filter(b => textOf(b.props.children as never).includes('Create chat'))).toHaveLength(0);
  });

  it('New chat keeps its record with agents read earlier, and when nothing failed (6)', () => {
    fleet.readFailed = true;
    fleet.agents = [agent()];
    page = mount(() => NewChatRecord({ initialProject: TARS_PATH }));
    expect(errors()).toHaveLength(0);
    const create = () => ofType(page.result, Button).find(b => textOf(b.props.children as never).includes('Create chat'));
    expect(create()?.props.disabled).toBe(false);
    page.unmount();
    fleet.readFailed = false;
    fleet.agents = [];
    page = mount(() => NewChatRecord({ initialProject: TARS_PATH }));
    expect(errors()).toHaveLength(0);
    expect(create()).toBeDefined();
  });
});

describe("Hermes' fleet (knownFleetIds)", () => {
  it('is unknown while loading, and after a failed read that brought nothing (7)', () => {
    expect(knownFleetIds([], true, false)).toBeNull();
    expect(knownFleetIds([], false, true)).toBeNull();
  });

  it('is known once read, empty included, and keeps the agents read before a later failure (8)', () => {
    expect(knownFleetIds([], false, false)).toEqual(new Set());
    expect(knownFleetIds([agent()], false, true)).toEqual(new Set(['a1']));
    expect(knownFleetIds([agent(), agent({ id: 'a2' })], false, false)).toEqual(new Set(['a1', 'a2']));
  });
});

describe("Retry's pending state (ErrorState)", () => {
  let state: Mount<ReturnType<typeof ErrorState>>;
  afterEach(() => state.unmount());

  it('says it is retrying, and takes no second click, until the read answers (9)', async () => {
    let answer: (() => void) | undefined;
    let asks = 0;
    const onRetry = () => { asks += 1; return new Promise<void>(resolve => { answer = resolve; }); };
    state = mount(() => ErrorState({ title: TITLE, onRetry }));
    const button = () => ofType(state.result, Button)[0];
    expect(textOf(button().props.children as never)).toBe('Retry');
    expect(button().props.disabled).toBeFalsy();
    (button().props.onClick as () => void)();
    await settle();
    expect(textOf(button().props.children as never)).toBe('Retrying…');
    expect(button().props.disabled).toBe(true);
    (button().props.onClick as () => void)();
    expect(asks).toBe(1);
    answer!();
    await settle();
    expect(textOf(button().props.children as never)).toBe('Retry');
    expect(button().props.disabled).toBeFalsy();
  });

  it('is done pending when the read fails again (9)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onRetry = () => Promise.reject(new Error("Error invoking remote method 'agent:list': [object Object]"));
    state = mount(() => ErrorState({ title: TITLE, onRetry }));
    (ofType(state.result, Button)[0].props.onClick as () => void)();
    await settle();
    expect(textOf(ofType(state.result, Button)[0].props.children as never)).toBe('Retry');
  });
});
