import { describe, expect, it } from "vitest";

import { loose, paired } from "./catalog-fit";
import { FILLER } from "./catalog-query";
import { searchCatalog, type CatalogSearchInput } from "./catalog-search";
import { catalogEntry, context, fakePorts } from "./fixtures.test-helper";
import { createReadToolRegistry } from "./index";
import { growth } from "./catalog-search.speed.test-helper";
import type { CatalogEntryRow } from "./ports";

/**
 * catalog_search orders the rows it lists by fit before the row cap cuts the
 * list (review W1 and W2 on #34), and takes the longest literal name receiving
 * accepts (W3). Every producer and wine name here is synthetic.
 */

type Shown = { approvalId: string; wineId: string; vintage: unknown };
type Answer = { matched: number; approvedPackages: number; wines: Shown[]; truncated: boolean };

async function search(rows: readonly CatalogEntryRow[], input: unknown, maxRows = 1000): Promise<Answer> {
  const result = await createReadToolRegistry(fakePorts({ catalog: [...rows] }).ports).run(context({ maxRows }), "catalog_search", input);
  const data = result.data as Omit<Answer, "truncated">;
  return { matched: data.matched, approvedPackages: data.approvedPackages, wines: data.wines, truncated: result.truncated };
}

/** 210 other wines named "Reserve", each by a producer whose name sorts before the queried one. */
const others = (vintageYear: number) => Array.from({ length: 210 }, (_, index) =>
  catalogEntry(index + 1, { producerName: `Cellar ${String(index).padStart(3, "0")}`, wineName: "Reserve", vintageYear }));
const queried = catalogEntry(500, { producerName: "Synthetic Estate", wineName: "Reserve", vintageYear: 2020 });
const PROBE = { query: "Synthetic Estate Reserve", vintage: 2020, volumeMl: 750, packageKind: "bottle" } as const;

describe("catalog_search: rows are ordered by fit before the cut", () => {
  it("W2 at 8f97241: lists the queried wine first among 210 other wines named Reserve", async () => {
    const found = await search([...others(2020), queried], PROBE);
    // The counts and the cut are reported as before; only which rows are shown changed.
    expect({ matched: found.matched, shown: found.wines.length, truncated: found.truncated }).toEqual({ matched: 211, shown: 199, truncated: true });
    expect(found.wines[0].approvalId).toBe(queried.approvalId);
  });

  it("W1 at 9f5f245: shows the queried wine's unknown-vintage release ahead of other wines' requested-year rows", async () => {
    const unknown = catalogEntry(501, { ...queried, approvalId: catalogEntry(501).approvalId, packageId: catalogEntry(501).packageId,
      vintageKind: "unknown", vintageYear: null });
    const found = await search([...others(2020), unknown], PROBE);
    expect({ matched: found.matched, truncated: found.truncated }).toEqual({ matched: 211, truncated: true });
    expect(found.wines[0]).toMatchObject({ approvalId: unknown.approvalId, vintage: "unknown" });
  });

  it("puts the requested-year release before an unknown-vintage one within one wine, and that one before other years", async () => {
    const release = (n: number, overrides: Partial<CatalogEntryRow>) =>
      catalogEntry(n, { ...queried, approvalId: catalogEntry(n).approvalId, packageId: catalogEntry(n).packageId, ...overrides });
    const older = release(502, { vintageYear: 2018 });
    const unknown = release(503, { vintageKind: "unknown", vintageYear: null });
    const found = await search([older, unknown, queried, ...others(2020)], { query: "Synthetic Estate Reserve", vintage: 2020 }, 3);
    // The 2018 release disagrees on the vintage but holds every word, so it still comes before the other wines.
    expect(found.wines.map((row) => row.approvalId)).toEqual([queried.approvalId, unknown.approvalId, older.approvalId]);
    expect(found).toMatchObject({ matched: 213, truncated: true });
  });

  it("keeps the requested-year rule inside one wine: another wine's requested year never jumps an earlier wine of equal fit", async () => {
    // Two wines that fit the words and fields equally: label order decides, whatever their vintages.
    const first = catalogEntry(1, { producerName: "Synthetic Estate", wineName: "Alpha Reserve", vintageKind: "unknown", vintageYear: null });
    const second = catalogEntry(2, { producerName: "Synthetic Estate", wineName: "Beta Reserve", vintageYear: 2020 });
    const found = await search([second, first], { query: "Reserve", vintage: 2020 }, 1);
    expect(found.wines.map((row) => row.approvalId)).toEqual([first.approvalId]);
    expect(found).toMatchObject({ matched: 2, truncated: true });
  });

  it("puts a wine whose name is all the words before longer names holding the same words", async () => {
    const longer = Array.from({ length: 210 }, (_, index) => catalogEntry(index + 1,
      { producerName: "Synthetic Estate", wineName: `Extra Reserve ${String(index).padStart(3, "0")}`, vintageYear: 2020 }));
    const found = await search([...longer, queried], PROBE);
    expect(found).toMatchObject({ matched: 211, truncated: true });
    expect(found.wines[0].approvalId).toBe(queried.approvalId);
  });
});

