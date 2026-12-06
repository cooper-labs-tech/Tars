import { getProviderDef } from '@/lib/providers';
import { flat } from '@/lib/stop-line';

/** The folder main reads for `claude` is Claude Code's (~/.claude/projects), not the model's. */
const FOLDER_OWNERS: Record<string, string> = { claude: 'Claude Code' };

const owner = (id: string) => FOLDER_OWNERS[id] ?? getProviderDef(id)?.label ?? id;

/**
 * Brain's line for the CLIs whose memory folder main could not read (`memory:list-projects`'s `unreadable`): the
 * others' projects are listed, theirs are missing, and the line says so. Null when every folder was read. Each CLI
 * is named once, in main's order, by the word a reader knows; an id not known yet reads as itself, on one line.
 */
export function unreadableLine(ids: readonly string[] | undefined): string | null {
  const names = [...new Set((ids ?? []).map(id => flat(id)).filter(Boolean))].map(owner);
  if (!names.length) return null;
  if (names.length === 1) return `Tars could not read ${names[0]}'s memory folder, so its projects' memory is not listed.`;
  const list = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `Tars could not read the memory folders of ${list}, so their projects' memory is not listed.`;
}
