/**
 * The kanban providers Tars knows, and the one in use.
 *
 * Today Hermes's board is the only one, as it has been since the local board moved to it (06/10): the Kanban page, the
 * agents' 8 tools and the error triage all use it. Each provider of the owner's list (01/12: Linear, GitHub Projects,
 * GitLab, Jira, Plane, Trello) is added here by its own PR, with how it is connected and chosen.
 */

import { hermesProvider } from './hermes-provider';
import type { KanbanProvider, KanbanProviderId, KanbanProviderState } from './provider';

const hermes = hermesProvider();

/** The provider the page and the agents' tools use. */
export function kanbanProvider(): KanbanProvider {
  return hermes;
}

/** Every provider, with whether it can be used now: what the provider list shows (Use, or Connect). */
export function kanbanProviders(): Array<{ id: KanbanProviderId; name: string; inUse: boolean } & KanbanProviderState> {
  const inUse = kanbanProvider().id;
  return [hermes].map(p => ({ id: p.id, name: p.name, inUse: p.id === inUse, ...p.status() }));
}
