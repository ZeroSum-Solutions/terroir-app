import { describe, expect, it } from "vitest";
import { EXACT, matchName, NO_MATCH, nameIndex, WORD_START } from "./name-match";
import { wine } from "./wines.test-helper";

describe("a short number in a wine search", () => {
  const index = nameIndex(wine(1, { producerName: "Bin 20 Cellars", wineName: "Hill Red" }));
  const other = nameIndex(wine(2, { wineName: "Hill Red" }));

  it("is never the start of a vintage or a size", () => {
    expect(matchName(other, { word: "2020" })).toBe(EXACT);
    for (const word of ["2", "20", "75"]) expect(matchName(other, { word })).toBe(NO_MATCH);
  });

  it("still finds a name that has it as a word, and words still match by their start", () => {
    expect(matchName(index, { word: "20" })).toBe(EXACT);
    expect(matchName(other, { word: "hil" })).toBe(WORD_START);
  });
});
