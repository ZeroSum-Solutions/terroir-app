import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { QUERY_MAX } from "./catalog-query";
import { searchable, SEARCH_WORD_MAX, SEARCH_WORDS_MAX, searchWords } from "./catalog-search";

/**
 * The words the tool sends to the database search are words the SQL function
 * (migration 0173) accepts. Folding can lengthen text: one ligature becomes
 * three letters, so a query within QUERY_MAX can fold to a longer word.
 */

const SQL = readFileSync("supabase/migrations/0173_agent_catalog_search.sql", "utf8");
const sqlWordMax = Number(/length\(word\) > (\d+)/.exec(SQL)?.[1]);
const sqlWordsMax = Number(/cardinality\(p_words\) > (\d+)/.exec(SQL)?.[1]);
const refusedBySql = (words: readonly string[]) =>
  words.length > sqlWordsMax || words.some((word) => word.length > sqlWordMax);

describe("catalog search limits", () => {
  it("are the limits the SQL function refuses past", () => {
    expect(SEARCH_WORD_MAX).toBe(sqlWordMax);
    // The TypeScript word-count cap is meant to be lower than the SQL cap (32 against 64): at most equal is the safety bound.
    expect(SEARCH_WORDS_MAX).toBeLessThanOrEqual(sqlWordsMax);
  });

  it("a query that folds to a word longer than the database accepts reads the whole list", () => {
    const words = searchWords("\uFB03".repeat(QUERY_MAX)); // LATIN SMALL LIGATURE FFI folds to "ffi"
    expect(Math.max(...words.map((word) => word.length))).toBe(3 * QUERY_MAX);
    expect(searchable(words)).toBe(false);
  });

  it("a folded word at the limit is searched in the database, one past it is not", () => {
    const at = searchWords(`${"\uFB00".repeat(1_000)}a`); // LATIN SMALL LIGATURE FF folds to "ff"
    const past = searchWords("\uFB00".repeat(1_001));
    expect(at.map((word) => word.length)).toEqual([SEARCH_WORD_MAX]);
    expect(past.map((word) => word.length)).toEqual([SEARCH_WORD_MAX + 1]);
    expect(searchable(at)).toBe(true);
    expect(searchable(past)).toBe(false);
  });

  it("no searchable query the schema accepts is refused by the SQL function", () => {
    const queries = [
      "\uFB03".repeat(QUERY_MAX), "\uFB00".repeat(1_001), "a".repeat(QUERY_MAX), "\uFB03 ".repeat(1_000),
      Array.from({ length: 40 }, (_, n) => `w${n}x`).join(" "), "\u00E9".repeat(QUERY_MAX), "\u2163".repeat(QUERY_MAX),
    ];
    for (const query of queries) {
      expect(query.length).toBeLessThanOrEqual(QUERY_MAX);
      const words = searchWords(query);
      if (searchable(words)) expect(refusedBySql(words), query.slice(0, 12)).toBe(false);
    }
  });
});
