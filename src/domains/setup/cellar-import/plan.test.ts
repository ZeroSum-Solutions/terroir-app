import { describe, expect, it } from "vitest";
import { CELLAR_HEADINGS, workbook, zip } from "@/test/fixtures/workbook";
import { cellarBatches, cellarLineSchema, importCellarRequestSchema, type CellarLine } from "./contract";
import { markFits, minorUnits, moneyIn, numberIn } from "./amounts";
import { planCellar, readCellarFile, renameProducer, type PlanLine } from "./plan";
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

  it("doesn't take a total under the list for a wine", async () => {
    const result = await plan("Wine,Quantity\nRouge,6\nBlanc,4\nTotal,10\nGrand total:,10\nTotal Eclipse,3\n", "a.csv");
    expect(result.lines.map((item) => [item.row, item.bottles])).toEqual([[2, 6], [3, 4], [6, 3]]);
    expect(result.leftOut.map((item) => item.row)).toEqual([4, 5]);
  });

  it("leaves out a row whose numbers may have moved, and saves no cost in another currency", async () => {
    const result = await plan("Wine,Quantity,Cost\nRouge,1,200,15\nBlanc,6,€12.50\nRouge,1,200,\nBrut,6,$12.50\n", "a.csv");
    expect(result.leftOut).toMatchObject([2, 4].map((row) => ({ row, reason: expect.stringContaining("more columns than the headings") })));
    expect(result.lines.map((item) => [item.row, item.costMinor, item.notes.map((note) => note.kind)])).toEqual([[3, null, ["cost_unread"]], [5, "1250", []]]);
    const blank = await plan("Wine,Quantity,Cost,,\nRouge,6,12.50,,\nBlanc,1,200,15,\n", "a.csv");
    expect([blank.lines.map((item) => item.row), blank.leftOut.map((item) => item.row)]).toEqual([[2], [3]]);
  });

  it("knows a total in the producer's column, and keeps a wine that only sounds like one", async () => {
    const result = await plan("Producer,Wine,Vintage,Quantity\nExemple,Rouge,2015,6\nTotal,,,6\nSubtotal,Total,,6\nSum,,,6\n,Total Qty,,6\nExemple,Total,,3\nSummit Exemple,Rouge,,2\n", "a.csv");
    expect(result.lines.map((item) => item.row)).toEqual([2, 7, 8]);
    expect(result.leftOut.map((item) => item.reason)).toEqual(Array(4).fill("This is a total of other rows, not a wine."));
  });

  it.each([["Cost (€)", "EUR"], ["Cost EUR", "EUR"], ["Cost EUR per bottle", "EUR"], ["Unit Cost (US$)", "USD"], ["Cost$", "USD"]])("reads the currency in the heading %s", async (name, code) => {
    const text = `Wine,Quantity,${name}\nRouge,6,12.50\n`;
    expect((await plan(text, "a.csv", code)).lines[0]).toMatchObject({ costMinor: "1250", notes: [] });
    expect((await plan(text, "a.csv", "GBP")).lines[0]).toMatchObject({ costMinor: null, notes: [{ kind: "cost_unread" }] });
  });

  it("says nothing of a currency before one is chosen", async () => {
    const result = planCellar(await readCellarFile(file("Wine,Quantity,Cost\nRouge,6,€12.505\n", "a.csv")), null);
    expect(result.lines[0].notes).toEqual([]);
  });

  it("finds the headings of a semicolon file under a title with commas, and takes its tabs for spaces", async () => {
    const result = await plan("Cellar, first floor, left, back\nWine;Quantity;Cost\nRouge\tVieux;6;12,50\n", "a.csv");
    expect(result.lines[0]).toMatchObject({ row: 3, bottles: 6, costMinor: "1250" });
    expect(`${result.lines[0].producer} ${result.lines[0].wine}`).toContain("Rouge");
  });

  it.each([["&quot;EUR&quot; #,##0.00", 164, null], ["[$CA$-1009]#,##0.00", 164, null], ["[$$-409]#,##0.00", 164, "1250"], ["&quot;$&quot;#,##0.00", 164, "1250"], ["0", 44, "1250"], ["0", 31, null]])("reads a cost in the cell format %s (%s)", async (code, format, cost) => {
    const words = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`;
    const result = await plan(zip({
      "xl/workbook.xml": '<workbook><sheets><sheet name="Red" r:id="a"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="a" Target="worksheets/1.xml"/></Relationships>',
      "xl/styles.xml": `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${code}"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="${format}"/></cellXfs></styleSheet>`,
      "xl/worksheets/1.xml": `<worksheet><sheetData><row r="1">${words("A1", "Wine")}${words("B1", "Cost")}</row><row r="2">${words("A2", "Rouge")}<c r="B2" s="1"><v>12.5</v></c></row></sheetData></worksheet>`,
    }));
    expect(result.lines[0].costMinor).toBe(cost);
  });

  it("reads a number that could mean two things as neither", async () => {
    const result = await plan("Wine;Quantity;Cost\nRouge;0,750;1,234\nBlanc;12;1.234,50\n", "a.csv");
    expect(result.lines.map((item) => [item.bottles, item.costMinor, item.notes.map((note) => note.kind)])).toEqual([[0, null, ["part_bottle", "cost_unread"]], [12, "123450", []]]);
  });

  it("tells a date and a currency from a plain number by the cell's format, and names the sheets it didn't read", async () => {
    const cells = (row: number, ...values: string[]) => `<row r="${row}">${values.join("")}</row>`;
    const words = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`;
    const result = await plan(zip({
      "xl/workbook.xml": '<workbook><sheets><sheet name="Red" r:id="a"/><sheet name="White" r:id="b"/><sheet name="Empty" r:id="c"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="a" Target="worksheets/1.xml"/><Relationship Id="b" Target="worksheets/2.xml"/><Relationship Id="c" Target="worksheets/3.xml"/></Relationships>',
      "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="[$€-407]#,##0.00"/><numFmt numFmtId="165" formatCode="[Red]&quot;USD&quot; #,##0.00"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>',
      "xl/worksheets/1.xml": `<worksheet><sheetData>${cells(1, words("A1", "Wine"), words("B1", "Quantity"), words("C1", "Cost"))}${cells(2, words("A2", "Rouge"), '<c r="B2" s="1"><v>45292</v></c><c r="C2" s="3"><v>12.5</v></c>')}${cells(3, words("A3", "Brut"), '<c r="B3" s="0"><v>6</v></c><c r="C3" s="2"><v>12.5</v></c>')}</sheetData></worksheet>`,
      "xl/worksheets/2.xml": `<worksheet><sheetData>${cells(1, words("A1", "Wine"), words("B1", "Quantity"))}</sheetData></worksheet>`,
      "xl/worksheets/3.xml": "<worksheet><sheetData/></worksheet>",
    }));
    expect(result.otherSheets).toEqual(["White"]);
    expect(result.lines.map((item) => [item.bottles, item.costMinor, item.notes.map((note) => note.text)])).toEqual([
      [0, "1250", ['"2024-01-01" is not a number of bottles, so none are added.']],
      [6, null, ["The cost is €12.5, but costs are saved in USD. None is saved."]],
    ]);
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

it.each([["$1,234.50", false, "1234.50"], ["1 234,5 €", true, "1234.5"], ["USD 12", false, "12"], ["12,50", false, "12.50"], ["1,234", false, "1234"], ["1,234", true, null], ["1.234", true, null], ["12.50", true, "12.50"], ["12 each", false, null], ["6 BOX", false, null], ["12 13", false, null], ["$ 1 234.50 CAD", false, "1234.50"], ["-12", false, null], ["XYQ 12", false, null]] as const)(
  "reads the cost %s (semicolons: %s) as %s", (text, commas, amount) => { expect(moneyIn(text, commas)?.amount ?? null).toBe(amount); });

it.each(["6 BOX", "6 doz", "Jan 2024", "Bin 12", "$42.50", "6 EUR", "-6", "6 12"])("doesn't take %s for a number of bottles", (text) => { expect(numberIn(text)).toBeNull(); });

it("knows a mark that can't be the currency of the costs", () => {
  const fits = (text: string, currency: string) => moneyIn(text)!.marks.every((mark) => markFits(mark, currency));
  expect([["$5", "USD"], ["$5", "CAD"], ["US$5", "USD"], ["CA$ 5", "CAD"], ["$5 CAD", "CAD"], ["5 EUR", "EUR"], ["5 eur", "EUR"], ["¥5", "JPY"], ["5", "USD"]].filter(([text, currency]) => !fits(text, currency))).toEqual([]);
  expect([["€5", "USD"], ["$5", "EUR"], ["$5", "KWD"], ["US$5", "CAD"], ["CA$5", "USD"], ["$5 CAD", "USD"], ["5 GBP", "USD"], ["¥5", "USD"]].filter(([text, currency]) => fits(text, currency))).toEqual([]);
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
  it("refuses a row twice, and a line that says two things", () => {
    const body = { businessId: "00000000-0000-4000-8000-000000000001", venueId: "00000000-0000-4000-8000-000000000002", fileSha256: "a".repeat(64), currency: "USD", lines: [sent(2)] };
    expect(importCellarRequestSchema.safeParse(body).success).toBe(true);
    expect(importCellarRequestSchema.safeParse({ ...body, lines: [sent(2), sent(2)] }).success).toBe(false);
    expect(cellarLineSchema.safeParse(sent(2, { vintageYear: 2015 })).success).toBe(false);
    expect(cellarLineSchema.safeParse(sent(2, { costMinor: "10000000001" })).success).toBe(false);
  });
});
