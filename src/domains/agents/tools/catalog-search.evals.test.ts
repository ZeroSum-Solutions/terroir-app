import { describe, expect, it } from "vitest";

import { CELLAR, lookup, rowsOf, type CatalogName, type LookupInput, type Name } from "./catalog-eval.test-helper";

/**
 * A basic eval for the catalog lookup: what a person says, as the model passes
 * it on (the name words in `query`, the size, vintage and package in their own
 * fields), against what the lookup must hand the model. Every row is
 * synthetic. Add a row whenever a real query goes wrong; a failing row names
 * the input and what came back.
 *
 * The bar is every case. No answer is ever "exact": every row is a candidate
 * the model names back to the person before a receive, because the catalog
 * may spell the same name another way.
 *
 * A "changed:" comment marks a row whose expected answer moved: when sizes,
 * vintages and packages left the free text (round-3 design), or when exact
 * was removed (fallback round).
 */
type Case = { says: string; input: LookupInput; match: string; wines: Name[]; among?: CatalogName };

const ALL = Object.keys(CELLAR) as Name[];
const BRUTS: Name[] = ["brutOne500", "brut1500"];
const PLANS: Name[] = ["planA18", "planB19"];
const PINOTS: Name[] = ["pinotNoir18", "pinotGris19"];
const SECS: Name[] = ["sec18", "demiSec19"];
const ROSES: Name[] = ["roseCan", "roseBottle"];
const MADEIRAS: Name[] = ["madeiraNamed", "madeiraAged"];
const CL: Name[] = ["brutCl18", "brut19"];
const EXEMPLES: Name[] = ["exemple19", "exemple19Magnum", "exemple18"];

