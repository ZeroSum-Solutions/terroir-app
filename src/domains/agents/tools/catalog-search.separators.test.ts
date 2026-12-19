import { describe, expect, it } from "vitest";

import { searchCatalog } from "./catalog-search";
import { catalogEntry, id } from "./fixtures.test-helper";

/**
 * A grouped number reads two ways whatever sits between its digit groups.
 * The lookup splits words at any character that is not a letter, digit or
 * mark, so every such character, and any run of them, may stand between
 * "1" and "500". The eval's BRUTS catalog: "Brut 1" in 500 ml and "Brut" in
 * 1500 ml. "Brut 1{gap}500ml" fits both, so it must never pick one.
 */
const wine = (n: number, wineName: string, volumeMl: number) => catalogEntry(n, { approvalId: id(800 + n), packageId: id(200 + n),
  wineId: id(100 + n), producerName: "Synthetic Estate", wineName, vintageKind: "non_vintage", vintageYear: null, volumeMl, packageKind: "bottle" });
const BRUTS = [wine(26, "Brut 1", 500), wine(27, "Brut", 1500)];

/**
 * Every BMP character the word split treats as a gap (no surrogate halves),
 * but one: "\u33b5" folds to the letters "nv", so "Brut 1\u33b5500ml" says
 * "Brut 1 NV 500ml" and is checked on its own below.
 */
const NOT_A_GAP = "\u33b5";
const GAP_CHARACTERS: string[] = [];
for (let code = 0; code <= 0xffff; code += 1) {
  if (code >= 0xd800 && code <= 0xdfff) continue;
  const character = String.fromCharCode(code);
  if (!/[\p{L}\p{N}\p{M}]/u.test(character) && character !== NOT_A_GAP) GAP_CHARACTERS.push(character);
}
/** Runs of gap characters, a lone surrogate half, and gap characters outside the BMP (a wine glass, a tag space). */
const RUNS = [", ", " - ", "  ", "\t", " \u200b", "\u00a0\u00a0", "._", "\u3001 ", "\ud800", "\udc00", "\u{1f377}", "\u{e0020}"];
const GAPS = [...GAP_CHARACTERS, ...RUNS];
const shown = (gap: string) => [...gap].map((character) => `U+${character.codePointAt(0)!.toString(16).padStart(4, "0")}`).join(" ");

function exactFor(query: (gap: string) => string): string[] {
  return GAPS.filter((gap) => searchCatalog(BRUTS, query(gap)).match === "exact").map(shown);
}

describe("catalog_search: grouped sizes", () => {
  it("never picks one package for a grouped size, whatever separates the digit groups", () => {
    expect(GAP_CHARACTERS.length).toBeGreaterThan(1000);
    expect(exactFor((gap) => `Brut 1${gap}500ml`)).toEqual([]);
  });

  it("reads the one character that folds to letters as those letters", () => {
    expect(searchCatalog(BRUTS, `Brut 1${NOT_A_GAP}500ml`)).toEqual(searchCatalog(BRUTS, "Brut 1 NV 500ml"));
    expect(searchCatalog(BRUTS, "Brut 1 NV 500ml")).toEqual({ match: "exact", rows: [BRUTS[0]] });
  });

  it("never picks one package for a grouped size, whatever separates the number from its unit", () => {
    expect(exactFor((gap) => `Brut 1 500${gap}ml`)).toEqual([]);
  });

  it.each([
    ["full-width comma", "Brut 1\uff0c500ml"],
    ["figure space", "Brut 1\u2007500ml"],
    ["ideographic space", "Brut 1\u3000500ml"],
    ["left single quote", "Brut 1\u2018500ml"],
    ["tab", "Brut 1\t500ml"],
    ["double space", "Brut 1  500ml"],
    ["hyphen before the unit", "Brut 1 500-ml"],
  ])("a grouped size with a %s is partial and lists both packages", (_name, query) => {
    const found = searchCatalog(BRUTS, query);
    expect({ match: found.match, rows: found.rows.map((row) => `${row.wineName}/${row.volumeMl}`).sort() })
      .toEqual({ match: "partial", rows: ["Brut 1/500", "Brut/1500"] });
  });

  it("still reads one whole size, and two numbers that cannot be one size, as before", () => {
    expect(searchCatalog(BRUTS, "Brut 1500ml")).toEqual({ match: "exact", rows: [BRUTS[1]] });
    expect(searchCatalog(BRUTS, "Brut 1 500 ml")).toMatchObject({ match: "partial" });
    const lot = wine(14, "Lot 389", 750);
    expect(searchCatalog([lot], "Lot 389 750ml")).toEqual({ match: "exact", rows: [lot] });
    expect(searchCatalog([lot], "Lot 389, 750ml")).toEqual({ match: "exact", rows: [lot] });
  });

  it("reads full-width letters and digits as their plain forms, in a query and in a name", () => {
    expect(searchCatalog(BRUTS, "Ｂｒｕｔ １５００ｍｌ")).toEqual({ match: "exact", rows: [BRUTS[1]] });
    expect(searchCatalog(BRUTS, "Brut １，５００ml")).toMatchObject({ match: "partial" });
    const wide = wine(40, "Ｃｕｖｅｅ ４２", 750);
    expect(searchCatalog([wide], "cuvee 42")).toEqual({ match: "exact", rows: [wide] });
  });
});
