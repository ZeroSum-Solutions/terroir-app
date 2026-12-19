import { describe, expect, it } from "vitest";

import { searchCatalog, searchWords } from "./catalog-search";
import { catalogEntry, id } from "./fixtures.test-helper";

/**
 * Whatever sits between two words, they stay two words and the lookup lists
 * both packages, never exact. The lookup splits at any character that is not
 * a letter, digit or mark, so every such character, and any run of them, may
 * stand between "1" and "500". The eval's BRUTS catalog: "Brut 1" in 500 ml
 * and "Brut" in 1500 ml. A size typed into the query is name words, and both
 * wines' words are among "Brut 1{gap}500ml", so both are candidates.
 */
const wine = (n: number, wineName: string, volumeMl: number) => catalogEntry(n, { approvalId: id(800 + n), packageId: id(200 + n),
  wineId: id(100 + n), producerName: "Synthetic Estate", wineName, vintageKind: "non_vintage", vintageYear: null, volumeMl, packageKind: "bottle" });
const BRUTS = [wine(26, "Brut 1", 500), wine(27, "Brut", 1500)];

/** Every BMP character the word split treats as a gap (no surrogate halves). */
const GAP_CHARACTERS: string[] = [];
for (let code = 0; code <= 0xffff; code += 1) {
  if (code >= 0xd800 && code <= 0xdfff) continue;
  const character = String.fromCharCode(code);
  if (!/[\p{L}\p{N}\p{M}]/u.test(character)) GAP_CHARACTERS.push(character);
}
/** Runs of gap characters, a lone surrogate half, gap characters outside the BMP (a wine glass, a tag space), and a sign that folds to letters. */
const RUNS = [", ", " - ", "  ", "\t", " \u200b", "\u00a0\u00a0", "._", "\u3001 ", "\ud800", "\udc00", "\u{1f377}", "\u{e0020}", "\u33b5"];
const GAPS = [...GAP_CHARACTERS, ...RUNS];
const shown = (gap: string) => [...gap].map((character) => `U+${character.codePointAt(0)!.toString(16).padStart(4, "0")}`).join(" ");

/** A gap that folds to no letter, digit or mark. A few signs fold to letters ("\u33b5" is "nV") and so join the words. */
const plainGap = (gap: string) => !/[\p{L}\p{N}\p{M}]/u.test(gap.normalize("NFKD"));

/**
 * The gaps for which the lookup answers exact, or, for a plain gap, leaves
 * out one of the two packages. A gap that folds to letters changes the words;
 * whether the other package is still listed then is search quality, not asserted.
 */
function exactFor(query: (gap: string) => string, fields: { volumeMl?: number } = {}): string[] {
  return GAPS.filter((gap) => {
    const found = searchCatalog(BRUTS, { query: query(gap), ...fields });
    return String(found.match) === "exact" || (plainGap(gap) && found.rows.length !== BRUTS.length);
  }).map(shown);
}

describe("catalog_search: separators", () => {
  it("never picks one package for a size typed into the query, whatever separates the digit groups", () => {
    expect(GAP_CHARACTERS.length).toBeGreaterThan(1000);
    expect(exactFor((gap) => `Brut 1${gap}500ml`)).toEqual([]);
    expect(exactFor((gap) => `Brut 1${gap}500ml`, { volumeMl: 1500 })).toEqual([]);
    expect(exactFor((gap) => `Brut 1${gap}500ml`, { volumeMl: 500 })).toEqual([]);
  });

  it("never picks one package for a size typed into the query, whatever separates the number from its unit", () => {
    expect(exactFor((gap) => `Brut 1 500${gap}ml`)).toEqual([]);
  });

  it("never picks one package when the name words are split by any gap, whatever the size field says", () => {
    expect(exactFor((gap) => `Brut${gap}1`, { volumeMl: 500 })).toEqual([]);
    expect(exactFor((gap) => `Brut${gap}1`)).toEqual([]);
  });

  it("splits two words at every gap that folds to no letter or digit, and reads them the same whatever the gap", () => {
    const plain = GAP_CHARACTERS.filter(plainGap);
    expect(plain.length).toBeGreaterThan(1000);
    const wrong = plain.filter((gap) => searchWords(`Brut${gap}Nature`).join(" ") !== "brut nature").map(shown);
    expect(wrong).toEqual([]);
  });

  it.each([
    ["full-width comma", "Brut 1\uff0c500ml"],
    ["figure space", "Brut 1\u2007500ml"],
    ["ideographic space", "Brut 1\u3000500ml"],
    ["left single quote", "Brut 1\u2018500ml"],
    ["tab", "Brut 1\t500ml"],
    ["double space", "Brut 1  500ml"],
    ["hyphen before the unit", "Brut 1 500-ml"],
  ])("a size with a %s typed into the query is partial and lists both packages", (_name, query) => {
    const found = searchCatalog(BRUTS, { query });
    expect({ match: found.match, rows: found.rows.map((row) => `${row.wineName}/${row.volumeMl}`).sort() })
      .toEqual({ match: "partial", rows: ["Brut 1/500", "Brut/1500"] });
  });

  it("reads full-width letters and digits as their plain forms, in a query and in a name", () => {
    expect(searchCatalog(BRUTS, { query: "Ｂｒｕｔ １" })).toEqual(searchCatalog(BRUTS, { query: "Brut 1" }));
    const wide = wine(40, "Ｃｕｖｅｅ ４２", 750);
    // changed: exact to close (fallback round).
    expect(searchCatalog([wide], { query: "cuvee 42" })).toEqual({ match: "close", rows: [wide] });
  });
});
