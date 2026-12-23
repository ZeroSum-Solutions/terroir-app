import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { candidateRows, nameKeys, nameSure, nameWords, queryKeys, withCandidateSearch, wordKeys } from "./catalog-candidates.test-helper";
import { CATALOGS, rowsOf, type CatalogName, type LookupInput } from "./catalog-eval.test-helper";
import { loose, orderByFit } from "./catalog-fit";
import { CANDIDATE_LIMIT, searchable, searchCatalog, searchWords, SEARCH_WORDS_MAX, type CatalogSearchInput } from "./catalog-search";
import { catalogEntry, context, fakePorts, id } from "./fixtures.test-helper";
import { createReadToolRegistry } from "./index";
import type { CatalogEntryRow } from "./ports";

/**
 * The database search (migration 0173) must never change an answer: the rows
 * it hands the matcher are a superset of the rows the matcher keeps. These
 * suites run its TypeScript twin (`catalog-candidates.test-helper.ts`) against
 * the in-memory search over every eval case and over generated catalogs and
 * queries. All names are synthetic.
 */

/** Every eval case input, read from the eval table itself so a new case is covered without a copy. */
function evalCases(): { input: LookupInput; among: CatalogName }[] {
  const source = readFileSync("src/domains/agents/tools/catalog-search.evals.test.ts", "utf8");
  const lines = source.split("\n").filter((line) => /^\s*\{ says: /.test(line));
  return lines.map((line) => {
    const literal = /input: (\{[^}]*\})/.exec(line)?.[1];
    if (literal === undefined) throw new Error(`no input in eval line: ${line}`);
    const json = literal.replace(/\b(query|volumeMl|vintage|packageKind):/g, "\"$1\":");
    const among = /among: "(\w+)"/.exec(line)?.[1] ?? "cellar";
    if (!(among in CATALOGS)) throw new Error(`unknown catalog ${among}`);
    return { input: JSON.parse(json) as LookupInput, among: among as CatalogName };
  });
}

async function runTool(rows: readonly CatalogEntryRow[], input: LookupInput, search: boolean) {
  const { ports } = fakePorts({ catalog: [...rows] });
  const used: (readonly string[])[] = [];
  const catalog = search ? withCandidateSearch(ports.catalog, (words) => used.push(words)) : ports.catalog;
  const registry = createReadToolRegistry({ ...ports, catalog });
  const result = await registry.run(context({ maxRows: 1000 }), "catalog_search", input);
  return { result, used };
}

/** The in-memory answer over the whole list and over the candidates: match and ordered rows must be the same. */
function sameAnswer(rows: readonly CatalogEntryRow[], lookupInput: LookupInput) {
  const input = lookupInput as CatalogSearchInput;
  const words = searchWords(input.query ?? "");
  const { query, ...fields } = input;
  const whole = searchCatalog(rows, input);
  const pool = candidateRows(rows, words);
  const pooled = searchCatalog(pool, input);
  const inPool = new Set(pool.map((row) => row.approvalId));
  const order = (found: CatalogEntryRow[]) => orderByFit(found, query ?? "", fields).map((row) => row.approvalId);
  return {
    missing: whole.rows.filter((row) => !inPool.has(row.approvalId)).map((row) => `${row.producerName} | ${row.wineName}`),
    same: whole.match === pooled.match && JSON.stringify(order(whole.rows)) === JSON.stringify(order(pooled.rows)),
    pool: pool.length,
  };
}