/** The same random catalogs on every run (a seeded generator). */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["Reserve", "Reserva", "Clos", "Exemple", "Brut", "Rosé", "Noir", "Estate", "Alpha", "Lot", "28", "the"];
const PRODUCERS = ["Synthetic Estate", "Example Cellars", "Estate", "Cellar Alpha", "Aaa Cellars"];

function randomCatalog(next: () => number): CatalogEntryRow[] {
  const choose = <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)];
  const rows: CatalogEntryRow[] = [];
  const size = 3 + Math.floor(next() * 10);
  for (let n = 1; n <= size; n += 1) {
    const twin = rows.length > 0 && next() < 0.3 ? choose(rows) : undefined;
    const name = twin ? { wineId: twin.wineId, producerName: twin.producerName, wineName: twin.wineName }
      : { producerName: choose(PRODUCERS), wineName: Array.from({ length: 1 + Math.floor(next() * 3) }, () => choose(WORDS)).join(" ") };
    const vintage = choose([{ vintageKind: "unknown", vintageYear: null }, { vintageKind: "non_vintage", vintageYear: null },
      { vintageKind: "year", vintageYear: 2019 }, { vintageKind: "year", vintageYear: 2020 }] as const);
    rows.push(catalogEntry(n, { ...name, ...vintage, volumeMl: choose([375, 750, 1500]), packageKind: choose(["bottle", "can"]) }));
  }
  return rows;
}

function randomInput(rows: readonly CatalogEntryRow[], next: () => number): CatalogSearchInput {
  const row = rows[Math.floor(next() * rows.length)];
  const words = Array.from({ length: 1 + Math.floor(next() * 3) }, () => WORDS[Math.floor(next() * WORDS.length)]).join(" ");
  const query = [`${row.producerName} ${row.wineName}`, row.wineName, words][Math.floor(next() * 3)];
  const input: CatalogSearchInput = next() < 0.85 ? { query } : {};
  if (next() < 0.5) input.vintage = ([2019, 2020, "NV"] as const)[Math.floor(next() * 3)];
  if (next() < 0.5) input.volumeMl = row.volumeMl;
  if (next() < 0.3) input.packageKind = row.packageKind as CatalogSearchInput["packageKind"];
  return input;
}

/**
 * The oracle, written here rather than taken from the tool: how many query
 * words (filler left out) take a name word of their own, then how many given
 * fields agree (an unknown vintage agrees with any vintage).
 */
function fit(row: CatalogEntryRow, input: CatalogSearchInput): [number, number] {
  const words = [...new Set((input.query ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/))]
    .filter((word) => word.length > 0 && !FILLER.has(word));
  const name = `${row.producerName} ${row.wineName}`.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
  let agreeing = 0;
  if (input.volumeMl !== undefined && row.volumeMl === input.volumeMl) agreeing += 1;
  if (input.packageKind !== undefined && row.packageKind === input.packageKind) agreeing += 1;
  if (input.vintage !== undefined) {
    const recorded = row.vintageKind === "year" ? row.vintageYear : row.vintageKind === "non_vintage" ? "NV" : "unknown";
    if (recorded === "unknown" || recorded === input.vintage) agreeing += 1;
  }
  return [paired(words, [...new Set(name)], loose), agreeing];
}
const better = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

const RANDOM_CATALOGS = 400;
const CASES_PER_CATALOG = 6;

describe("catalog_search: the cut never drops a better fit, over random catalogs", () => {
  it(`never cuts a row that fits better than a row it shows (${RANDOM_CATALOGS} catalogs, ${RANDOM_CATALOGS * CASES_PER_CATALOG} cases)`, async () => {
    const next = seeded(20612);
    const failures: string[] = [];
    let cut = 0;
    for (let catalog = 0; catalog < RANDOM_CATALOGS; catalog += 1) {
      const rows = randomCatalog(next);
      for (let n = 0; n < CASES_PER_CATALOG; n += 1) {
        const input = randomInput(rows, next);
        const maxRows = 1 + Math.floor(next() * 3);
        const found = searchCatalog(rows, input).rows;
        const answer = await search(rows, input, maxRows);
        const shownIds = new Set(answer.wines.map((row) => row.approvalId));
        const shown = found.filter((row) => shownIds.has(row.approvalId));
        const dropped = found.filter((row) => !shownIds.has(row.approvalId));
        const where = `catalog ${catalog} ${JSON.stringify(input)} maxRows ${maxRows}`;
        // The counts are those reported before: every listed row counted, truncated when any is left out.
        if (answer.matched !== found.length || answer.truncated !== (dropped.length > 0) || shown.length !== answer.wines.length) {
          failures.push(`${where}: matched ${answer.matched} of ${found.length}, truncated ${answer.truncated}`);
        }
        if (dropped.length > 0) cut += 1;
        for (const lost of dropped) {
          const worse = shown.find((kept) => better(fit(lost, input), fit(kept, input)));
          if (worse) failures.push(`${where}: cut ${lost.approvalId} ${fit(lost, input)} but showed ${worse.approvalId} ${fit(worse, input)}`);
        }
      }
    }
    expect(cut).toBeGreaterThan(RANDOM_CATALOGS);
    expect({ failures: failures.length, examples: failures.slice(0, 10) }).toEqual({ failures: 0, examples: [] });
  }, 60_000);
});