const CASES: Case[] = [
  // The person names one package of one wine fully: close, with that package, and still confirmed with the person.
  // changed: exact to close (fallback round). The one package fits; it is a candidate, not a sure pick.
  { says: "Clos Exemple 2019 750ml", input: { query: "Clos Exemple", vintage: 2019, volumeMl: 750 }, match: "close", wines: ["exemple19"] },
  // changed: exact to close (fallback round). The magnum is the one candidate.
  { says: "clos exemple 2019 magnum", input: { query: "clos exemple", vintage: 2019, volumeMl: 1500, packageKind: "bottle" }, match: "close", wines: ["exemple19Magnum"] },
  // changed: exact to close (fallback round). The wine name, word for word, is a candidate too.
  { says: "les synthèses", input: { query: "les synthèses" }, match: "close", wines: ["syntheses"] },
  // changed: exact to close (fallback round). "Blancs de Noirs" is still left out: "blancs" takes its one word.
  { says: "blanc de blancs", input: { query: "blanc de blancs" }, match: "close", wines: ["blancDeBlancs"] },
  // changed: exact to close (fallback round). An unspaced name can hide a longer one (round 3 B3).
  { says: "甲州 2019", input: { query: "甲州", vintage: 2019 }, match: "close", wines: ["koshu"] },
  // changed: exact to close (round-3 design). The name is right but three packages fit, so the model must ask.
  { says: "clos exemple", input: { query: "clos exemple" }, match: "close", wines: EXEMPLES },
  // Part of the name, or a slip: found, and close.
  { says: "essai brut nv", input: { query: "essai brut", vintage: "NV" }, match: "close", wines: ["brut"] },
  { says: "exemple 2019", input: { query: "exemple", vintage: 2019 }, match: "close", wines: ["exemple19", "exemple19Magnum"] },
  { says: "clos exmple 2018", input: { query: "clos exmple", vintage: 2018 }, match: "close", wines: ["exemple18"] },
  { says: "sytnhèses", input: { query: "sytnhèses" }, match: "close", wines: ["syntheses"] },
  { says: "rosé", input: { query: "rosé" }, match: "close", wines: ["rosemary"] },
  { says: "ries", input: { query: "ries" }, match: "close", wines: ["riesling"] },
  // A field that disagrees is never waved through.
  { says: "clos exemple 2017", input: { query: "clos exemple", vintage: 2017 }, match: "partial", wines: EXEMPLES },
  { says: "riesling 2000", input: { query: "riesling", vintage: 2000 }, match: "partial", wines: ["riesling"] },
  { says: "synthèses magnum", input: { query: "synthèses", volumeMl: 1500, packageKind: "bottle" }, match: "partial", wines: ["syntheses"] },
  { says: "甲州 2018", input: { query: "甲州", vintage: 2018 }, match: "partial", wines: ["koshu"] },
  // A number in the query is a name word; a vintage or size goes in its field.
  // changed: exact to close (fallback round). "Plan B" is 2019, so only Plan A agrees.
  { says: "plan a 2018", input: { query: "plan a", vintage: 2018 }, match: "close", wines: ["planA18"] },
  { says: "plan a 2019", input: { query: "plan a", vintage: 2019 }, match: "partial", wines: PLANS },
  // changed: partial to exact (round-3 design), then exact to close (fallback round). "2000" is a word of the name.
  { says: "cuvée 2000", input: { query: "cuvée 2000" }, match: "close", wines: ["cuvee2000"] },
  // changed: exact to close (fallback round). The vintage agrees and "2000" stays a name word.
  { says: "cuvée 2000 2019", input: { query: "cuvée 2000", vintage: 2019 }, match: "close", wines: ["cuvee2000"] },
  // changed: exact to close (fallback round). The number is a name word.
  { says: "lot 28", input: { query: "lot 28" }, match: "close", wines: ["lot28"] },
  // changed: same answer, new reason (round-3 design). "750" is a name word no wine has, no longer a size; "lot" points at Lot 28.
  { says: "lot 750", input: { query: "lot 750" }, match: "partial", wines: ["lot28"] },
  // changed: partial to close. The size is a field now, so a size said without a unit no longer demotes the match.
  { says: "exemple 2019 750", input: { query: "exemple", vintage: 2019, volumeMl: 750 }, match: "close", wines: ["exemple19"] },
  // changed: exact to close (fallback round). Size and vintage agree with the one package.
  { says: "riesling 2,000ml 2019", input: { query: "riesling", volumeMl: 2000, vintage: 2019 }, match: "close", wines: ["riesling"] },
  // Fields alone name no wine: candidates, never a confident pick.
  { says: "magnum", input: { volumeMl: 1500, packageKind: "bottle" }, match: "partial", wines: ["exemple19Magnum"] },
  { says: "2020", input: { vintage: 2020 }, match: "partial", wines: ["lot28"] },
  // A whole sentence still points at the wine, marked partial.
  { says: "six bottles of les synthèses from the delivery", input: { query: "six bottles of les synthèses from the delivery" }, match: "partial", wines: ["syntheses"] },
  // Not on the list: nothing, never the nearest stranger.
  { says: "sancerre", input: { query: "sancerre" }, match: "none", wines: [] },
  { says: "sancerre bottles 2018", input: { query: "sancerre", packageKind: "bottle", vintage: 2018 }, match: "none", wines: [] },
  { says: "2011", input: { vintage: 2011 }, match: "none", wines: [] },
  // No naming words and no field: the whole list.
  { says: "", input: {}, match: "all", wines: ALL },
  // changed: all to none. Only an input with no query lists everything; "the wines" are two name words no wine has.
  { says: "the wines", input: { query: "the wines" }, match: "none", wines: [] },
  // Review probe 1: a filler word never changes which wine is meant.
  { says: "the Plan A 2019", input: { query: "the Plan A", vintage: 2019 }, match: "partial", wines: PLANS, among: "plans" },
  { says: "Plan A 2019", input: { query: "Plan A", vintage: 2019 }, match: "partial", wines: ["planB19"], among: "planB" },
  { says: "the plan a 2018", input: { query: "the plan a", vintage: 2018 }, match: "partial", wines: ["planA18"], among: "plans" },
  // Review probe 2: a weaker name match never displaces the wine named in full.
  { says: "Pinot Noir 2019", input: { query: "Pinot Noir", vintage: 2019 }, match: "partial", wines: PINOTS, among: "pinots" },
  // changed: exact to partial. "Noir Estate Pinot Gris" holds both words, so it is a rival.
  { says: "Pinot Noir", input: { query: "Pinot Noir" }, match: "partial", wines: PINOTS, among: "pinots" },
  { says: "Sec 2019", input: { query: "Sec", vintage: 2019 }, match: "partial", wines: SECS, among: "secs" },
  // Review probe 3: one number claims one thing once.
  { says: "Cuvée 2000 2000", input: { query: "Cuvée 2000", vintage: 2000 }, match: "partial", wines: ["cuvee1999"], among: "cuvee1999" },
  // changed: partial to exact (round-3 design), then exact to close (fallback round). A repeated word adds nothing.
  { says: "Lot 28 28", input: { query: "Lot 28 28" }, match: "close", wines: ["lot28"], among: "lot28" },
  // Review probe 4: a grouped size typed into the query is name words, and both wines hold some of them.
  { says: "Brut,1,500ml", input: { query: "Brut,1,500ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  { says: "Brut 1\u202f500 ml", input: { query: "Brut 1\u202f500 ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  { says: "Brut 1.500ml", input: { query: "Brut 1.500ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  { says: "Brut 1 500ml", input: { query: "Brut 1 500ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  // changed: exact to partial. "Brut 1" holds every word of "Brut", so it is a rival whatever the size.
  { says: "Brut 1500ml", input: { query: "Brut", volumeMl: 1500 }, match: "partial", wines: BRUTS, among: "bruts" },
  // Review probe 5: two wines named "Rosé" are rivals whatever the package. changed: both rows exact to partial.
  { says: "Rosé can", input: { query: "Rosé", packageKind: "can" }, match: "partial", wines: ROSES, among: "roses" },
  { says: "Rosé bottle", input: { query: "Rosé", packageKind: "bottle" }, match: "partial", wines: ROSES, among: "roses" },
  { says: "Can Estate Rosé", input: { query: "Can Estate Rosé" }, match: "partial", wines: ROSES, among: "roses" },
  { says: "rosé bag in box", input: { query: "rosé", packageKind: "bag_in_box" }, match: "partial", wines: ROSES, among: "roses" },
  // changed: partial to exact (round-3 design), then exact to close (fallback round). "can" in the query is a name word.
  { says: "can", input: { query: "can" }, match: "close", wines: ["canNamed"], among: "canOrCanned" },
  // Review warnings: a rival is found at every level; a bare unit is a word.
  // changed: partial to close. A slip is no rival; close still makes the model confirm.
  { says: "Madeirra 1890", input: { query: "Madeirra", vintage: 1890 }, match: "close", wines: ["madeiraAged"], among: "madeiras" },
  { says: "Madeira 1890", input: { query: "Madeira", vintage: 1890 }, match: "partial", wines: MADEIRAS, among: "madeiras" },
  // changed: exact to partial. "Madeira" is part of "Madeira 1890", so the two wines are rivals.
  { says: "Madeira 1890 1900", input: { query: "Madeira 1890", vintage: 1900 }, match: "partial", wines: MADEIRAS, among: "madeiras" },
  { says: "Brut CL 2019", input: { query: "Brut CL", vintage: 2019 }, match: "partial", wines: CL, among: "cl" },
  // changed: exact to partial. "Brut CL" holds every word of "Brut", so it is a rival.
  { says: "Brut 2019", input: { query: "Brut", vintage: 2019 }, match: "partial", wines: CL, among: "cl" },
  // Round 2 review: any gap between digit groups, typed into the query, leaves both wines as rivals.
  { says: "Brut 1\uff0c500ml", input: { query: "Brut 1\uff0c500ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  { says: "Brut 1\u3000500ml", input: { query: "Brut 1\u3000500ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  { says: "Brut 1\u2018500ml", input: { query: "Brut 1\u2018500ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  { says: "Brut 1\t500ml", input: { query: "Brut 1\t500ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  { says: "Brut 1 500-ml", input: { query: "Brut 1 500-ml" }, match: "partial", wines: BRUTS, among: "bruts" },
  // changed: exact to partial. Full-width text folds to "Brut", and "Brut 1" holds that word.
  { says: "Ｂｒｕｔ １５００ｍｌ", input: { query: "Ｂｒｕｔ", volumeMl: 1500 }, match: "partial", wines: BRUTS, among: "bruts" },
  // Round 2 review: two wines with the same words are two wines, both listed.
  { says: "synthetic estate reserve", input: { query: "synthetic estate reserve" }, match: "partial", wines: ["splitProducer", "splitWine"], among: "sameWords" },
  { says: "rose", input: { query: "rose" }, match: "partial", wines: ["roseAccent", "rosePlain"], among: "rosesSameProducer" },
  { says: "rosé", input: { query: "rosé" }, match: "partial", wines: ["roseAccent", "rosePlain"], among: "rosesSameProducer" },
  // Round 2 review: a wine name with no word in it is found from the producer alone, as close.
  { says: "synthetic estate", input: { query: "synthetic estate" }, match: "close", wines: ["dash"], among: "dash" },
  // Round 3: the space between a number and its letters never tells two wines apart.
  { says: "lot 50 cl", input: { query: "lot 50 cl", volumeMl: 500 }, match: "partial", wines: ["lot50Spaced", "lot50"], among: "spacedUnit" },
  { says: "lot 50cl", input: { query: "lot 50cl" }, match: "partial", wines: ["lot50Spaced", "lot50"], among: "spacedUnit" },
];

const outcome = async (entry: Case) => {
  const found = await lookup(rowsOf(entry.among ?? "cellar"), entry.input).catch((error: { code?: string }) => ({ match: `refused ${error.code}`, wines: [] }));
  return { match: found.match, wines: found.wines };
};
const expected = (entry: Case) => ({ match: entry.match, wines: [...entry.wines].sort() });

describe("catalog_search eval", () => {
  it("expects no row to answer exact", () => {
    expect(CASES.filter((entry) => entry.match === "exact").map((entry) => entry.says)).toEqual([]);
  });

  it.each(CASES)("\"$says\" is $match", async (entry) => {
    expect(await outcome(entry)).toEqual(expected(entry));
  });

  it("passes every case", async () => {
    const failed: string[] = [];
    for (const entry of CASES) if (JSON.stringify(await outcome(entry)) !== JSON.stringify(expected(entry))) failed.push(entry.says);
    expect({ passed: CASES.length - failed.length, of: CASES.length, failed }).toEqual({ passed: CASES.length, of: CASES.length, failed: [] });
  });
});
