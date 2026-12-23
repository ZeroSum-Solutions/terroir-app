import { describe, expect, it } from "vitest";
import { deliveryScope } from "./delivery.fixtures.test-helper";
import { importDeliveryList, packNotation, readDeliveryList, withoutPack } from "./delivery-import";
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
    expect(list.rows.map((row) => row.product)).toEqual(["Hill White bottle", "Stone Red"]);
    expect(list.problems.map((item) => item.reason)).toEqual(["Case", "CS12"].map((unit) => `The unit is "${unit}", so the number may not count single bottles. Write how many bottles came and make the unit bottle, then load the list again.`));
    expect(list.unread).toEqual([]);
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
  it("adds a bottle from the unit column, also when the name says a can or a keg", () => {
    expect(readDeliveryList("wine,qty,unit\nRiver Red can,6,bottle\nHill White keg,1,btl\nStone Red,6,bottle").rows.map((row) => row.product)).toEqual(["River Red can bottle", "Hill White keg bottle", "Stone Red bottle"]);
    expect(readDeliveryList("wine,description,qty,unit\nRiver Red,330 ml can,6,bottle").rows[0].product).toBe("River Red 330 ml can bottle");
  });
  it("writes out a bottle the unit column gives, once", () => {
    expect(readDeliveryList("wine,qty,unit\nEstate Red 2019 750 ml bottle,6,btl\nEstate Red 2019 3L bag-in-box,6,bottle").rows.map((row) => row.product)).toEqual(["Estate Red 2019 750 ml bottle", "Estate Red 2019 3L bag-in-box bottle"]);
  });
  it.each([
    [",,", "nothing to load"], [",,\n,", "nothing to load"], ["bad", "The first row must name the columns"], ["", "nothing to load"], ["producer,vintage\nExample,2019", "No column names the wine"], ["wine,qty", "no wines under them"],
    ["wine,qty,quantity\nRed,1,2", 'The columns "qty" and "quantity" mean the same thing here'], ["wine,vintage\nRed,soon", "No row of this list could be read"],
    [`wine,qty\n${"Red,1\n".repeat(10923)}`, "larger than 64 KB"],
  ])("refuses %# in plain words", (text, words) => { expect(readDeliveryList(text).refusal).toContain(words); expect(() => load(text)).toThrow(words); });
});

