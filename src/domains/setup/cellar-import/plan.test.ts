import { describe, expect, it } from "vitest";
import { CELLAR_HEADINGS, workbook, zip } from "@/test/fixtures/workbook";
import { cellarBatches, cellarLineSchema, importCellarRequestSchema, type CellarLine } from "./contract";
import { minorUnits, planCellar, readCellarFile, renameProducer, type PlanLine } from "./plan";
import { numberText } from "./xlsx";

const file = (content: BlobPart, name = "cellar.xlsx") => new File([content], name);
const plan = async (content: BlobPart, name?: string, currency = "USD") => planCellar(await readCellarFile(file(content, name)), currency);
const sheet = (...rows: (string | number | null)[][]) => plan(workbook([CELLAR_HEADINGS, ...rows]));
const line = (more: Partial<PlanLine> = {}): PlanLine => ({ row: 2, producer: "Exemple", wine: "Rouge", vintageKind: "year", vintageYear: 2015, volumeMl: 750, bottles: 1, costMinor: null, full: "Exemple Rouge", sure: false, assumedSize: false, notes: [], ...more });

describe("a cellar sheet", () => {
  it("reads every row as the sheet has it", async () => {
    const result = await sheet(
      [2015, 1.5, "Domaine Exemple Chablis", 6, 33.340000000000003, 200.04],
      [2016, null, "Domaine Exemple Pommard", 12, 100, 1200],
      ["NV", "375ml", "Domaine Exemple Volnay & Fils", 1, 0.1, 0.1],
    );
    expect(result).toMatchObject({ sheet: "Cellar", unread: [], leftOut: [], repeats: 0, hasBottles: true, hasCost: true });
    expect(result.lines.map(({ row, producer, wine, vintageKind, vintageYear, volumeMl, bottles, costMinor, assumedSize }) => [row, producer, wine, vintageKind, vintageYear, volumeMl, bottles, costMinor, assumedSize])).toEqual([
      [2, "Domaine Exemple", "Chablis", "year", 2015, 1500, 6, "3334", false],
      [3, "Domaine Exemple", "Pommard", "year", 2016, 750, 12, "10000", true],
      [4, "Domaine Exemple", "Volnay & Fils", "non_vintage", undefined, 375, 1, "10", false],
    ]);
    expect(result.lines.flatMap((item) => item.notes)).toEqual([]);
  });

  it("says what it read differently, and never drops a row without a word", async () => {
    const result = await sheet(
      [2015, null, "Domaine Exemple Chablis", 0.9, 10, 9], [2015, null, "Domaine Exemple Pommard", 6, 10, 10],
      [2015, null, "Domaine Exemple Volnay", 0, 10, 0], [2015, null, "Domaine Exemple Meursault", "some", null, null],
      ["old", null, "Domaine Exemple Beaune", 1, 10.005, null], [2015, null, null, 4, 10, 40], [2015, "huge", "Domaine Exemple Corton", 1, 1, 1],
      [null, null, null, null, null, null],
    );
    expect(result.lines.map((item) => [item.row, item.bottles, item.notes.map((note) => note.kind)])).toEqual([
      [2, 0, ["part_bottle"]], [3, 6, ["total_differs"]], [4, 0, ["no_bottles"]], [5, 0, ["bottles_unread", "no_cost"]], [6, 1, ["vintage_unread", "cost_rounded"]],
    ]);
    expect(result.leftOut.map((item) => item.row)).toEqual([7, 8]);
  });

  it("counts a wine that stands on two rows and keeps both", async () => {
    const result = await sheet([2015, null, "Domaine Exemple Chablis", 6, 10, 60], [2015, null, "Domaine Exemple Chablis", 3, 12, 36]);
    expect(result.repeats).toBe(1);
    expect(result.lines.map((item) => item.costMinor)).toEqual(["1000", "1200"]);
  });

  it.each([
    ["commas", "producer,name,vintage,size_ml,quantity,unit_cost,bin\nDomaine Exemple,\"Rouge, vieux\",2015,1500,6,\"1,234.50\",A1\n", "utf8"],
    ["semicolons", "producer;name;vintage;size_ml;quantity;unit_cost;bin\nDomaine Exemple;\"Rouge, vieux\";2015;1500;6;1234,50;A1\n", "utf8"],
    ["tabs in UTF-16", "\ufeffproducer\tname\tvintage\tsize_ml\tquantity\tunit_cost\tbin\nDomaine Exemple\tRouge, vieux\t2015\t1500\t6\t1234.50\tA1\n", "utf16le"],
  ] as const)("reads a text file with %s", async (_what, text, encoding) => {
    const result = await plan(new Uint8Array(Buffer.from(text, encoding)), "cellar.csv");
    expect(result.unread).toEqual(["bin"]);
    expect(result.lines[0]).toMatchObject({ row: 2, producer: "Domaine Exemple", wine: "Rouge, vieux", vintageYear: 2015, volumeMl: 1500, bottles: 6, costMinor: "123450", sure: true, full: null });
  });

  it("keeps Windows letters", async () => {
    expect((await plan(new Uint8Array(Buffer.from("producer,wine\nCh\u00e2teau Exemple,Cuv\u00e9e", "latin1")), "a.csv")).lines[0]).toMatchObject({ producer: "Château Exemple", wine: "Cuvée" });
  });

  it.each([
    ["no headings", workbook([["Just", "words"], ["and", "more"]]), "a.xlsx", "No row names the columns."],
    ["only headings", workbook([CELLAR_HEADINGS]), "a.xlsx", "There are no wines under the headings"],
    ["a broken workbook", new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), "a.xlsx", "can't be opened"],
    ["another zip", zip({ "readme.txt": "hello" }), "a.xlsx", "can't be opened"],
    ["an old workbook", new Uint8Array([0xd0, 0xcf]), "a.xls", "reads .xlsx and CSV"],
    ["a picture", new Uint8Array([0xff, 0xd8, 0, 0, 1]), "a.csv", "isn't a list Terroir can read"],
    ["over 5 MB", new Uint8Array(5 * 1024 * 1024 + 1), "a.csv", "over 5 MB"],
  ])("refuses %s in plain words", async (_what, content, name, words) => {
    await expect(plan(content as BlobPart, name)).rejects.toThrow(words);
  });

  it("reads 1,300 rows in well under a second", async () => {
    const places = ["Chablis", "Pommard", "Volnay", "Meursault"];
    const rows = Array.from({ length: 1_300 }, (_, index) => [2000 + index % 20, null, `Domaine Exemple${String.fromCharCode(97 + index % 26)} ${places[index % 4]}`, 6, 10, 60]);
    const started = performance.now();
    expect((await sheet(...rows)).lines).toHaveLength(1_300);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

it("turns a cost into the currency's smallest unit by its digits", () => {
  expect(minorUnits("1234.5", 2)).toEqual({ minor: BigInt(123_450), rounded: false });
  expect(minorUnits("0.29", 2)).toEqual({ minor: BigInt(29), rounded: false });
  expect(minorUnits("10.005", 2)).toEqual({ minor: BigInt(1_001), rounded: true });
  expect(minorUnits("1500", 0)).toEqual({ minor: BigInt(1_500), rounded: false });
  expect(numberText("33.340000000000003")).toBe("33.34");
});

describe("a producer put right by hand", () => {
  it("moves the words between producer and wine, on every line that has that producer", () => {
    const lines = [line({ producer: "Exemple Grand", wine: "Vin", full: "Exemple Grand Vin" }), line({ row: 3, producer: "Exemple Grand", wine: "Blanc", full: "Exemple Grand Blanc" }), line({ row: 4, producer: "Autre" })];
    expect(renameProducer(lines, "Exemple Grand", " exemple ").map((item) => [item.producer, item.wine, item.sure])).toEqual([["exemple", "Grand Vin", true], ["exemple", "Grand Blanc", true], ["Autre", "Rouge", false]]);
  });
  it("keeps the wine when the new name isn't how the sheet starts, and ignores an empty one", () => {
    expect(renameProducer([line()], "Exemple", "Domaine Autre")[0]).toMatchObject({ producer: "Domaine Autre", wine: "Rouge" });
    const lines = [line()];
    expect(renameProducer(lines, "Exemple", "  ")).toBe(lines);
  });
});

describe("what is sent", () => {
  const sent = (row: number, more: Partial<CellarLine> = {}): CellarLine => ({ row, producer: "Exemple", wine: "Rouge", vintageKind: "unknown", volumeMl: 750, bottles: 1, costMinor: null, ...more });
  it("cuts a cellar into sends of at most 200 rows and 90 KB, in order and complete", () => {
    const lines = Array.from({ length: 1_307 }, (_, index) => sent(index + 2));
    const batches = cellarBatches(lines);
    expect(batches.map((batch) => batch.length)).toEqual([200, 200, 200, 200, 200, 200, 107]);
    expect(batches.flat()).toEqual(lines);
    const long = cellarBatches(Array.from({ length: 200 }, (_, index) => sent(index + 2, { wine: "é".repeat(400) })));
    expect(long.length).toBeGreaterThan(1);
    expect(Math.max(...long.map((batch) => new TextEncoder().encode(JSON.stringify(batch)).length))).toBeLessThan(91_000);
  });
  it("cleans the file name and refuses a row twice", () => {
    const body = { businessId: "00000000-0000-4000-8000-000000000001", venueId: "00000000-0000-4000-8000-000000000002", fileSha256: "a".repeat(64), fileName: " a\u0007b.xlsx ", currency: "USD", lines: [sent(2)] };
    expect(importCellarRequestSchema.parse(body).fileName).toBe("a b.xlsx");
    expect(importCellarRequestSchema.parse({ ...body, fileName: "\u0000" }).fileName).toBe("Cellar list");
    expect(importCellarRequestSchema.safeParse({ ...body, lines: [sent(2), sent(2)] }).success).toBe(false);
    expect(cellarLineSchema.safeParse(sent(2, { vintageYear: 2015 })).success).toBe(false);
    expect(cellarLineSchema.safeParse(sent(2, { costMinor: "10000000001" })).success).toBe(false);
  });
});
