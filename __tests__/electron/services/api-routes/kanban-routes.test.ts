import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../electron/core/agent-manager', () => ({
  agents: new Map(),
  saveAgents: vi.fn(),
}));

vi.mock('../../../../electron/utils/kanban-generate', () => ({
  generateTaskFromPrompt: vi.fn(async (prompt: string) => ({
    title: `Generated: ${prompt}`,
    description: 'Auto-generated',
  })),
}));

import { registerKanbanRoutes } from '../../../../electron/services/api-routes/kanban-routes';
import { agents } from '../../../../electron/core/agent-manager';
import { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';
import { AppSettings } from '../../../../electron/types';

function makeRouteApp(): RouteApp {
  const app: RouteApp = {
    routes: [],
    add(method, pattern, handler) { this.routes.push({ method, pattern, handler }); },
    get(pattern, handler) { this.add('GET', pattern, handler); },
    post(pattern, handler) { this.add('POST', pattern, handler); },
    put(pattern, handler) { this.add('PUT', pattern, handler); },
    delete(pattern, handler) { this.add('DELETE', pattern, handler); },
  };
  return app;
}

let ctx: RouteContext;

beforeEach(() => {
  agents.clear();

  ctx = {
    mainWindow: { isDestroyed: () => false, webContents: { send: vi.fn() } } as any,
    appSettings: {} as AppSettings,
    getTelegramBot: () => null,
    getSlackApp: () => null,
    slackResponseChannel: null,
    slackResponseThreadTs: null,
    handleStatusChangeNotificationCallback: vi.fn(),
    sendNotificationCallback: vi.fn(),
    initAgentPtyCallback: vi.fn(),
    agentStatusEmitter: {} as any,
  };
});

describe('kanban-routes', () => {
  function getHandler(app: RouteApp, pattern: string) {
    return app.routes.find(r => r.pattern === pattern)!.handler;
  }

  describe('POST /api/kanban/generate', () => {
    it('generates task from prompt', async () => {
      const app = makeRouteApp();
      registerKanbanRoutes(app, ctx);
      const handler = getHandler(app, '/api/kanban/generate');

      const sendJson = vi.fn();
      await handler({ body: { prompt: 'Fix bug', availableProjects: [] }, params: {} } as RouteRequest, sendJson, ctx);

      expect(sendJson).toHaveBeenCalledWith(expect.objectContaining({
        success: true,
        task: expect.objectContaining({ title: 'Generated: Fix bug' }),
      }));
    });

    it('returns 400 when prompt missing', async () => {
      const app = makeRouteApp();
      registerKanbanRoutes(app, ctx);
      const handler = getHandler(app, '/api/kanban/generate');

      const sendJson = vi.fn();
      await handler({ body: {}, params: {} } as RouteRequest, sendJson, ctx);
      expect(sendJson).toHaveBeenCalledWith({ error: 'prompt is required' }, 400);
    });
  });

  /**
   * A load window's agent (the Audit's M2 on #691 at 21bccb635, written before the code): a card claimed for it is
   * handed to it (handOff, then performDispatch), which started it outside its window, the project's memory in its
   * prompt and no push block, or typed into its running session. The claim is refused (load_agent, 403) before the
   * board is asked anything.
   */
  describe('POST /api/kanban/tasks/:id/claim for a load window\'s agent', () => {
    it('is refused, and the board is never asked', async () => {
      const project = '/test/project';
      agents.set('lead', { id: 'lead', name: 'Lead', role: 'orchestrator', status: 'running', projectPath: project, skills: [], output: [] } as never);
      agents.set('load1', { id: 'load1', name: 'Load 1', role: 'worker', status: 'idle', provider: 'codex', projectPath: project, skills: [], output: [], load: true } as never);
      const app = makeRouteApp();
      registerKanbanRoutes(app, ctx);
      const route = app.routes.find(r => r.method === 'POST' && typeof r.pattern !== 'string' && r.pattern.test('/api/kanban/tasks/t-1/claim'))!;
      const sendJson = vi.fn();
      await route.handler({
        method: 'POST', pathname: '/api/kanban/tasks/t-1/claim', body: { agent_id: 'load1' }, params: { id: 't-1' },
        callerAgentId: 'lead', url: new URL('http://localhost/api/kanban/tasks/t-1/claim'), raw: {} as never, res: {} as never,
      } as unknown as RouteRequest, sendJson, ctx);
      expect(sendJson).toHaveBeenCalledTimes(1);
      expect(sendJson).toHaveBeenCalledWith(expect.objectContaining({ code: 'load_agent' }), 403);
    });
  });
});
