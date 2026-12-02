import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for Linear's GraphQL API (https://api.linear.app/graphql), for the Linear kanban provider's tests. It
 * answers the named operations the provider sends (by `operationName`), with the shapes of Linear's public schema
 * (packages/sdk/src/schema.graphql, read 01/12), keeps teams, workflow states, labels, issues and comments in memory,
 * and checks the bearer token. Not a GraphQL engine: an operation it does not know is answered with an error.
 */

export interface FakeIssue {
  id: string; identifier: string; title: string; description: string | null; priority: number;
  teamId: string; stateId: string; assigneeName: string | null; labelIds: string[]; updatedAt: string;
  archived: boolean; comments: Array<{ body: string; user: string | null; createdAt: string }>;
}

export class FakeLinear {
  token = 'lin_oauth_TEST';
  teams = [{ id: 'team-1', name: 'Platform', key: 'PLA' }, { id: 'team-2', name: 'Web', key: 'WEB' }];
  states = [
    { id: 'st-triage', name: 'Triage', type: 'triage', position: 0, teamId: 'team-1' },
    { id: 'st-backlog', name: 'Backlog', type: 'backlog', position: 1, teamId: 'team-1' },
    { id: 'st-todo', name: 'Todo', type: 'unstarted', position: 2, teamId: 'team-1' },
    { id: 'st-doing', name: 'In Progress', type: 'started', position: 3, teamId: 'team-1' },
    { id: 'st-done', name: 'Done', type: 'completed', position: 4, teamId: 'team-1' },
    { id: 'st-cancel', name: 'Canceled', type: 'canceled', position: 5, teamId: 'team-1' },
  ];
  labels: Array<{ id: string; name: string; teamId: string | null }> = [];
  issues = new Map<string, FakeIssue>();
  /** Every operation received, by name, with its variables. */
  calls: Array<{ op: string; variables: Record<string, unknown> }> = [];
  rateLimited = false;
  private seq = 0;
  private clock = Date.parse('2026-12-01T10:00:00Z');
  private server: http.Server | null = null;
  url = '';

  private tick(): string { this.clock += 1000; return new Date(this.clock).toISOString(); }

  seedIssue(p: Partial<FakeIssue> & { title: string }): FakeIssue {
    const n = ++this.seq;
    const issue: FakeIssue = {
      id: `iss-${n}`, identifier: `PLA-${n}`, description: null, priority: 0, teamId: 'team-1', stateId: 'st-backlog',
      assigneeName: null, labelIds: [], updatedAt: this.tick(), archived: false, comments: [], ...p,
    };
    this.issues.set(issue.id, issue);
    return issue;
  }

  labelNamed(name: string): { id: string; name: string } {
    let l = this.labels.find(x => x.name === name);
    if (!l) { l = { id: `lab-${++this.seq}`, name, teamId: null }; this.labels.push(l); }
    return l;
  }

  private issueOut(i: FakeIssue, withComments = false) {
    const state = this.states.find(s => s.id === i.stateId)!;
    return {
      id: i.id, identifier: i.identifier, title: i.title, description: i.description, priority: i.priority,
      url: `https://linear.app/x/issue/${i.identifier}`, updatedAt: i.updatedAt,
      team: { id: i.teamId }, state: { id: state.id, name: state.name, type: state.type },
      assignee: i.assigneeName ? { name: i.assigneeName } : null,
      labels: { nodes: i.labelIds.map(id => this.labels.find(l => l.id === id)!).map(l => ({ id: l.id, name: l.name })) },
      ...(withComments ? { comments: { nodes: i.comments.map(c => ({ body: c.body, createdAt: c.createdAt, user: c.user ? { name: c.user } : null })) } } : {}),
    };
  }