describe("catalog search in the database: eval cases", () => {
  const cases = evalCases();

  it("reads every eval case", () => {
    const source = readFileSync("src/domains/agents/tools/catalog-search.evals.test.ts", "utf8");
    expect(cases.length).toBe((source.match(/\{ says: "/g) ?? []).length);
    expect(cases.length).toBeGreaterThanOrEqual(60);
  });

  it("gives every eval case the same tool output with and without the database search", async () => {
    let searched = 0;
    for (const entry of cases) {
      const rows = rowsOf(entry.among);
      const plain = await runTool(rows, entry.input, false);
      const viaSearch = await runTool(rows, entry.input, true);
      searched += viaSearch.used.length;
      expect({ input: entry.input, result: viaSearch.result }).toEqual({ input: entry.input, result: plain.result });
    }
    // Every case with a name word went through the search; the rest read the whole list.
    expect(searched).toBe(cases.filter((entry) => searchable(searchWords(entry.input.query ?? ""))).length);
    expect(searched).toBeGreaterThan(50);
  });

  it("hands the matcher every row it keeps, for every eval case against every eval catalog", () => {
    for (const entry of cases) {
      for (const among of Object.keys(CATALOGS) as CatalogName[]) {
        if (!searchable(searchWords(entry.input.query ?? ""))) continue;
        const { missing, same } = sameAnswer(rowsOf(among), entry.input);
        expect({ input: entry.input, among, missing, same }).toEqual({ input: entry.input, among, missing: [], same: true });
      }
    }
  });
});

/** A small deterministic generator, so a failure names a seed that reproduces it. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T,>(items: readonly T[]): T => items[int(items.length)];
  return { next, int, pick };
}
type Random = ReturnType<typeof random>;

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const ACCENTED: Record<string, string[]> = { a: ["à", "â", "á"], e: ["é", "è", "ê", "ë"], i: ["î", "ï"], o: ["ô", "ö"], u: ["ü", "û"], c: ["ç"], n: ["ñ"] };
const SEPARATORS = [" ", " ", " ", "-", "'", " & ", ". ", "/", "\u00a0", "\u3000", ", "];
/** Names the folding does not make sure: they are always candidates. */
const UNSURE = ["甲州", "ﬁno", "Weiß", "1\u0301 cuvée", "\u0301ame", "-", "·", "Кагор", "ﬂeur"];

function word(r: Random): string {
  const length = r.pick([1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 20]);
  let text = "";
  for (let at = 0; at < length; at += 1) text += r.pick(LETTERS.slice(0, 8 + r.int(19)).split(""));
  return text;
}

function nameWord(r: Random): string {
  const roll = r.next();
  if (roll < 0.1) return String(r.int(r.pick([10, 100, 3000])));
  if (roll < 0.15) return `${word(r)}${r.int(100)}`;
  let text = word(r);
  if (r.next() < 0.3) text = text.replace(/[aeioucn]/, (letter) => r.pick(ACCENTED[letter]));
  if (r.next() < 0.25) text = text[0].toUpperCase() + text.slice(1);
  return text;
}

function name(r: Random, vocabulary: readonly string[]): string {
  if (r.next() < 0.05) return r.pick(UNSURE);
  const count = 1 + r.int(4);
  let text = "";
  for (let at = 0; at < count; at += 1) text += (at === 0 ? "" : r.pick(SEPARATORS)) + (r.next() < 0.5 ? r.pick(vocabulary) : nameWord(r));
  return text;
}

function catalog(r: Random, size: number): CatalogEntryRow[] {
  const vocabulary = Array.from({ length: 12 }, () => nameWord(r));
  const producers = Array.from({ length: 1 + r.int(5) }, () => name(r, vocabulary));
  const rows: CatalogEntryRow[] = [];
  for (let n = 0; n < size; n += 1) {
    const vintage = r.next();
    rows.push(catalogEntry(n, {
      approvalId: id(5000 + n), packageId: id(6000 + n), wineId: id(7000 + r.int(size)),
      producerName: r.pick(producers), wineName: name(r, vocabulary),
      vintageKind: vintage < 0.6 ? "year" : vintage < 0.8 ? "non_vintage" : "unknown",
      vintageYear: vintage < 0.6 ? 2010 + r.int(12) : null,
      volumeMl: r.pick([375, 750, 750, 1500]), packageKind: r.pick(["bottle", "bottle", "can"]),
    }));
  }
  return rows;
}

/** A spelling slip: change, add, drop or swap neighbouring letters, `edits` times. */
function slip(r: Random, text: string, edits: number): string {
  let out = text;
  for (let at = 0; at < edits && out.length > 1; at += 1) {
    const i = r.int(out.length);
    const kind = r.int(4);
    if (kind === 0) out = out.slice(0, i) + r.pick(LETTERS.split("")) + out.slice(i + 1);
    else if (kind === 1) out = out.slice(0, i) + r.pick(LETTERS.split("")) + out.slice(i);
    else if (kind === 2) out = out.slice(0, i) + out.slice(i + 1);
    else if (i + 1 < out.length) out = out.slice(0, i) + out[i + 1] + out[i] + out.slice(i + 2);
  }
  return out;
}

/** A query built from a row's name the way people type: parts, starts, slips, other separators, accents on or off. */
function query(r: Random, rows: readonly CatalogEntryRow[]): LookupInput {
  const row = r.pick(rows);
  const words = searchWords(r.next() < 0.6 ? row.wineName : `${row.producerName} ${row.wineName}`);
  const kept = words.filter(() => r.next() < 0.7);
  const typed = (kept.length > 0 ? kept : words).map((text) => {
    const roll = r.next();
    if (roll < 0.25) return slip(r, text, 1 + r.int(2));
    if (roll < 0.4 && text.length > 3) return text.slice(0, 3 + r.int(text.length - 3));
    if (roll < 0.5) return text.replace(/[aeioucn]/, (letter) => r.pick(ACCENTED[letter]));
    if (roll < 0.55) return text.toUpperCase();
    return text;
  });
  if (r.next() < 0.15) typed.push(r.pick(["the", "a", "of", "wine", "de", "2019", "750", "nv"]));
  if (r.next() < 0.1) typed.push(word(r));
  const input: LookupInput = { query: typed.join(r.pick(SEPARATORS)) };
  if (r.next() < 0.3) input.vintage = r.next() < 0.8 ? 2010 + r.int(14) : "NV";
  if (r.next() < 0.2) input.volumeMl = r.pick([375, 750, 1500]);
  if (r.next() < 0.1) input.packageKind = r.pick(["bottle", "can"]);
  return input;
}

describe("catalog search in the database: generated catalogs and queries", () => {
  it("gives the same answer over the candidates as over every row", () => {
    const failures: unknown[] = [];
    let searched = 0;
    for (let seed = 1; seed <= 120; seed += 1) {
      const r = random(seed);
      const rows = catalog(r, 10 + r.int(60));
      for (let at = 0; at < 30; at += 1) {
        const input = query(r, rows);
        if (!searchable(searchWords(input.query ?? ""))) continue;
        searched += 1;
        const answer = sameAnswer(rows, input);
        if (answer.missing.length > 0 || !answer.same) failures.push({ seed, input, ...answer });
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(searched).toBeGreaterThan(3000);
  }, 120_000); // Thousands of generated searches: a busy machine needs longer than the shared limit.

  it("keeps the tool output the same, through the port, on generated catalogs", async () => {
    for (let seed = 500; seed < 520; seed += 1) {
      const r = random(seed);
      const rows = catalog(r, 40);
      for (let at = 0; at < 10; at += 1) {
        const input = query(r, rows);
        const plain = await runTool(rows, input, false);
        const viaSearch = await runTool(rows, input, true);
        expect({ seed, input, result: viaSearch.result }).toEqual({ seed, input, result: plain.result });
      }
    }
  });
});

describe("candidate keys", () => {
  it("share a key whenever a query word loosely matches a sure name word", () => {
    const misses: string[] = [];
    let matched = 0;
    for (let seed = 1; seed <= 40_000; seed += 1) {
      const r = random(seed);
      const nameWordText = nameWords(nameWord(r))[0] ?? "x";
      const roll = r.next();
      const queryWord = roll < 0.5 ? slip(r, nameWordText, 1 + r.int(2))
        : roll < 0.7 ? nameWordText.slice(0, 1 + r.int(nameWordText.length)) : roll < 0.8 ? nameWordText : word(r);
      if (queryWord.length === 0 || !loose(queryWord, nameWordText)) continue;
      matched += 1;
      const keys = new Set(wordKeys(nameWordText));
      if (!queryKeys([queryWord]).some((key) => keys.has(key))) misses.push(`${queryWord} ~ ${nameWordText}`);
    }
    expect(misses.slice(0, 10)).toEqual([]);
    expect(matched).toBeGreaterThan(15_000);
  });

  it("fold a sure name to the in-memory words, and leave other names always candidates", () => {
    const sure = ["Château d'Essai", "Les Synthèses", "Lot28", "Brut 1,500ml", "ÉLÉGANCE Nº 5", "Ｂｒｕｔ"];
    for (const text of sure.filter(nameSure)) expect(nameWords(text)).toEqual(searchWords(text).sort());
    expect(sure.filter(nameSure)).toEqual(sure);
    for (const text of UNSURE) expect(nameSure(text)).toBe(false);
    const row = catalogEntry(1, { producerName: "Synthetic Estate", wineName: "甲州" });
    expect(candidateRows([row], ["zzzz"])).toEqual([row]);
    expect(nameKeys("Lot 28")).toEqual(["d:lo", "d:lot", "d:ot", "d:lt", "p:lot", "w:28"].sort());
  });

  it("searches only when there is a word, not too many words, and no character beyond the Basic Multilingual Plane", () => {
    expect(searchable([])).toBe(false);
    expect(searchable(["brut"])).toBe(true);
    expect(searchable(Array.from({ length: SEARCH_WORDS_MAX }, (_, n) => `w${n}`))).toBe(true);
    expect(searchable(Array.from({ length: SEARCH_WORDS_MAX + 1 }, (_, n) => `w${n}`))).toBe(false);
    expect(searchable(["\u{1f377}"])).toBe(false);
    expect(CANDIDATE_LIMIT).toBe(2_000);
  });

  it("reads the whole list when the search finds more than the limit, and when there is no word", async () => {
    const rows = Array.from({ length: CANDIDATE_LIMIT + 1 }, (_, n) => catalogEntry(n, {
      approvalId: id(100_000 + n), packageId: id(200_000 + n), wineId: id(300_000 + n), producerName: "Synthetic Estate", wineName: `Cuvee ${n}`,
    }));
    const { ports, calls } = fakePorts({ catalog: rows });
    const used: (readonly string[])[] = [];
    const registry = createReadToolRegistry({ ...ports, catalog: withCandidateSearch(ports.catalog, (words) => used.push(words)) });
    const many = await registry.run(context({ maxRows: 5 }), "catalog_search", { query: "cuvee" });
    expect(used).toEqual([["cuvee"]]);
    expect((many.data as { approvedPackages: number }).approvedPackages).toBe(CANDIDATE_LIMIT + 1);
    await registry.run(context({ maxRows: 5 }), "catalog_search", { vintage: 2019 });
    expect(used).toHaveLength(1);
    expect(calls.filter((call) => call.port === "catalogList").length).toBeGreaterThanOrEqual(3);
  });

  it("refuses a candidate row from another venue", async () => {
    const { ports } = fakePorts({ catalog: [] });
    const foreign = catalogEntry(1, { venueId: id(902), producerName: "Synthetic Estate", wineName: "Brut" });
    const registry = createReadToolRegistry({ ...ports, catalog: { ...ports.catalog,
      async searchCandidates() { return { rows: [foreign], approvedPackages: 1 }; } } });
    await expect(registry.run(context(), "catalog_search", { query: "brut" })).rejects.toMatchObject({ code: "scope_mismatch" });
  });
});

describe("catalog search in the database: the down migration check", () => {
  it("runs exactly the statements of the down migration, in order", () => {
    const statements = (text: string) => text.split("\n").map((line) => line.trim()).filter((line) => /^drop /.test(line));
    const down = statements(readFileSync("supabase/migrations/down/0173_agent_catalog_search.down.sql", "utf8"));
    const suite = readFileSync("supabase/tests/agent_catalog_search.test.sql", "utf8");
    const block = /create function pg_temp\.down_leaves\(\)[\s\S]*?\nend \$\$;/.exec(suite)?.[0] ?? "";
    expect(down.length).toBe(12);
    expect(statements(block)).toEqual(down);
  });
});
