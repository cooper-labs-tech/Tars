import { describe, expect, it } from 'vitest';
import { searchedAsText } from '@/lib/log-query';

/**
 * `searchedAsText(query)`: whether the Logs search, given this query, meant a
 * regex and searched it as plain text instead (board 19, gap 3). The main
 * process decides how a query is searched (`matcher` in
 * electron/services/log-search.ts): a query of the shape /…/ with the flags
 * g, i, m, s or u is a regex; when the browser's RegExp refuses it, the same
 * query is searched as text, and the page says so.
 *
 * How it can fail, written before the code:
 * 1. a plain query (no slashes, or one slash) is said to be a bad regex;
 * 2. a regex the search does run (`/TypeError.*undefined/`, with `i`, or with
 *    `g`, which the search drops) is said to be a bad one;
 * 3. a regex-shaped query the RegExp refuses (`/[/`, `/(a/`, a repeated
 *    flag) is not said to be searched as text;
 * 4. it throws instead of answering, for the query that made RegExp throw;
 * 5. it disagrees with the search on where the shape ends: `/a/x` (a flag
 *    the search does not know) and ` /[/` (a leading space) are not of the
 *    shape, so the search reads them as text on purpose, and nothing is said;
 * 6. the empty query, or `//`, which the search runs as an empty regex.
 */

describe('searchedAsText', () => {
  it('1: a plain query is not a regex at all', () => {
    expect(searchedAsText('ECONNREFUSED')).toBe(false);
    expect(searchedAsText('src/app/page.tsx')).toBe(false);
    expect(searchedAsText('/usr/local')).toBe(false);
  });

  it('2: a regex the search runs is not searched as text', () => {
    expect(searchedAsText('/TypeError.*undefined/')).toBe(false);
    expect(searchedAsText('/econn\\w+/i')).toBe(false);
    expect(searchedAsText('/a|b/g')).toBe(false);
    expect(searchedAsText('/^❯ /mu')).toBe(false);
  });

  it('3, 4: a regex-shaped query RegExp refuses is searched as text, said without throwing', () => {
    expect(searchedAsText('/[/')).toBe(true);
    expect(searchedAsText('/(a/')).toBe(true);
    expect(searchedAsText('/a/ii')).toBe(true);
    expect(searchedAsText('/*/')).toBe(true);
  });

  it('5: outside the shape, the search reads text on purpose', () => {
    expect(searchedAsText('/a/x')).toBe(false);
    expect(searchedAsText(' /[/')).toBe(false);
    expect(searchedAsText('/[/ ')).toBe(false);
  });

  it('6: the empty query and the empty regex', () => {
    expect(searchedAsText('')).toBe(false);
    expect(searchedAsText('//')).toBe(false);
  });
});
