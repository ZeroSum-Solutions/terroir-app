import { describe, expect, it } from "vitest";
import { readingTime } from "./reading-time";
import { describeVintage, describeVolume, keptRows, parseVintage, parseVolume, parseWineList, splitRow, wineIdentity } from "./wine-csv";

describe("wine list reading", () => {
  it("reads a comma list with quoted values, and skips a header row", () => {
    const parsed = parseWineList([
      "Producer,Wine,Vintage,Size",
      "Domaine Example,Village Rouge,2020,750 ml",
      "\"Maison \"\"Test\"\"\",\"Blanc, Old Vines\",,",
    ].join("\n"));
    expect(parsed.problems).toEqual([]);
    expect(parsed.wines.map((wine) => wine.line)).toEqual([
      { producer: "Domaine Example", wine: "Village Rouge", vintageKind: "year", vintageYear: 2020, volumeMl: 750 },
      { producer: "Maison \"Test\"", wine: "Blanc, Old Vines", vintageKind: "unknown", volumeMl: 750 },
    ]);
    expect(parsed.wines.map((wine) => wine.assumedSize)).toEqual([false, true]);
    expect(parsed.wines.map((wine) => wine.row)).toEqual([2, 3]);
  });

  it("reads a spreadsheet copy separated by tabs, with commas inside its cells", () => {
    const parsed = parseWineList("Producer\tWine\tVintage\tSize\r\nExample Estate\tReserve, Dry\tNV\t1.5L\r\nDomaine Example\tRouge\t2020\t");
    expect(parsed.problems).toEqual([]);
    expect(parsed.wines.map((wine) => [wine.row, wine.line])).toEqual([
      [2, { producer: "Example Estate", wine: "Reserve, Dry", vintageKind: "non_vintage", volumeMl: 1500 }],
      [3, { producer: "Domaine Example", wine: "Rouge", vintageKind: "year", vintageYear: 2020, volumeMl: 750 }],
    ]);
  });

  it("never saves a row whose columns it can't tell apart, and says which row and why", () => {
    const comma = parseWineList([
      "Domaine Example,\"Cuvée,2019,1500",
    ].join("\n"));
    expect(comma.wines).toEqual([]);
    expect(comma.problems).toEqual([{ row: 1, text: "Domaine Example,\"Cuvée,2019,1500", retry: true, reason: "A quote mark is not closed, so the columns can't be told apart. Close the quote or remove it." }]);

    const strayTab = parseWineList("Domaine Example,Village\tRouge,2020,1500\nOther House,Blanc,2021,750");
    expect(strayTab.wines).toEqual([]);
    expect(strayTab.problems.map((problem) => [problem.row, problem.reason])).toEqual([
      [1, "The list is separated by tabs, but this row also has commas, so the columns can't be told apart. Use tabs between all four columns, or add this wine by typing it in."],
      [2, "The list is separated by tabs, but this row also has commas, so the columns can't be told apart. Use tabs between all four columns, or add this wine by typing it in."],
    ]);

    const laterTab = parseWineList("Domaine Example,Rouge,2020,750\nOther House,Village\tBlanc,2021,750");
    expect(laterTab.wines.map((wine) => wine.row)).toEqual([1]);
    expect(laterTab.problems.map((problem) => [problem.row, problem.reason])).toEqual([
      [2, "This row has a tab between values, but the list is separated by commas. Use one or the other."],
    ]);

    const afterQuote = parseWineList("\"Les Clos\" Grand Cru,Rouge,2020,750");
    expect(afterQuote.wines).toEqual([]);
    expect(afterQuote.problems[0].reason).toBe("There is text after a closing quote mark, so the columns can't be told apart. Put the whole value inside the quotes.");
  });

  it("keeps a quoted value that runs over lines in one row, and never reads its second line as a wine", () => {
    const parsed = parseWineList("\"Domaine\nExample\",Rouge,2020,750\nNext House,Blanc,2021,750");
    expect(parsed.wines.map((wine) => [wine.row, wine.line.producer])).toEqual([[3, "Next House"]]);
    expect(parsed.problems).toEqual([{ row: 1, text: "\"Domaine\nExample\",Rouge,2020,750", retry: true, reason: "A value runs over more than one line. Put it on one line." }]);
    const unclosed = parseWineList("A,Red,2019,750\nB,\"White,2019,750\nC,Rose,2019,750");
    expect(unclosed.wines.map((wine) => wine.row)).toEqual([1]);
    expect(unclosed.problems.map((problem) => [problem.row, problem.text])).toEqual([[2, "B,\"White,2019,750\nC,Rose,2019,750"]]);
  });

  it("keeps every unusable row with its reason and never drops one silently", () => {
    const parsed = parseWineList([
      "A,Red,2019,750",
      ",Missing producer,2019,750",
      "B,,2019,750",
      "C,White,19,750",
      "D,Rose,2019,huge",
      "E,Sparkling,2019,750,extra",
      "a,red,2019,750ml",
      "",
    ].join("\n"));
    expect(parsed.wines).toHaveLength(1);
    expect(parsed.problems.map((problem) => problem.retry)).toEqual([true, true, true, true, true, false]);
    expect(parsed.problems.map((problem) => [problem.row, problem.reason])).toEqual([
      [2, "The producer is missing."],
      [3, "The wine name is missing."],
      [4, "\"19\" is not a vintage. Use a year such as 2019, or NV."],
      [5, "\"huge\" is not a bottle size. Use a size such as 750 ml or 1.5 L."],
      [6, "Has more than four columns. Use producer, wine, vintage, bottle size."],
      [7, "Same wine as row 1 of this paste. It is added once."],
    ]);
  });

  it("reads kept rows a second time exactly as it did the first", () => {
    const again = (text: string) => {
      const read = parseWineList(text);
      const kept = keptRows(read);
      const second = parseWineList(kept.paste);
      expect(second.wines).toEqual([]);
      expect(second.problems.map(({ row, text: raw, reason }) => [row, raw, reason]))
        .toEqual(kept.problems.filter((item) => item.retry).map(({ row, text: raw, reason }) => [row, raw, reason]));
      return kept;
    };
    // A missing producer in a spreadsheet copy: the leading tab is the empty column.
    expect(again("Domaine A\tRouge\t2020\t750\n\tVillage Blanc\t2021\t750").paste).toBe("Producer\tWine\tVintage\tSize\n\tVillage Blanc\t2021\t750");
    // Rows without a tab in a tab list stay refused, whichever comes first.
    expect(again("Domaine A\tRouge\t2020\t750\nMaison B, Chablis").paste).toBe("Producer\tWine\tVintage\tSize\nMaison B, Chablis");
    again("Domaine A\tRouge\t2020\t750\nMaison B, Chablis\nC\tBlanc\t20\t750\t");
    // A stray tab in a comma list never turns the rest into a tab list.
    again("A,Red,2019,750\nB,Village\tBlanc,2021,750\nC,,2020,750");
    // Rows that run over lines keep their place, and a repeat is reported without being kept.
    const kept = again("A,Red,2019,750\n\"B\r\nTwo\",White,2020,750\na,red,2019,750\nC,,2020,750\nD,\"Rose,2020,750\nE,Gris,2020,750");
    expect(kept.problems.map((item) => item.row)).toEqual([2, 0, 4, 5]);
    expect(keptRows(parseWineList("A,Red,2019,750\na,red,2019,750")).paste).toBe("");
  });

  it("refuses control characters and names over 200 characters", () => {
    const parsed = parseWineList(`A,${"x".repeat(201)},2019,750\nB,Bad\u0007name,2019,750`);
    expect(parsed.wines).toEqual([]);
    expect(parsed.problems.map((problem) => problem.reason)).toEqual([
      "A name is too long or has characters that can't be saved.",
      "A name is too long or has characters that can't be saved.",
    ]);
  });

  it("flags more than 200 wines instead of cutting the list", () => {
    const text = Array.from({ length: 201 }, (_, index) => `Producer ${index},Wine,2019,750`).join("\n");
    const parsed = parseWineList(text);
    expect(parsed.wines).toHaveLength(201);
    expect(parsed.tooMany).toBe(true);
  });

  it("reads vintages and sizes in the ways people write them", () => {
    expect(parseVintage("n/v")).toEqual({ vintageKind: "non_vintage" });
    expect(parseVintage("")).toEqual({ vintageKind: "unknown" });
    expect(parseVintage("1799")).toBeNull();
    expect(parseVolume("75cl")).toBe(750);
    expect(parseVolume("1,5 l")).toBe(1500);
    expect(parseVolume("1,500 ml")).toBe(1500);
    expect(parseVolume("0,375 l")).toBe(375);
    expect(parseVolume("1,500 l")).toBe(1500);
    expect(parseVolume("1,500")).toBe(1500);
    expect(parseVolume("100,000 ml")).toBe("invalid");
    expect(parseVolume("1,5,0 l")).toBe("invalid");
    expect(parseVolume("3")).toBe(3000);
    expect(parseVolume("375")).toBe(375);
    expect(parseVolume("")).toBeNull();
    expect(parseVolume("40")).toBe("invalid");
    expect(parseVolume("10ml")).toBe("invalid");
    expect(splitRow("a, b ,c")).toEqual(["a", "b", "c"]);
    expect(wineIdentity({ producer: "Clos  Test", wine: " Rouge", vintageKind: "unknown", volumeMl: 750 }))
      .toBe(wineIdentity({ producer: "clos test", wine: "Rouge ", vintageKind: "unknown", volumeMl: 750 }));
    expect(describeVintage({ vintageKind: "year", vintageYear: 2015 })).toBe("2015");
    expect(describeVintage({ vintageKind: "unknown" })).toBe("Vintage not known");
    expect(describeVolume(1500)).toBe("1.5 L");
    expect(describeVolume(375)).toBe("375 ml");
  });
});

describe("reading time", () => {
  const now = new Date("2026-12-22T19:00:00Z");
  it("reads as the venue does, never as ISO or UTC", () => {
    expect(readingTime("2026-12-22T18:42:00Z", now, "en-US", "UTC")).toBe("Today, 6:42 PM");
    expect(readingTime("2026-12-21T09:05:00Z", now, "en-US", "UTC")).toBe("Yesterday, 9:05 AM");
    expect(readingTime("2026-03-04T18:42:00Z", now, "en-US", "UTC")).toBe("Mar 4, 6:42 PM");
    expect(readingTime("2025-03-04T18:42:00Z", now, "en-US", "UTC")).toBe("Mar 4, 2025, 6:42 PM");
    expect(readingTime("not a date", now, "en-US", "UTC")).toBe("");
  });
  it("uses the reader's time zone for the day", () => {
    expect(readingTime("2026-12-22T03:00:00Z", now, "en-US", "America/Los_Angeles")).toBe("Yesterday, 7:00 PM");
  });
});
