import { describe, expect, it } from "vitest";
import { readingTime } from "./reading-time";
import { describeVintage, describeVolume, parseVintage, parseVolume, parseWineList, splitRow } from "./wine-csv";

describe("wine list reading", () => {
  it("reads commas, tabs and quoted values, and skips a header row", () => {
    const parsed = parseWineList([
      "Producer,Wine,Vintage,Size",
      "Domaine Example,Village Rouge,2020,750 ml",
      "Example Estate\tReserve, Dry\tNV\t1.5L",
      "\"Maison \"\"Test\"\"\",\"Blanc, Old Vines\",,",
    ].join("\n"));
    expect(parsed.problems).toEqual([]);
    expect(parsed.wines.map((wine) => wine.line)).toEqual([
      { producer: "Domaine Example", wine: "Village Rouge", vintageKind: "year", vintageYear: 2020, volumeMl: 750 },
      { producer: "Example Estate", wine: "Reserve, Dry", vintageKind: "non_vintage", volumeMl: 1500 },
      { producer: "Maison \"Test\"", wine: "Blanc, Old Vines", vintageKind: "unknown", volumeMl: 750 },
    ]);
    expect(parsed.wines.map((wine) => wine.assumedSize)).toEqual([false, false, true]);
    expect(parsed.wines.map((wine) => wine.row)).toEqual([2, 3, 4]);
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
    expect(parsed.problems.map((problem) => [problem.row, problem.reason])).toEqual([
      [2, "The producer is missing."],
      [3, "The wine name is missing."],
      [4, "\"19\" is not a vintage. Use a year such as 2019, or NV."],
      [5, "\"huge\" is not a bottle size. Use a size such as 750 ml or 1.5 L."],
      [6, "Has more than four columns. Use producer, wine, vintage, bottle size."],
      [7, "Same wine as row 1."],
    ]);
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
    expect(parseVolume("3")).toBe(3000);
    expect(parseVolume("375")).toBe(375);
    expect(parseVolume("")).toBeNull();
    expect(parseVolume("40")).toBe("invalid");
    expect(parseVolume("10ml")).toBe("invalid");
    expect(splitRow("a, b ,c")).toEqual(["a", "b", "c"]);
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
