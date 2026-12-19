import { describe, expect, it } from "vitest";

import { searchCatalog } from "./catalog-search";
import { catalogEntry, id } from "./fixtures.test-helper";

/**
 * A basic eval for the catalog lookup: what a person types against what the
 * lookup must hand the model. Every row is synthetic. Add a row whenever a
 * real query goes wrong; a failing row names the query and what came back.
 *
 * The bar is every case: a wrong wine marked exact becomes a wrong receipt.
 */
const wine = (n: number, producerName: string, wineName: string, vintageYear: number | null, volumeMl = 750) =>
  catalogEntry(n, { approvalId: id(800 + n), packageId: id(200 + n), wineId: id(100 + n), producerName, wineName,
    vintageKind: vintageYear === null ? "non_vintage" : "year", vintageYear, volumeMl });

const CELLAR = {
  rougeard19: wine(1, "Foucault", "Clos Rougeard", 2019),
  rougeard19Magnum: wine(2, "Foucault", "Clos Rougeard", 2019, 1500),
  rougeard18: wine(3, "Foucault", "Clos Rougeard", 2018),
  poyeux: wine(4, "Foucault", "Les Poyeux", 2018),
  brut: wine(5, "Château d'Épernay", "Brut Réserve", null),
  blancDeBlancs: wine(6, "Château d'Épernay", "Blanc de Blancs", 2015),
  blancsDeNoirs: wine(7, "Château d'Épernay", "Blancs de Noirs", 2015),
  rosemary: wine(8, "Synthetic Estate", "Rosemary Hill", 2021),
  riesling: wine(9, "Synthetic Estate", "Riesling", 2019, 2000),
  koshu: wine(10, "Synthetic Estate", "甲州", 2019),
  planA18: wine(11, "Synthetic Estate", "Plan A", 2018),
  planB19: wine(12, "Synthetic Estate", "Plan B", 2019),
  cuvee2000: wine(13, "Synthetic Estate", "Cuvée 2000", 2019),
  bin389: wine(14, "Synthetic Estate", "Bin 389", 2020),
} as const;
type Name = keyof typeof CELLAR;

const CASES: { says: string; match: string; wines: Name[] }[] = [
  // The person names one wine fully: safe to use without asking.
  { says: "Clos Rougeard 2019 750ml", match: "exact", wines: ["rougeard19"] },
  { says: "clos rougeard 2019 magnum", match: "exact", wines: ["rougeard19Magnum"] },
  { says: "les poyeux", match: "exact", wines: ["poyeux"] },
  { says: "épernay brut nv", match: "exact", wines: ["brut"] },
  { says: "blanc de blancs", match: "exact", wines: ["blancDeBlancs"] },
  { says: "甲州 2019", match: "exact", wines: ["koshu"] },
  // The name is right but more than one package fits: the model must ask.
  { says: "clos rougeard", match: "exact", wines: ["rougeard19", "rougeard19Magnum", "rougeard18"] },
  { says: "rougeard 2019", match: "exact", wines: ["rougeard19", "rougeard19Magnum"] },
  // Spelling slips and half-typed words: found, but only close.
  { says: "clos rugeard 2018", match: "close", wines: ["rougeard18"] },
  { says: "poyuex", match: "close", wines: ["poyeux"] },
  { says: "rosé", match: "close", wines: ["rosemary"] },
  { says: "ries", match: "close", wines: ["riesling"] },
  // A detail that disagrees is never waved through.
  { says: "clos rougeard 2017", match: "partial", wines: ["rougeard19", "rougeard19Magnum", "rougeard18"] },
  { says: "riesling 2000", match: "partial", wines: ["riesling"] },
  { says: "poyeux magnum", match: "partial", wines: ["poyeux"] },
  { says: "甲州 2018", match: "partial", wines: ["koshu"] },
  // A number that could be a name, a vintage or a size is never guessed.
  { says: "plan a 2018", match: "exact", wines: ["planA18"] },
  { says: "plan a 2019", match: "partial", wines: ["planA18", "planB19"] },
  { says: "cuvée 2000", match: "partial", wines: ["cuvee2000"] },
  { says: "cuvée 2000 2019", match: "exact", wines: ["cuvee2000"] },
  { says: "bin 389", match: "exact", wines: ["bin389"] },
  { says: "bin 750", match: "partial", wines: ["bin389"] },
  { says: "rougeard 2019 750", match: "partial", wines: ["rougeard19"] },
  { says: "riesling 2,000ml 2019", match: "exact", wines: ["riesling"] },
  // Details alone name no wine: candidates, never a confident pick.
  { says: "magnum", match: "partial", wines: ["rougeard19Magnum"] },
  { says: "2020", match: "partial", wines: ["bin389"] },
  // A whole sentence still points at the wine, marked partial.
  { says: "six bottles of les poyeux from the delivery", match: "partial", wines: ["poyeux"] },
  // Not on the list: nothing, never the nearest stranger.
  { says: "sancerre", match: "none", wines: [] },
  { says: "sancerre bottles 2018", match: "none", wines: [] },
  { says: "2011", match: "none", wines: [] },
  // No naming words: the whole list.
  { says: "", match: "all", wines: Object.keys(CELLAR) as Name[] },
  { says: "the wines", match: "all", wines: Object.keys(CELLAR) as Name[] },
];

describe("catalog_search eval", () => {
  const rows = Object.values(CELLAR);
  const nameOf = new Map(Object.entries(CELLAR).map(([name, row]) => [row.approvalId, name]));
  const outcomes = CASES.map((entry) => {
    const found = searchCatalog(rows, entry.says);
    const got = found.rows.map((row) => nameOf.get(row.approvalId)).sort();
    return { ...entry, got: { match: found.match, wines: got }, pass: found.match === entry.match && JSON.stringify(got) === JSON.stringify([...entry.wines].sort()) };
  });

  it.each(outcomes)("\"$says\" is $match", (outcome) => {
    expect(outcome.got).toEqual({ match: outcome.match, wines: [...outcome.wines].sort() });
  });

  it("passes every case", () => {
    const failed = outcomes.filter((outcome) => !outcome.pass).map((outcome) => outcome.says);
    expect({ passed: outcomes.length - failed.length, of: outcomes.length, failed }).toEqual({ passed: CASES.length, of: CASES.length, failed: [] });
  });
});
