import { describe, expect, it } from "vitest";
import { deliveryScope } from "./delivery.fixtures.test-helper";
import { doubtfulRows, importDeliveryList, packNotation, readDeliveryList, withoutPack } from "./delivery-import";
import { importDeliveryCsv } from "./delivery-review";
import { matchDeliveryRows } from "./match-rows";

let key = 0;
const uuid = () => `10000000-0000-4000-8000-${String(++key).padStart(12, "0")}`;
const load = (text: string) => importDeliveryList(deliveryScope, text, uuid);
const sheet = (...rows: string[][]) => rows.map((row) => row.join("\t")).join("\n");

describe("readDeliveryList", () => {
  it("reads a spreadsheet copy whose columns are in another order", () => {
    const list = readDeliveryList(sheet(["Qty", "Invoice #", "Vintage", "Wine Name", "Bottle size", "Producer"], ["6", "INV-7", "2019", "River Red", "75cl", "Example Estate"], ["12", "INV-7", "NV", "Brut", "1.5", "Example House"]));
    expect(list).toMatchObject({ refusal: null, problems: [], unread: [] });
    expect(list.rows).toMatchObject([
      { sourceRow: 2, product: "Example Estate River Red 2019 750 ml", planned: "6", sourceRef: "INV-7", arrived: "", accepted: "", disposition: "none" },
      { sourceRow: 3, product: "Example House Brut NV 1.5 L", planned: "12", sourceRef: "INV-7" },
    ]);
  });
  it("reads commas, quoted commas and a description that already holds everything", () => {
    const list = readDeliveryList('Description,Qty\n"Estate Red, Hill Block 2020 12x750ml",24');
    expect(list.rows).toMatchObject([{ product: "Estate Red, Hill Block 2020 12x750ml", planned: "24", sourceRef: "" }]);
  });
  it("says each name once when producer, wine and description overlap, and always writes out the vintage and size columns", () => {
    const list = readDeliveryList("producer,wine,description,vintage,size,qty,invoice number\nExample Estate,River Red,River Red 2019 12x750ml,2019,750 ml,6,INV-1");
    expect(list.rows[0].product).toBe("Example Estate River Red 2019 12x750ml 2019 750 ml");
  });
  it("lists every row it can't read with its text and a reason, and keeps the rest", () => {
    const list = readDeliveryList(["producer,wine,vintage,size,qty", "Example Estate,River Red,2019,750 ml,6", "Example Estate,River Red,soon,750 ml,6", "Example Estate,River Red,2019,huge,6",
      "Example Estate,River Red,2019,750 ml,two", "Example Estate,,2019,750 ml,6", "Example Estate,Red, Hill,2019,750 ml,6", "Example Estate,River Red", 'Example Estate,River "Red",2019,750 ml,6', "Total,,,,30", '"Example Estate,River Red,2019,750 ml,6'].join("\n"));
    expect(list.rows.map((row) => row.sourceRow)).toEqual([2, 9]);
    expect(list.problems.map(({ sourceRow, reason }) => [sourceRow, reason])).toEqual([
      [3, '"soon" is not a vintage. Use a year such as 2019, or NV.'],
      [4, '"huge" is not a bottle size. Use a size such as 750 ml or 1.5 L.'],
      [5, '"two" is not a whole number of bottles, so the quantity can’t be read.'],
      [6, "The wine is missing."],
      [7, "This row has more values than there are columns. If a name has a comma in it, put the name in double quotes."],
      [8, "This row has fewer values than there are columns, so they can’t be told apart. Leave a blank value for anything missing."],
      [10, "This looks like a total, not a wine."],
      [11, "A quote mark is not closed, so the columns can't be told apart. Close the quote or remove it."],
    ]);
    expect(list.problems[0].text).toBe("Example Estate,River Red,soon,750 ml,6");
    expect(list.rows.length + list.problems.length).toBe(10);
  });
  it("names the columns it does not read, so a price or a case count is never taken for something else", () => {
    const list = readDeliveryList("wine,cases,unit price,qty\nRiver Red,1,14.50,12");
    expect(list.unread).toEqual(["cases", "unit price"]);
    expect(list.rows[0].planned).toBe("12");
    expect(readDeliveryList("wine,cases\nRiver Red,2").rows[0].planned).toBe("");
  });
  it.each([["1L", "1 L"], ["6x2000", "6x2 L"], ["12x500", "12x500 ml"], ["12x1.5", "12x1.5 L"], ["75cl x 6", "6x750 ml"], ["750", "750 ml"]])("writes the size %s so it reads one way only", async (size, words) => {
    const [row] = readDeliveryList(sheet(["description", "size", "qty"], ["Estate Red 2019 1.5L", size, "6"])).rows;
    expect(row.product).toBe(`Estate Red 2019 1.5L ${words}`);
  });
  it("does not lose a stated size behind a larger one in the description", async () => {
    const [row] = readDeliveryList("description,size,qty\nEstate Red 2019 1.5L,1L,6").rows;
    const magnum = { approvalId: "a", businessId: "b", venueId: "v", packageId: "p", packageKind: "bottle", volumeMl: 1500, releaseId: "r", vintageKind: "year" as const, vintageYear: 2019, wineId: "w", wineName: "Red", producerId: "m", producerName: "Estate", countryCode: null };
    const [match] = await matchDeliveryRows({ scope: { businessId: "b", venueId: "v" }, rows: [{ id: "1", text: row.product }] }, { catalog: { listApproved: async () => [magnum] } });
    expect(match).toMatchObject({ preselected: false, suggestions: [{ differs: ["size"] }] });
  });
  it("keeps the producer and the wine as the list gave them", () => {
    expect(readDeliveryList("producer,wine,description,qty\nEstate,Red,Hill block,6").rows[0].named).toEqual({ producer: "Estate", wine: "Red Hill block" });
    expect(readDeliveryList("wine,qty\nEstate Red,6").rows[0].named).toBeNull();
  });
  it.each(["unit", "UOM", "Unit of measure"])("refuses a row counted in cases by its %s column", (header) => {
    const list = readDeliveryList(`wine,qty,${header}\nRiver Red,2,Case\nHill White,12,bottles\nValley Rose,1,CS12\nStone Red,3,`);
    expect(list.rows.map((row) => row.product)).toEqual(["Hill White", "Stone Red"]);
    expect(list.problems.map((item) => item.reason)).toEqual(["Case", "CS12"].map((unit) => `The unit is "${unit}", so the number may not count single bottles. Write how many bottles came and make the unit bottle, then load the list again.`));
    expect(list.unread).toEqual([]);
  });
  it.each(["\u7bb1", "\u7bb1 ea", "\u043a\u043e\u0440\u043e\u0431\u043a\u0430", "-", "?"])("refuses a count whose unit it can't read: %s", (unit) => {
    const list = readDeliveryList(sheet(["wine", "qty", "unit"], ["Reserve Red", "2", unit], ["Hill White", "3", ""]));
    expect(list.rows.map((row) => row.sourceRow)).toEqual([3]);
    expect(list.problems).toMatchObject([{ sourceRow: 2, reason: expect.stringContaining(`The unit is "${unit}", so the number may not count single bottles.`) }]);
  });
  it("names a quantity column it can't fully read instead of counting it as bottles", () => {
    const list = readDeliveryList("wine,Qty (\u7bb1)\nReserve Red,2");
    expect(list.unread).toEqual(["Qty (\u7bb1)"]);
    expect(list.rows).toMatchObject([{ planned: "" }]);
  });
  it.each([["unit (\u7bb1)", "2"], ["unit (\u7bb1)", "ea"], ["Unit of sale", "Case"], ["Type", "cs"], ["Packaging", "Dozen"]])("refuses a count when the unread column %s says %s", (header, cell) => {
    const list = readDeliveryList(sheet(["wine", "qty", header, "invoice"], ["Reserve Red", "2", cell, "INV-7"], ["Hill White", "3", "", "INV-7"]));
    expect(list.rows.map((row) => row.sourceRow)).toEqual([3]);
    expect(list.problems).toMatchObject([{ sourceRow: 2, reason: expect.stringContaining(`The column "${header}" says "${cell}", so the number may not count single bottles.`) }]);
  });
  it("refuses a unit with a mark beside it, and still reads a plain one", () => {
    const list = readDeliveryList(sheet(["wine", "qty", "unit"], ["Reserve Red", "2", "\u{1F4E6} ea"], ["Hill White", "3", "(ea.)"]));
    expect(list.rows.map((row) => row.sourceRow)).toEqual([3]);
    expect(list.problems[0].reason).toContain("so the number may not count single bottles");
  });
  it("loads a list whose unread columns only name a price, a type or bottles per unit", () => {
    const list = readDeliveryList(sheet(["wine", "qty", "Unit price", "Unit (\u5186)", "Type", "Units per case"], ["Reserve Red", "2", "14.50 / case", "", "Red", "12"]));
    expect(list.problems).toEqual([]); expect(list.rows).toHaveLength(1);
  });
  it.each([["Units per case", "12"], ["Units/case", "12"], ["Unit price", "14.50 / case"], ["Unit (\u5186)", "1500"], ["Variety", "CS"], ["Wine type", "CS"], ["Unit net", "$12.50"], ["Per unit", "$12.50"], ["Per unit", "12.50 EUR"], ["Unit discount", "10%"], ["Type", "Red"], ["Pack size", "12x750 ml"], ["Unit (cases)", ""]])("loads a list whose unread column %s says %s", (header, cell) => {
    const text = sheet(["wine", "qty", header], ["Reserve Red", "6", cell]), list = readDeliveryList(text);
    expect(list.problems).toEqual([]); expect(list.rows).toMatchObject([{ planned: "6" }]);
    expect([...doubtfulRows({ kind: "csv", sourceText: text, rows: load(text).rows })]).toEqual([]);
  });
  it.each([["Unit (cases)", "2"], ["Units (cases)", "12"], ["Packaging", "case of 12"], ["Packaging", "12/cs"], ["Pack", "6-pack"], ["Type", "CS12"], ["Sold by", "case"], ["\u5358\u4f4d", "\u7bb1"], ["U/M", "CS12"], ["U/M", "case of 12"]])("refuses a row, and doubts one that is already loaded, when the column %s says %s", (header, cell) => {
    const text = sheet(["wine", "qty", header], ["Reserve Red", "2", cell], ["Hill White", "3", ""]), list = readDeliveryList(text);
    expect(list.rows.map((row) => row.sourceRow)).toEqual([3]); expect(list.problems).toMatchObject([{ sourceRow: 2, reason: expect.stringContaining("may not count single bottles") }]);
    expect([...doubtfulRows({ kind: "csv", sourceText: text, rows: [{ sourceRow: 2 }, { sourceRow: 3 }] as Parameters<typeof doubtfulRows>[0]["rows"] })].map(([sourceRow]) => sourceRow)).toEqual([2]);
  });
  it("trusts a unit column that says single bottles over any other column", () => {
    expect(readDeliveryList("wine,qty,unit,Variety,invoice\nRed,6,bottle,CS,INV-7").rows).toMatchObject([{ planned: "6" }]);
    expect(readDeliveryList("wine,qty,unit,Packaging\nRed,6,btl,case of 12").rows).toHaveLength(1); expect(readDeliveryList("wine,qty,unit,Packaging\nRed,6,,case of 12\nWhite,1,,").rows.map((row) => row.sourceRow)).toEqual([3]);
  });
  it("uses a size or a can that the unit column gives, and takes a bare number there as unclear", () => {
    const list = readDeliveryList("wine,qty,unit\nRiver Red,6,1.5L\nHill White,6,can\nValley Rose,6,12\nStone Red,,case");
    expect(list.rows.map((row) => row.product)).toEqual(["River Red 1.5 L", "Hill White can", "Stone Red"]); expect(list.problems.map((item) => item.sourceRow)).toEqual([4]);
  });
  it("refuses a row whose number was split at its thousands comma", () => {
    const list = readDeliveryList("wine,qty,invoice\nEstate Red 2019,1,000,");
    expect(list.rows).toEqual([]); expect(list.problems[0].reason).toContain("a number such as 1,000 or 1,5 may have been split in two");
    expect(readDeliveryList("wine,qty,invoice\nEstate Red 2019,1,000,\nHill White 2019,6,INV-1").rows.map((row) => row.sourceRow)).toEqual([3]);
    expect(readDeliveryList("wine,qty,invoice\nEstate Red 2019,1,,\nHill White 2019,6,INV-1").problems.map((item) => item.sourceRow)).toEqual([2]);
    // An export that ends every row in the same extra comma loads when its first row ends in one too; otherwise nobody can tell.
    expect(readDeliveryList("wine,qty,invoice\nEstate Red 2019,6,INV-1,\nHill White 2019,12,INV-1,").problems.map((item) => item.sourceRow)).toEqual([2, 3]);
    expect(readDeliveryList("wine,qty,invoice,\nEstate Red 2019,6,INV-1,\nHill White 2019,12,INV-1,").rows.map((row) => row.planned)).toEqual(["6", "12"]);
  });
  it("refuses a row whose size was split at its decimal comma", () => {
    const list = readDeliveryList("wine,size,qty,invoice\nEstate Red 2019,1,5,6,");
    expect(list.rows).toEqual([]); expect(list.problems[0].reason).toContain("1,5 may have been split in two");
    expect(readDeliveryList("wine,size,qty,invoice\nEstate Red 2019,\"1,5 L\",6,").rows).toMatchObject([{ product: "Estate Red 2019 1.5 L", planned: "6" }]);
  });
  it.each([["Red 1 L", "Estate Red 1.5 L 2019"], ["Red 1L", "Estate Red 1.5L 2019"], ["Red 75 cl", "Estate Red 1.75 L"], ["Red 2018", "Estate Red 2019"]])("keeps both %s and %s, so a conflict is never hidden", (name, description) => {
    const { product } = readDeliveryList(`producer,wine,description,qty\nEstate,${name},${description},6`).rows[0];
    expect(product).toContain(name); expect(product).toContain(description);
  });
  it("still leaves out a column that another one says in full", () => {
    expect(readDeliveryList("producer,wine,description,qty\nEstate,Red 1.5 L,Estate Red 1.5 L 2019,6").rows[0].product).toBe("Estate Red 1.5 L 2019");
  });
  it("adds a bottle from the unit column when the name says a can or a keg", () => {
    expect(readDeliveryList("wine,qty,unit\nRiver Red can,6,bottle\nHill White keg,1,btl\nStone Red,6,bottle").rows.map((row) => row.product)).toEqual(["River Red can bottle", "Hill White keg bottle", "Stone Red"]);
    expect(readDeliveryList("wine,description,qty,unit\nRiver Red,330 ml can,6,bottle").rows[0].product).toBe("River Red 330 ml can bottle");
  });
  it.each([
    [",,", "nothing to load"], [",,\n,", "nothing to load"], ["bad", "The first row must name the columns"], ["", "nothing to load"], ["producer,vintage\nExample,2019", "No column names the wine"], ["wine,qty", "no wines under them"],
    ["wine,qty,quantity\nRed,1,2", 'The columns "qty" and "quantity" mean the same thing here'], ["wine,vintage\nRed,soon", "No row of this list could be read"],
    [`wine,qty\n${"Red,1\n".repeat(10923)}`, "larger than 64 KB"],
  ])("refuses %# in plain words", (text, words) => { expect(readDeliveryList(text).refusal).toContain(words); expect(() => load(text)).toThrow(words); });
});

