import { describe, expect, it } from "vitest";

import {
  CATALOGS, fieldsOf, lookup, ROWS, rowsOf, type CatalogName, type Lookup, type LookupInput, type Name,
} from "./catalog-eval.test-helper";
import type { CatalogEntryRow } from "./ports";

/**
 * What catalog_search must keep since the fallback round: it never answers
 * "exact" (every row is a candidate the model names back to the person), and
 * it finds a wine by its own literal name. These suites check both with
 * generated queries and with every probe the earlier review rounds used.
 * All names are synthetic.
 */

const FIELDS = ["volumeMl", "vintage", "packageKind"] as const;

/** Every subset of `row`'s size, vintage and package, as the model could fill them. */
function fieldSets(row: CatalogEntryRow): Omit<LookupInput, "query">[] {
  const all = fieldsOf(row);
  return Array.from({ length: 2 ** FIELDS.length }, (_, mask) =>
    Object.fromEntries(FIELDS.filter((_, bit) => (mask >> bit) & 1).map((field) => [field, all[field]])));
}

/** A wine's own name forms: the wine words, and the producer plus wine words. */
const nameForms = (row: CatalogEntryRow) => [row.wineName, `${row.producerName} ${row.wineName}`];

async function attempt(rows: readonly CatalogEntryRow[], input: LookupInput): Promise<Lookup | string> {
  try {
    return await lookup(rows, input);
  } catch (error) {
    return `refused ${(error as { code?: string }).code ?? String(error)}`;
  }
}

/** One generated case per eval catalog, per package S, per name form of S's wine, per subset of S's own fields. */
type Planned = { catalog: CatalogName; input: LookupInput; own: Name };
const PLAN: Planned[] = (Object.keys(CATALOGS) as CatalogName[]).flatMap((catalog) =>
  CATALOGS[catalog].flatMap((own) => nameForms(ROWS[own]).flatMap((query) =>
    fieldSets(ROWS[own]).map((fields) => ({ catalog, input: { query, ...fields }, own })))));

describe("catalog_search: never exact, and a literal name finds its wine", () => {
  it(`answers no generated case exact, and lists each package for its own name and fields (${PLAN.length} cases)`, async () => {
    const exact: string[] = [];
    const missed: string[] = [];
    for (const planned of PLAN) {
      const found = await attempt(rowsOf(planned.catalog), planned.input);
      const shown = `${planned.catalog} ${JSON.stringify(planned.input)}`;
      if (typeof found === "string") {
        missed.push(`${shown}: ${found}`);
        continue;
      }
      if (found.match === "exact") exact.push(`${shown}: exact ${found.wines.join(", ")}`);
      if (!found.wines.includes(planned.own)) missed.push(`${shown}: ${found.match} ${found.wines.join(", ")} without ${planned.own}`);
    }
    expect({ cases: PLAN.length, exact: exact.length, missed: missed.length, examples: [...exact.slice(0, 10), ...missed.slice(0, 10)] })
      .toEqual({ cases: PLAN.length, exact: 0, missed: 0, examples: [] });
  });
});

/**
 * Every probe that gave a wrong exact in review rounds 1 and 2, typed into the
 * query as the person said it, with the wine the person meant (`own`). Round
 * 3's probes are in `catalog-search.round3.test.ts`.
 */
