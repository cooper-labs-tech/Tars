/**
 * How the Logs search reads a query, on the window's side. The main process
 * searches (`matcher` in electron/services/log-search.ts): a query of the
 * shape /…/, with the flags g, i, m, s or u, is a regex, and when RegExp
 * refuses it the same query is searched as plain text. The page says so,
 * rather than letting "nothing matched" read as an answer (board 19, gap 3).
 * The shape below is the search's own; change both together.
 */
const REGEX_SHAPE = /^\/(.*)\/([gimsu]*)$/;

/** Whether this query has the regex shape but is not a valid regex, so it was searched as text. */
export function searchedAsText(query: string): boolean {
  const shape = query.match(REGEX_SHAPE);
  if (!shape) return false;
  try {
    new RegExp(shape[1], shape[2].replace('g', ''));
    return false;
  } catch {
    return true;
  }
}