  private answer(op: string, v: Record<string, unknown>): unknown {
    const issue = (id: unknown) => { const i = this.issues.get(String(id)); if (!i || i.archived) throw new Error('Entity not found: Issue'); return i; };
    switch (op) {
      case 'TarsTeams': return { teams: { nodes: this.teams } };
      case 'TarsStates': return { team: { states: { nodes: this.states.filter(s => s.teamId === v.teamId).map(s => ({ id: s.id, name: s.name, type: s.type, position: s.position })) } } };
      case 'TarsIssues': {
        const all = [...this.issues.values()].filter(i => !i.archived && i.teamId === v.teamId && (!v.since || i.updatedAt > String(v.since)));
        return { issues: { nodes: all.map(i => this.issueOut(i)), pageInfo: { hasNextPage: false, endCursor: null } } };
      }
      case 'TarsIssue': return { issue: this.issueOut(issue(v.id), true) };
      case 'TarsCreateIssue': {
        const input = v.input as Record<string, unknown>;
        const i = this.seedIssue({ title: String(input.title), description: (input.description as string) ?? null, teamId: String(input.teamId), stateId: String(input.stateId ?? 'st-backlog'), priority: Number(input.priority ?? 0) });
        return { issueCreate: { success: true, issue: this.issueOut(i) } };
      }
      case 'TarsUpdateIssue': {
        const i = issue(v.id);
        const input = v.input as Record<string, unknown>;
        if ('stateId' in input) i.stateId = String(input.stateId);
        if ('assigneeId' in input) i.assigneeName = input.assigneeId ? String(input.assigneeId) : null;
        i.updatedAt = this.tick();
        return { issueUpdate: { success: true, issue: this.issueOut(i) } };
      }
      case 'TarsFindLabel': return { issueLabels: { nodes: this.labels.filter(l => l.name === v.name).map(l => ({ id: l.id, name: l.name })) } };
      case 'TarsCreateLabel': {
        const input = v.input as { name: string };
        const l = this.labelNamed(input.name);
        return { issueLabelCreate: { success: true, issueLabel: { id: l.id, name: l.name } } };
      }
      case 'TarsAddLabel': {
        const i = issue(v.id);
        if (!i.labelIds.includes(String(v.labelId))) i.labelIds.push(String(v.labelId));
        i.updatedAt = this.tick();
        return { issueAddLabel: { success: true, issue: this.issueOut(i) } };
      }
      case 'TarsRemoveLabel': {
        const i = issue(v.id);
        i.labelIds = i.labelIds.filter(x => x !== v.labelId);
        i.updatedAt = this.tick();
        return { issueRemoveLabel: { success: true, issue: this.issueOut(i) } };
      }
      case 'TarsComment': {
        const input = v.input as { issueId: string; body: string };
        const i = issue(input.issueId);
        i.comments.push({ body: input.body, user: 'Tars', createdAt: this.tick() });
        i.updatedAt = this.tick();
        return { commentCreate: { success: true } };
      }
      case 'TarsArchive': { issue(v.id).archived = true; return { issueArchive: { success: true } }; }
      default: throw new Error(`fake Linear does not know ${op}`);
    }
  }

  async start(): Promise<string> {
    this.server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', c => raw += c);
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.headers.authorization !== `Bearer ${this.token}`) {
          res.writeHead(401).end(JSON.stringify({ errors: [{ message: 'Authentication required, not authenticated', extensions: { code: 'AUTHENTICATION_ERROR' } }] }));
          return;
        }
        if (this.rateLimited) {
          res.writeHead(400, { 'retry-after': '30' }).end(JSON.stringify({ errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }));
          return;
        }
        const body = JSON.parse(raw) as { operationName: string; variables?: Record<string, unknown> };
        this.calls.push({ op: body.operationName, variables: body.variables ?? {} });
        // The answer is made before anything is written, so an operation that fails is answered once.
        let payload: string;
        try {
          payload = JSON.stringify({ data: this.answer(body.operationName, body.variables ?? {}) });
        } catch (err) {
          payload = JSON.stringify({ data: null, errors: [{ message: (err as Error).message }] });
        }
        res.writeHead(200).end(payload);
      });
    });
    await new Promise<void>(r => this.server!.listen(0, '127.0.0.1', () => r()));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/graphql`;
    return this.url;
  }

  stop(): Promise<void> {
    // Kept-alive connections would hold close() open: they are ended with it.
    return new Promise(r => {
      if (!this.server) { r(); return; }
      this.server.close(() => r());
      this.server.closeAllConnections();
    });
  }
}