describe("importDeliveryList", () => {
  it("loads both original formats exactly as before", () => {
    for (const text of ["product,planned,arrived,accepted,excluded,disposition,note,source_ref\nSame label,6,5,4,1,damage,one broken,INV-1", "product,package_count,source_ref\nSame label,6,INV-1\nSame label,2,INV-2"]) {
      key = 0; const now = load(text); key = 0;
      expect(now).toEqual(importDeliveryCsv(deliveryScope, text, uuid));
    }
  });
  it("loads the good rows of an original-format list and leaves the bad one as a problem", () => {
    const text = "product,package_count,source_ref\nSame label,6,INV-1\nOther label,2\nThird label,3,INV-1";
    expect(load(text).rows.map((row) => [row.sourceRow, row.product, row.planned])).toEqual([[2, "Same label", "6"], [4, "Third label", "3"]]);
    expect(readDeliveryList(text).problems).toMatchObject([{ sourceRow: 3, text: "Other label,2" }]);
  });
  it("keeps the pasted text and never fills in what arrived", () => {
    const text = "wine\tqty\nRiver Red\t6"; const draft = load(text);
    expect(draft).toMatchObject({ kind: "csv", sourceText: text, activeRowId: null });
    expect(draft.rows[0]).toMatchObject({ status: "review", planned: "6", arrived: "", accepted: "", candidate: null, operationKey: null, confirmedRevision: null });
  });
});

