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
const wine = (n: number, producerName: string, wineName: string, vintageYear: number | null, volumeMl = 750, packageKind = "bottle") =>
  catalogEntry(n, { approvalId: id(800 + n), packageId: id(200 + n), wineId: id(100 + n), producerName, wineName,
    vintageKind: vintageYear === null ? "non_vintage" : "year", vintageYear, volumeMl, packageKind });

/** Another vintage or size of the same wine: its own approval and package, the same wineId (vintages are releases of one wine). */
const sameWine = (row: ReturnType<typeof wine>, of: ReturnType<typeof wine>) => ({ ...row, wineId: of.wineId });
const ROUGEARD = wine(1, "Foucault", "Clos Rougeard", 2019);

const CELLAR = {
  rougeard19: ROUGEARD,
  rougeard19Magnum: sameWine(wine(2, "Foucault", "Clos Rougeard", 2019, 1500), ROUGEARD),
  rougeard18: sameWine(wine(3, "Foucault", "Clos Rougeard", 2018), ROUGEARD),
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

/** Small catalogs for the review probes: each case names the rows it runs against. */
const PROBES = {
  pinotNoir18: wine(21, "Estate", "Pinot Noir", 2018),
  pinotGris19: wine(22, "Noir Estate", "Pinot Gris", 2019),
  sec18: wine(23, "Synthetic Estate", "Sec", 2018),
  demiSec19: wine(24, "Synthetic Estate", "Demi-Sec", 2019),
  cuvee1999: wine(25, "Synthetic Estate", "Cuvée 1999", 2000),
  brutOne500: wine(26, "Synthetic Estate", "Brut 1", null, 500),
  brut1500: wine(27, "Synthetic Estate", "Brut", null, 1500),
  roseCan: wine(28, "Estate", "Rosé", null, 250, "can"),
  roseBottle: wine(29, "Can Estate", "Rosé", null, 750, "bottle"),
  madeiraNamed: wine(30, "Synthetic Lodge", "Madeira 1890", 1900),
  madeiraAged: wine(31, "Synthetic Lodge", "Madeira", 1890),
  brutCl18: wine(32, "Synthetic Estate", "Brut CL", 2018),
  brut19: wine(33, "Synthetic Estate", "Brut", 2019),
  canNamed: wine(34, "Synthetic Estate", "Can", null),
  splitProducer: wine(35, "Synthetic", "Estate Reserve", 2020),
  splitWine: wine(36, "Synthetic Estate", "Reserve", 2020),
  roseAccent: wine(37, "Synthetic Estate", "Rosé", null),
  rosePlain: wine(38, "Synthetic Estate", "Rose", null),
  dash: wine(39, "Synthetic Estate", "-", null),
} as const;
const ROWS = { ...CELLAR, ...PROBES };
type Name = keyof typeof ROWS;
const PLANS: Name[] = ["planA18", "planB19"];
const PINOTS: Name[] = ["pinotNoir18", "pinotGris19"];
const SECS: Name[] = ["sec18", "demiSec19"];
const BRUTS: Name[] = ["brutOne500", "brut1500"];
const ROSES: Name[] = ["roseCan", "roseBottle"];
const MADEIRAS: Name[] = ["madeiraNamed", "madeiraAged"];
const CL: Name[] = ["brutCl18", "brut19"];
const SAME_WORDS: Name[] = ["splitProducer", "splitWine"];
const ROSES_SAME_PRODUCER: Name[] = ["roseAccent", "rosePlain"];

/** `among` is the catalog for the case; without it the case runs against the whole CELLAR. */
const CASES: { says: string; match: string; wines: Name[]; among?: Name[] }[] = [
  // The person names one wine fully: safe to use without asking.
  { says: "Clos Rougeard 2019 750ml", match: "exact", wines: ["rougeard19"] },
  { says: "clos rougeard 2019 magnum", match: "exact", wines: ["rougeard19Magnum"] },
  { says: "les poyeux", match: "exact", wines: ["poyeux"] },
  { says: "blanc de blancs", match: "exact", wines: ["blancDeBlancs"] },
  { says: "甲州 2019", match: "exact", wines: ["koshu"] },
  // The name is right but more than one package fits: the model must ask.
  { says: "clos rougeard", match: "exact", wines: ["rougeard19", "rougeard19Magnum", "rougeard18"] },
  // Part of the name, or a slip: found, but only close. Exact means the typed name words are the name, one for one.
  { says: "épernay brut nv", match: "close", wines: ["brut"] },
  { says: "rougeard 2019", match: "close", wines: ["rougeard19", "rougeard19Magnum"] },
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
  // Review probe 1: a filler word never changes which wine is meant.
  { says: "the Plan A 2019", match: "partial", wines: PLANS, among: PLANS },
  { says: "Plan A 2019", match: "partial", wines: ["planB19"], among: ["planB19"] },
  { says: "the plan a 2018", match: "partial", wines: ["planA18"], among: PLANS },
  // Review probe 2: a weaker name match never displaces the wine named in full.
  { says: "Pinot Noir 2019", match: "partial", wines: PINOTS, among: PINOTS },
  { says: "Pinot Noir", match: "exact", wines: ["pinotNoir18"], among: PINOTS },
  { says: "Sec 2019", match: "partial", wines: SECS, among: SECS },
  // Review probe 3: one number claims one thing once.
  { says: "Cuvée 2000 2000", match: "partial", wines: ["cuvee1999"], among: ["cuvee1999"] },
  { says: "Bin 389 389", match: "partial", wines: ["bin389"], among: ["bin389"] },
  // Review probe 4: a grouped size reads two ways, so it never picks one.
  { says: "Brut,1,500ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Brut 1\u202f500 ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Brut 1.500ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Brut 1 500ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Brut 1500ml", match: "exact", wines: ["brut1500"], among: BRUTS },
  // Review probe 5: package words are details, and "can" may also be a name.
  { says: "Rosé can", match: "exact", wines: ["roseCan"], among: ROSES },
  { says: "Rosé bottle", match: "exact", wines: ["roseBottle"], among: ROSES },
  { says: "Can Estate Rosé", match: "partial", wines: ROSES, among: ROSES },
  { says: "rosé bag in box", match: "partial", wines: ROSES, among: ROSES },
  { says: "can", match: "partial", wines: ["canNamed", "roseCan"], among: ["canNamed", "roseCan"] },
  // Review warnings: a rival under another reading is found at every level; a bare unit is a word.
  { says: "Madeirra 1890", match: "partial", wines: MADEIRAS, among: MADEIRAS },
  { says: "Madeira 1890", match: "partial", wines: MADEIRAS, among: MADEIRAS },
  { says: "Madeira 1890 1900", match: "exact", wines: ["madeiraNamed"], among: MADEIRAS },
  { says: "Brut CL 2019", match: "partial", wines: CL, among: CL },
  { says: "Brut 2019", match: "exact", wines: ["brut19"], among: CL },
  // Round 2 review: any gap between digit groups, or between a number and its unit, may be a grouping.
  { says: "Brut 1\uff0c500ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Brut 1\u3000500ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Brut 1\u2018500ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Brut 1\t500ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Brut 1 500-ml", match: "partial", wines: BRUTS, among: BRUTS },
  { says: "Ｂｒｕｔ １５００ｍｌ", match: "exact", wines: ["brut1500"], among: BRUTS },
  // Round 2 review: two wines with the same words are two wines, never exact together.
  { says: "synthetic estate reserve", match: "partial", wines: SAME_WORDS, among: SAME_WORDS },
  { says: "rose", match: "partial", wines: ROSES_SAME_PRODUCER, among: ROSES_SAME_PRODUCER },
  { says: "rosé", match: "partial", wines: ROSES_SAME_PRODUCER, among: ROSES_SAME_PRODUCER },
  // Round 2 review: a wine name with no word in it is never exact from the producer alone, only close.
  { says: "synthetic estate", match: "close", wines: ["dash"], among: ["dash"] },
];

describe("catalog_search eval", () => {
  const nameOf = new Map(Object.entries(ROWS).map(([name, row]) => [row.approvalId, name]));
  const outcomes = CASES.map((entry) => {
    const rows = (entry.among ?? (Object.keys(CELLAR) as Name[])).map((name) => ROWS[name]);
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
