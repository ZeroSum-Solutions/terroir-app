import type { ToolScope } from "./context";
import type { CatalogCandidates, CatalogEntryRow, CatalogReadPort } from "./ports";

/**
 * The database candidate search of migration 0173, restated in TypeScript so
 * its superset property is tested in CI without a database. Each function is
 * the SQL function of the same name in `catalog_search_internal`; the live
 * suite checks that both give the same keys for sure names. Lengths count
 * code points, as `length()` does in the database.
 */

const chars = (text: string) => Array.from(text);

/** `name_words`: decompose, drop the accents U+0300-U+036F, lower case, split digits from letters, split at the rest. */
export function nameWords(name: string): string[] {
  const text = name.normalize("NFKD").replace(/[\u0300-\u036f]/gu, "").toLowerCase()
    .replace(/([0-9])([a-z])/g, "$1 $2").replace(/([a-z])([0-9])/g, "$1 $2");
  return [...new Set(text.split(/[^a-z0-9]+/).filter((word) => word !== ""))].sort();
}

/** `name_sure`: long-assigned Latin text that decomposes to ASCII and accents on letters, with at least one word. */
export function nameSure(name: string): boolean {
  const decomposed = name.normalize("NFKD");
  return !/[^\u0001-\u024f\u0300-\u036f\u1e00-\u1eff\uff01-\uff5e]/u.test(name)
    && !/[^\u0001-\u007f\u0300-\u036f]/u.test(decomposed)
    && !/(^|[^A-Za-z\u0300-\u036f])[\u0300-\u036f]/u.test(decomposed)
    && nameWords(name).length > 0;
}

/** `deletions`: the word and every text made from it by deleting up to `most` (0, 1 or 2) characters. */
export function deletions(word: string, most: number): string[] {
  const all = chars(word);
  const found = new Set([word]);
  for (let i = 0; i < all.length && most >= 1; i += 1) {
    found.add([...all.slice(0, i), ...all.slice(i + 1)].join(""));
    for (let j = i + 1; j < all.length && most >= 2; j += 1) {
      found.add([...all.slice(0, i), ...all.slice(i + 1, j), ...all.slice(j + 1)].join(""));
    }
  }
  return [...found].sort();
}

const isDigits = (word: string) => /^[0-9]+$/.test(word);

/** `word_keys`: the keys of one name word. */
export function wordKeys(word: string): string[] {
  const length = chars(word).length;
  if (isDigits(word) || length < 3) return [`w:${word}`];
  const starts = Array.from({ length: length - 2 }, (_, index) => `p:${chars(word).slice(0, index + 3).join("")}`);
  if (length > 15) return [...starts, `L:${length}`];
  return [...starts, ...deletions(word, length <= 5 ? 1 : 2).map((variant) => `d:${variant}`)];
}

/** `name_keys`: the keys of every word of a name, once each. */
export function nameKeys(name: string): string[] {
  return [...new Set(nameWords(name).flatMap(wordKeys))].sort();
}

/** `query_keys`: the keys of query words (`searchWords` output), once each. */
export function queryKeys(words: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const word of words) {
    const length = chars(word).length;
    if (isDigits(word) || length < 3) {
      keys.add(`w:${word}`);
      continue;
    }
    keys.add(`p:${word}`);
    const slip = length < 4 ? 0 : length < 8 ? 1 : 2;
    if (slip === 0) continue;
    if (length <= 15 + slip) for (const variant of deletions(word, slip)) keys.add(`d:${variant}`);
    for (let n = Math.max(16, length - slip); n <= length + slip; n += 1) keys.add(`L:${n}`);
  }
  return [...keys].sort();
}

/** The candidate filter of `pilot_agent_catalog_candidates`: a name that is not sure, or one sharing a key with the query. */
export function candidateRows(rows: readonly CatalogEntryRow[], words: readonly string[]): CatalogEntryRow[] {
  const wanted = new Set(queryKeys(words));
  const known = new Map<string, boolean>();
  const hit = (name: string) => {
    let found = known.get(name);
    if (found === undefined) known.set(name, found = !nameSure(name) || nameKeys(name).some((key) => wanted.has(key)));
    return found;
  };
  return rows.filter((row) => hit(row.producerName) || hit(row.wineName));
}

/**
 * A catalog port with `searchCandidates` answered by `candidateRows` over the
 * same rows `listApproved` returns, in approval order as the database sends
 * them; `null` past the limit, as the adapter reports "more".
 */
export function withCandidateSearch(port: CatalogReadPort, seen: (words: readonly string[]) => void = () => {}): CatalogReadPort {
  return {
    ...port,
    async searchCandidates(scope: ToolScope, words: readonly string[], limit: number): Promise<CatalogCandidates | null> {
      seen(words);
      const all = await port.listApproved(scope);
      const rows = candidateRows(all, words).sort((a, b) => (a.approvalId < b.approvalId ? -1 : a.approvalId > b.approvalId ? 1 : 0));
      return rows.length > limit ? null : { rows, approvedPackages: all.length };
    },
  };
}