describe("pack notation", () => {
  it.each([["12x750ml", "12x750ml", "750ml"], ["Red 6 x 75cl", "6 x 75cl", "Red 75cl"], ["750ml x 12", "750ml x 12", "750ml"], ["12×750", "12×750", "750"], ["750 ml", null, "750 ml"], ["Lot 12 Red", null, "Lot 12 Red"]])("reads %s", (text, pack, rest) => {
    expect(packNotation(text)).toBe(pack); expect(withoutPack(text)).toBe(rest);
  });
});

describe("a new restaurant's opening stock", () => {
  it("reads a stock sheet with no invoice number, and every wine set up from the same names is matched", async () => {
    const wines = Array.from({ length: 100 }, (_, index) => ({ producer: `Example Estate ${String.fromCharCode(65 + index % 26)}${index}`, wine: index % 2 ? "River Red" : "Hill White", vintage: index % 5 ? 2015 + index % 9 : null, volumeMl: index % 7 ? 750 : 1500 }));
    const draft = load(sheet(["Producer", "Wine", "Vintage", "Size", "On hand"], ...wines.map((line, index) => [line.producer, line.wine, line.vintage === null ? "" : String(line.vintage), line.volumeMl === 750 ? "" : "1.5 L", String(index % 12)])));
    expect(draft.rows).toHaveLength(100);
    expect(draft.rows.every((row) => row.sourceRef === "" && row.planned !== "" && row.accepted === "")).toBe(true);
    const listApproved = async () => wines.map((line, index) => ({ approvalId: `a${index}`, businessId: "b", venueId: "v", packageId: `p${index}`, packageKind: "bottle", volumeMl: line.volumeMl, releaseId: `r${index}`,
      vintageKind: line.vintage === null ? "unknown" as const : "year" as const, vintageYear: line.vintage, wineId: `w${index}`, wineName: line.wine, producerId: `m${index}`, producerName: line.producer, countryCode: null }));
    const matches = await matchDeliveryRows({ scope: { businessId: "b", venueId: "v" }, rows: draft.rows.map((row) => ({ id: row.id, text: row.sourceProduct })) }, { catalog: { listApproved } });
    expect(matches.filter((row) => !row.preselected)).toEqual([]);
    expect(matches.map((row) => row.suggestions[0].candidate.packageId)).toEqual(wines.map((_, index) => `p${index}`));
  });
  it("says how to split a stock sheet of more than 100 wines and loads none of it by itself", () => {
    const text = sheet(["Producer", "Wine", "Qty"], ...Array.from({ length: 240 }, (_, index) => ["Example Estate", `Wine ${index}`, "6"]));
    expect(readDeliveryList(text).refusal).toBe("This list has 240 rows. Load up to 100 at a time: split it, keep the column names at the top of each part, and save one part before loading the next.");
    expect(() => load(text)).toThrow("240 rows");
  });
});

describe("doubtfulRows", () => {
  const rows = [2, 3].map((sourceRow) => ({ sourceRow })) as Parameters<typeof doubtfulRows>[0]["rows"], old = (sourceText: string) => [...doubtfulRows({ kind: "csv", sourceText, rows })];
  it("names each loaded row whose unit would be refused today", () => {
    expect(old("wine,qty,unit\nReserve Red,2,\u7bb1\nReserve White,3,bottle")).toEqual([[2, expect.stringContaining("may not count single bottles")]]);
    expect(old("wine,wine name,qty\nReserve Red,Red,2\nReserve White,White,3").map(([sourceRow]) => sourceRow)).toEqual([2, 3]);
  });
  it("doubts nothing in a list that loads today or in the original formats", () => {
    expect(old("wine,qty,unit\nReserve Red,2,bottle")).toEqual([]);
    expect(old("product,package_count,source_ref\nReserve Red,many,INV-7")).toEqual([]);
    expect([...doubtfulRows({ kind: "manual", sourceText: "", rows })]).toEqual([]);
  });
});