/** Distinct letters-only words (the tag and four letters counting from `from`), joined to exactly `length` characters. */
function literalName(length: number, tag: string, from = 0): string {
  const words: string[] = [];
  for (let n = from; words.join(" ").length < length; n += 1) {
    words.push(tag + [...n.toString(26).padStart(4, "0")].map((digit) => String.fromCharCode(97 + parseInt(digit, 26))).join(""));
  }
  return words.join(" ").slice(0, length).trimEnd().padEnd(length, "z");
}

describe("catalog_search: the longest literal name receiving accepts (W3 at 8f97241)", () => {
  // An eighth of the full length on each side: a query of about 32 words against one of about 250.
  const shortQuery = `${literalName(125, "pro")} ${literalName(125, "vin")}`;
  // Receiving takes a producer and a wine name of up to 1000 characters each (migration 0164).
  const producerName = literalName(1000, "pro");
  const wineName = literalName(1000, "vin");
  const long = catalogEntry(600, { producerName, wineName, vintageYear: 2020 });
  const shorter = catalogEntry(601, { producerName: "Synthetic Estate", wineName: "Reserve", vintageYear: 2020 });

  it("searches a producer-plus-wine query of the full allowed length and finds its wine", async () => {
    const query = `${producerName} ${wineName}`;
    expect([producerName.length, wineName.length, query.length]).toEqual([1000, 1000, 2001]);
    const found = await search([shorter, long], { query });
    expect(found.wines.map((row) => row.approvalId)).toEqual([long.approvalId]);
  });

  it("refuses a query one character longer, plainly", async () => {
    const registry = createReadToolRegistry(fakePorts({ catalog: [shorter, long] }).ports);
    await expect(registry.run(context(), "catalog_search", { query: `${producerName} ${wineName}x` })).rejects.toMatchObject({ code: "invalid_input" });
  });

  // Every name word below is its own: no two rows share one, so nothing is answered twice.
  // Each name word's fits are looked up, not tried against every query word, so against the other wines a query
  // eight times longer costs about the same (measured 1.0 to 1.4); comparing every pair of words costs 6 to 8 times as much.
  it("answers a full-length query against 1000 wines with names of their own, in work that does not grow with the query", async () => {
    const many = Array.from({ length: 1000 }, (_, index) => catalogEntry(index + 1,
      { producerName: "Synthetic Estate", wineName: literalName(60, "r", index * 20) }));
    const found = await search([...many, long], { query: `${producerName} ${wineName}` });
    expect(found.wines[0].approvalId).toBe(long.approvalId);
    expect(await growth(() => search(many, { query: shortQuery }), () => search(many, { query: `${producerName} ${wineName}` }), 3)).toBeLessThan(4);
  });

  it("answers a full-length query against 300 wines with full-length names, in work that does not grow with the query", async () => {
    const many = Array.from({ length: 300 }, (_, index) => catalogEntry(index + 1,
      { producerName: literalName(1000, "pa", index * 300), wineName: literalName(1000, "wa", index * 300) }));
    const found = await search([...many, long], { query: `${producerName} ${wineName}` });
    expect(found.wines[0].approvalId).toBe(long.approvalId);
    // Against the other wines alone neither query fits any wine, so both take the full fallback path. Two rounds of
    // the pair are enough at this distance from the bound: five searches, not seven.
    expect(await growth(() => search(many, { query: shortQuery }), () => search(many, { query: `${producerName} ${wineName}` }), 2)).toBeLessThan(4);
  });
});

describe("catalog_search: work grows no faster than the catalog", () => {
  it("answers one query against a catalog eight times larger, ordered and cut, in work that grows no faster than the catalog", async () => {
    const wines = (count: number) => Array.from({ length: count }, (_, index) =>
      catalogEntry(index + 1, { producerName: "Synthetic Estate", wineName: `Cuvee ${index}` }));
    const [small, large] = [wines(2000), wines(16_000)];
    // No wine holds the number, so both sizes take the same path: every wine matches, is ordered by fit and is cut.
    const query = { query: "synthetic estat cuvee 99999" };
    const counts = (found: Answer) => [found.matched, found.wines.length, found.truncated];
    expect([counts(await search(small, query)), counts(await search(large, query))]).toEqual([[2000, 199, true], [16_000, 199, true]]);
    // Eight times the wines is about eight times the work (measured 7.6 to 10.3 in ten runs); a scan of every other
    // wine for each wine is about 64 times (measured 42).
    expect(await growth(() => search(small, query), () => search(large, query), 3)).toBeLessThan(20);
  });
});