const PROBES: { finding: string; says: string; among: CatalogName; own: Name }[] = [
  { finding: "round 1 B1, full-width comma", says: "Brut 1\uff0c500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, figure space", says: "Brut 1\u2007500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, ideographic space", says: "Brut 1\u3000500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, left single quote", says: "Brut 1\u2018500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, ideographic comma", says: "Brut 1\u3001500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, Arabic thousands separator", says: "Brut 1\u066c500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, hair space", says: "Brut 1\u200a500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, en space", says: "Brut 1\u2002500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, full-width full stop", says: "Brut 1\uff0e500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, prime", says: "Brut 1\u2032500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, acute accent", says: "Brut 1\u00b4500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, middle dot", says: "Brut 1\u00b7500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, backtick", says: "Brut 1`500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, underscore", says: "Brut 1_500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, tab", says: "Brut 1\t500ml", among: "bruts", own: "brut1500" },
  { finding: "round 1 B1, double space", says: "Brut 1  500ml", among: "bruts", own: "brut1500" },
  { finding: "round 2 B1, unit in a name", says: "Brut 50cl", among: "unitInName", own: "brut50cl" },
  { finding: "round 2 B1, spaced unit in a name", says: "Synthetic Estate Brut 375 ml", among: "unitInNameSpaced", own: "brut375ml" },
  { finding: "round 2 B1, centilitres in a name", says: "Prosecco 20cl", among: "unitInNameCl", own: "prosecco20cl" },
  { finding: "round 2 B2, decimal point", says: "Brut 37.5cl", among: "decimalHalf", own: "brut375" },
  { finding: "round 2 B2, decimal comma", says: "Brut 37,5cl", among: "decimalHalf", own: "brut375" },
  { finding: "round 2 B2, decimal with a spaced unit", says: "Brut 37.5 cl", among: "decimalHalf", own: "brut375" },
  { finding: "round 2 B2, two decimal places", says: "Brut 18.75cl", among: "decimalSplit", own: "brut187" },
  { finding: "round 2 N4, litres", says: "Brut 1.5L", among: "bruts", own: "brut1500" },
  { finding: "round 2 N4, dotted non-vintage", says: "Brut N.V.", among: "unitInName", own: "brutNv500" },
];

describe("catalog_search: earlier probes", () => {
  it.each(PROBES)("$finding: \"$says\" is never exact and lists $own, with or without fields", async (probe) => {
    const rows = rowsOf(probe.among);
    const sets = new Map(rows.flatMap(fieldSets).map((fields) => [JSON.stringify(fields), fields]));
    const inputs = [...sets.values()].map((fields) => ({ query: probe.says, ...fields }));
    const bad: string[] = [];
    for (const input of inputs) {
      const found = await attempt(rows, input);
      const match = typeof found === "string" ? found : found.match;
      const listed = typeof found !== "string" && found.wines.includes(probe.own);
      if (match === "exact" || !listed) bad.push(`${JSON.stringify(input)}: ${match} ${typeof found === "string" ? "" : found.wines.join(", ")}`);
    }
    expect(bad).toEqual([]);
  });
});

// changed: each row below expected exact with one row (round-3 design); now close, with the wine among the rows (fallback round).
describe("catalog_search: close, with the package, when the words and fields name one package and nothing else fits", () => {
  it.each<[string, CatalogName, LookupInput, Name]>([
    ["producer and wine words, every field", "cellar", { query: "Example Cellars Les Synthèses", vintage: 2018, volumeMl: 750, packageKind: "bottle" }, "syntheses"],
    ["wine words alone, every field", "cellar", { query: "les synthèses", vintage: 2018, volumeMl: 750, packageKind: "bottle" }, "syntheses"],
    ["wine words alone, no field, one package", "cellar", { query: "Les Synthèses" }, "syntheses"],
    ["producer and wine words, the fields pick one of three packages", "cellar", { query: "example cellars clos exemple", vintage: 2019, volumeMl: 1500 }, "exemple19Magnum"],
    ["wine words alone, the fields pick one of three packages", "cellar", { query: "Clos Exemple", vintage: 2018 }, "exemple18"],
    ["a short number in the name and the size in its field (round 2 W2)", "lot28", { query: "Lot 28", volumeMl: 750 }, "lot28"],
    ["producer and wine words in full-width letters", "lot28", { query: "Ｓｙｎｔｈｅｔｉｃ Ｅｓｔａｔｅ Ｌｏｔ ２８" }, "lot28"],
    ["a non-vintage wine with NV in its field", "cellar", { query: "château d'essai brut réserve", vintage: "NV" }, "brut"],
    ["a wine named only by a word no other name holds", "canOrCanned", { query: "Estate Rosé", packageKind: "can" }, "roseCan"],
  ])("%s", async (_name, catalog, input, expected) => {
    const found = await lookup(rowsOf(catalog), input);
    expect(found.match).toBe("close");
    expect(found.wines).toContain(expected);
  });
});