describe("filling in a wine from a list", () => {
  type Line = [producer: string, wine: string, vintage: number | null, volumeMl?: number, packageKind?: string];
  /** What the delivery screen does with the first row of a list. */
  async function fills(text: string, ...lines: Line[]) {
    const [{ product, named, verbatim }] = readDeliveryList(text).rows;
    const listApproved = async () => lines.map(([producerName, wineName, vintageYear, volumeMl = 750, packageKind = "bottle"], index) => ({ approvalId: `a${index}`, businessId: "b", venueId: "v", packageId: `p${index}`, packageKind, volumeMl, releaseId: `r${index}`,
      vintageKind: vintageYear === null ? "unknown" as const : "year" as const, vintageYear, wineId: `w${index}`, wineName, producerId: `m${index}`, producerName, countryCode: null }));
    const [match] = await matchDeliveryRows({ scope: { businessId: "b", venueId: "v" }, rows: [{ id: "1", text: product, verbatim, ...named }] }, { catalog: { listApproved } });
    return match.preselected;
  }
  it.each<[string, Line]>([
    ["producer,wine,vintage,size,unit,qty\nEstate,Red,2019,750 ml,bottle,6", ["Estate", "Red", 2019]], ["producer,wine,vintage,size,unit,qty\nEstate,Red,2019,750ML,btl,6", ["Estate", "Red", 2019]],
    ["producer,wine,vintage,size,unit,qty\nEstate,Red,2019,1.5L,bottles,6", ["Estate", "Red", 2019, 1500]], ["producer,wine,vintage,size,unit,qty\nEstate,Red,2019,1500 ml,bottle,6", ["Estate", "Red", 2019, 1500]],
    ["description,qty,unit\nEstate Red 2019 750 ml bottle,6,each", ["Estate", "Red", 2019]],
  ])("takes a row that says everything as the catalog prints it (%#)", async (text, line) => { expect(await fills(text, line)).toBe(true); });
  it.each<[why: string, text: string, ...Line[]]>([
    ["a note that names another wine", "Description,Qty,Arrived,Accepted,Excluded,Disposition,Note,Invoice\nEstate Reserve 2019 750 ml bottle,6,6,6,0,delivery_difference,Delivered Estate The Reserve 2019 750 ml bottle instead,INV-7", ["Estate", "Reserve", 2019], ["Estate", "The Reserve", 2019]],
    ["a note alone", "description,qty,note\nEstate Red 2019 750 ml bottle,6,2018 came", ["Estate", "Red", 2019]],
    ["a rounded size", "producer,wine,vintage,size,unit,qty\nEstate,Red,2019,749.6 ml,can,6", ["Estate", "Red", 2019, 750, "can"]],
    ["a rounded size in the unit column", "description,unit,qty\nEstate Red 2019,749.6ml,6", ["Estate", "Red", 2019]],
    ["a size with no unit", "producer,wine,vintage,size,unit,qty\nEstate,Red,2019,750,bottle,6", ["Estate", "Red", 2019]],
    ["millilitres read as litres", "producer,wine,vintage,size ml,unit,qty\nEstate,Red,2019,1.5,can,6", ["Estate", "Red", 2019, 1500, "can"]],
    ["no package", "producer,wine,vintage,size,unit,qty\nEstate,Red,2019,750 ml,each,6", ["Estate", "Red", 2019]],
    ["a vintage it can't name", "description,vintage,qty\nEstate Red 2019 750 ml bottle,unknown,6", ["Estate", "Red", 2019]],
    ["a wine and a description that name two things", "Wine,Description,Vintage,Size,Unit,Qty\nBlanc,Estate,2019,750 ml,can,6", ["Estate", "Blanc", 2019, 750, "can"], ["Blanc", "Estate", 2019, 750, "can"]],
    ["the same without the other wine in the catalog", "Wine,Description,Vintage,Size,Unit,Qty\nBlanc,Estate,2019,750 ml,can,6", ["Blanc", "Estate", 2019, 750, "can"]],
    ["a vintage column that the name would use up", "Description,Vintage,Size,Unit,Qty\n2019 Estate Red,2020,750ml,can,6", ["Estate", "Red 2020", 2019, 750, "can"]],
    ["a wine with another accent", "Wine,Description,Qty\nRosé,Estate Rose 2019 750 ml bottle,6", ["Estate", "Rose", 2019]],
    ["a wine with a word twice", "Wine,Description,Qty\nRed Red,Estate Red 2019 750 ml bottle,6", ["Estate", "Red", 2019]],
    ["a wine in another script", "Wine,Description,Qty\n北 Red,Estate 南 Red 2019 750 ml bottle,6", ["Estate", "南 Red", 2019]],
    ["a bottle against a box", "Description,Unit,Qty\nEstate Red 2019 3 L bag-in-box,bottle,6", ["Estate", "Red", 2019, 3000, "bag_in_box"]],
    ["a bottle in the name against a can", "Description,Unit,Qty\nBottle Shop Red 2019 750 ml can,bottle,6", ["Bottle Shop", "Red", 2019, 750, "can"]],
    ["an impossible size in the unit column", "Description,Unit,Qty\nEstate Red 2019 750 ml bottle,750 L,", ["Estate", "Red", 2019]],
    ["another size and package in the unit column", "Description,Unit,Qty\nEstate Red 2019 750 ml bottle,375 ml can,", ["Estate", "Red", 2019]],
    ["a unit that may be a bottle or a box", "Description,Unit,Qty\nEstate Red 2019 3 L,B,6", ["Estate", "Red", 2019, 3000]],
    ["the same unit against a box", "Description,Unit,Qty\nEstate Red 2019 3 L bag-in-box,B,6", ["Estate", "Red", 2019, 3000, "bag_in_box"]],
    ["a unit in another script", "Description,Unit,Qty\nEstate Red 2019 750 ml bottle,罐,6", ["Estate", "Red", 2019]],
    ["a column that is not read", "Description,Package,Qty\nEstate Red 2019 750 ml bottle,can,6", ["Estate", "Red", 2019]],
    ["a producer too long to compare", `producer,wine,vintage,size,unit,qty\n${"Red ".repeat(101)},Estate Red,2019,750 ml,can,6`, ["Estate", "Red", 2019, 750, "can"]],
    ["a separator that differs", "producer,wine,vintage,size,unit,qty\nEstate,Lot 1|5,2019,750 ml,can,6", ["Estate", "Lot 1,5", 2019, 750, "can"]],
  ])("asks about %s", async (_why, text, ...lines) => { expect(await fills(text, ...lines)).toBe(false); });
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
    const draft = load(sheet(["Producer", "Wine", "Vintage", "Size", "Unit", "On hand"], ...wines.map((line, index) => [line.producer, line.wine, line.vintage === null ? "" : String(line.vintage), line.volumeMl === 750 ? "" : "1.5 L", "bottle", String(index % 12)])));
    expect(draft.rows).toHaveLength(100);
    expect(draft.rows.every((row) => row.sourceRef === "" && row.planned !== "" && row.accepted === "")).toBe(true);
    const listApproved = async () => wines.map((line, index) => ({ approvalId: `a${index}`, businessId: "b", venueId: "v", packageId: `p${index}`, packageKind: "bottle", volumeMl: line.volumeMl, releaseId: `r${index}`,
      vintageKind: line.vintage === null ? "unknown" as const : "year" as const, vintageYear: line.vintage, wineId: `w${index}`, wineName: line.wine, producerId: `m${index}`, producerName: line.producer, countryCode: null }));
    const matches = await matchDeliveryRows({ scope: { businessId: "b", venueId: "v" }, rows: draft.rows.map((row) => ({ id: row.id, text: row.sourceProduct, verbatim: true })) }, { catalog: { listApproved } });
    // Only a row that says a vintage, a size and a package is taken without asking; the sheet leaves the usual size out, and some wines have no vintage.
    expect(matches.map((row) => row.preselected)).toEqual(wines.map((line) => line.vintage !== null && line.volumeMl !== 750));
    expect(matches.map((row) => row.suggestions[0].candidate.packageId)).toEqual(wines.map((_, index) => `p${index}`));
  });
  it("says how to split a stock sheet of more than 100 wines and loads none of it by itself", () => {
    const text = sheet(["Producer", "Wine", "Qty"], ...Array.from({ length: 240 }, (_, index) => ["Example Estate", `Wine ${index}`, "6"]));
    expect(readDeliveryList(text).refusal).toBe("This list has 240 rows. Load up to 100 at a time: split it, keep the column names at the top of each part, and save one part before loading the next.");
    expect(() => load(text)).toThrow("240 rows");
  });
});
