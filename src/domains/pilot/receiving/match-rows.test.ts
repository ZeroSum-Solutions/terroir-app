import { describe, expect, it, vi } from "vitest";
import { packNotation } from "./delivery-import";
import { matchDeliveryRows, readRowText } from "./match-rows";
import type { ApprovedCatalogRow } from "./types";

const scope = { businessId: "business-a", venueId: "venue-a" };
let next = 0;
function wine(producerName: string, wineName: string, vintage: number | "nv" | null, volumeMl = 750, patch: Partial<ApprovedCatalogRow> = {}): ApprovedCatalogRow {
  const key = String(++next).padStart(4, "0");
  return { approvalId: `approval-${key}`, ...scope, packageId: `package-${key}`, packageKind: "bottle", volumeMl, releaseId: `release-${key}`,
    vintageKind: vintage === "nv" ? "non_vintage" : vintage === null ? "unknown" : "year", vintageYear: typeof vintage === "number" ? vintage : null,
    wineId: `wine-${key}`, wineName, producerId: `producer-${key}`, producerName, countryCode: null, ...patch };
}
async function match(text: string, catalog: ApprovedCatalogRow[]) {
  return (await matchDeliveryRows({ scope, rows: [{ id: "row", text }] }, { catalog: { listApproved: async () => catalog } }))[0];
}
const name = (value: Awaited<ReturnType<typeof match>>) => value.suggestions.map(({ candidate }) => `${candidate.producerName} ${candidate.wineName} ${candidate.vintageYear ?? candidate.vintageKind} ${candidate.volumeMl}`);

describe("readRowText", () => {
  it.each([
    ["Example Estate Red 2019 12x750ml", 750], ["Example Estate Red 2019 6 x 75cl", 750], ["Example Estate Red 2019 750ml x 12", 750],
    ["Example Estate Red 2019 12x750", 750], ["Example Estate Red 2019 1.5 L", 1500], ["Example Estate Red 2019 1,5L", 1500],
    ["Example Estate Red 2019 magnum", 1500], ["Example Estate Red 2019 half bottle", 375], ["Example Estate Red 2019", null],
    ["Example Estate Red 2019 double magnum", 3000], ["Example Estate Red 2019 Double-Magnum", 3000], ["Example Estate Red 2019 6x2000", 2000], ["Example Estate Red 2019 12x500", 500], ["Example Estate Red 2019 12x1.5", 1500],
    ["Example Estate Red 2019 12x750ml 12x750 ml", 750],
  ])("reads the bottle size and ignores bottles per case in %s", (text, volumeMl) => {
    expect(readRowText(text)).toMatchObject({ words: ["example", "estate", "red"], volumeMl, years: [2019], nonVintage: false });
  });
  it.each(["Example Brut NV", "Example Brut N/V", "Example Brut non-vintage"])("reads %s as a wine without a vintage", (text) => {
    expect(readRowText(text)).toMatchObject({ words: ["example", "brut"], years: [], nonVintage: true });
  });
});

it("reads each row by itself, whatever row came before", () => {
  for (const [text, volumeMl, pack] of [["Example Estate Very Long Name Red 2019 12x750ml", 750, true], ["Red 6x750", 750, true], ["Red 750ml x 6", 750, true], ["Red 2019", null, false], ["Red 6x375", 375, true]] as const) {
    expect(readRowText(text).volumeMl).toBe(volumeMl); expect(packNotation(text) !== null).toBe(pack);
  }
});
it("reads no size out of a name with an apostrophe", () => {
  for (const text of ["No 1 L'Eglise 2019", "No 1 L’Eglise 2019"]) expect(readRowText(text)).toMatchObject({ volumeMl: null, words: ["no", "1", "eglise"] });
});
it("reads the package beside a size, and leaves a name such as Can alone", () => {
  expect(readRowText("River Red 250 ml can")).toMatchObject({ kinds: ["can"], words: ["river", "red"] });
  expect(readRowText("River Red cans")).toMatchObject({ kinds: ["can"], words: ["river", "red"] });
  expect(readRowText("Can Example River Red 750 ml bottle")).toMatchObject({ kinds: ["bottle"], words: ["can", "example", "river", "red"] });
  expect(readRowText("River Red 3 L bag-in-box")).toMatchObject({ kinds: ["bag_in_box"], volumeMl: 3000, words: ["river", "red"] });
});

describe("matchDeliveryRows", () => {
  const red19 = wine("Example Estate", "River Red", 2019), red20 = wine("Example Estate", "River Red", 2020), magnum = wine("Example Estate", "River Red", 2019, 1500);

  it("preselects the one wine whose producer, name, vintage and size all agree", async () => {
    const result = await match("RIVER RED, Example Estate 2019 12x750ml", [red20, magnum, red19]);
    expect(result.preselected).toBe(true);
    expect(result.suggestions[0]).toMatchObject({ candidate: { packageId: red19.packageId }, differs: [], confirmable: true });
    expect(result.suggestions).toHaveLength(3);
  });
  it("never preselects a wrong vintage, and says that the vintage differs", async () => {
    const result = await match("Example Estate River Red 2021 750ml", [red19]);
    expect(result).toMatchObject({ preselected: false, suggestions: [{ candidate: { packageId: red19.packageId }, differs: ["vintage"] }] });
  });
  it("never preselects a wrong size, and says that the size differs", async () => {
    expect(await match("Example Estate River Red 2019 1.5L", [red19])).toMatchObject({ preselected: false, suggestions: [{ differs: ["size"] }] });
    expect(await match("Example Estate River Red 2019", [magnum])).toMatchObject({ preselected: false, suggestions: [{ differs: ["size"] }] });
    expect(await match("Example Estate River Red 2019 750ml 1.5L", [red19])).toMatchObject({ preselected: false, suggestions: [{ differs: ["size"] }] });
  });
  it("asks when the list leaves the vintage out of a dated wine", async () => {
    expect(await match("Example Estate River Red 750ml", [red19])).toMatchObject({ preselected: false, suggestions: [{ differs: ["vintage"] }] });
  });
  it("asks when the list leaves out a size or vintage that this wine has more than one of", async () => {
    expect((await match("Example Estate River Red 2019", [red19, magnum])).preselected).toBe(false);
    expect((await match("Example Estate River Red 2019", [red19])).preselected).toBe(true);
    const undated = wine("Example Estate", "River Red", null);
    expect((await match("Example Estate River Red 750ml", [undated, red19])).preselected).toBe(false);
    expect((await match("Example Estate River Red 750ml", [undated])).preselected).toBe(true);
  });
  it("keeps a wine that is listed twice unconfirmable and never preselects it", async () => {
    const result = await match("Example Estate River Red 2019 750ml", [red19, wine("EXAMPLE ESTATE", "River  Red", 2019), red20]);
    expect(result).toMatchObject({ preselected: false, suggestions: [{ differs: [], confirmable: false }, { candidate: { packageId: red20.packageId }, confirmable: true }] });
  });
  it("does not take a longer name for a shorter one", async () => {
    const plain = wine("Example Estate", "Zinfandel", 2019), site = wine("Example Estate", "Zinfandel Hill Block", 2019);
    expect(await match("Example Estate Zinfandel Hill Block 2019", [plain])).toMatchObject({ preselected: false, suggestions: [{ differs: ["wine"] }] });
    expect(await match("Example Estate Zinfandel 2019", [site])).toMatchObject({ preselected: false, suggestions: [{ differs: ["wine"] }] });
    expect(await match("Example Estate Zinfandel Hill Block 2019", [plain, site])).toMatchObject({ preselected: true, suggestions: [{ candidate: { packageId: site.packageId } }, {}] });
  });
  it("suggests but does not preselect a shortened name", async () => {
    const cabernet = wine("Château Exemple", "Cabernet Sauvignon", 2018);
    expect(await match("Ch. Exemple Cab Sauv 2018 750ml", [cabernet])).toMatchObject({ preselected: false, suggestions: [{ candidate: { packageId: cabernet.packageId }, differs: ["wine"] }] });
    expect((await match("CH EXEMPLE CABERNET SAUVIGNON 2018 750ML", [cabernet])).preselected).toBe(true);
  });
  it("does not read a year in the wine's name as its vintage", async () => {
    const named = wine("Example Estate", "1865 Reserve", 2019);
    expect((await match("Example Estate 1865 Reserve 2019 750ml", [named])).preselected).toBe(true);
    expect(await match("Example Estate 1865 Reserve 2020 750ml", [named])).toMatchObject({ preselected: false, suggestions: [{ differs: ["vintage"] }] });
  });
  it("does not take a row that says both a year and NV as either", async () => {
    const dated = wine("Example Estate", "Red", 2019), undated = wine("Example Estate", "Red", "nv");
    const result = await match("Example Estate Red 2019 NV 750 ml", [dated, undated]);
    expect(result.preselected).toBe(false); expect(result.suggestions.map((item) => item.differs)).toEqual([["vintage"], ["vintage"]]);
  });
  it("asks when the only year may be the name's or the vintage", async () => {
    const named = wine("Estate", "Red 2019", null);
    expect(await match("Estate Red 2019 750 ml", [named])).toMatchObject({ preselected: false, suggestions: [{ differs: ["vintage"] }] });
    expect((await match("Estate Red 2019 2019 750 ml", [wine("Estate", "Red 2019", 2019)])).preselected).toBe(true);
    // Nobody can tell a year in the name from one in a vintage column, so a non-vintage wine is a question too.
    expect(await match("Estate Red 2019 750 ml", [wine("Estate", "Red 2019", "nv")])).toMatchObject({ preselected: false, suggestions: [{ differs: ["vintage"] }] });
    expect(await match("Estate Red NV 2019 750 ml", [wine("Estate", "Red 2019", "nv")])).toMatchObject({ preselected: false, suggestions: [{ differs: ["vintage"] }] });
  });
  it("asks when the words say case, unless that is the wine's own name", async () => {
    for (const word of ["Case", "cases", "CS"]) expect(await match(`Example Estate River Red 2019 ${word}`, [red19])).toMatchObject({ preselected: false, suggestions: [{ differs: ["kind"] }] });
    const named = wine("Example Estate", "Case Red", 2019);
    expect((await match("Example Estate Case Red 2019", [named])).preselected).toBe(true);
    expect((await match("Example Estate Case Red 2019 case", [named])).preselected).toBe(false);
  });
  it("sees a bottle and a can in one row as a conflict", async () => {
    expect((await match("Example Estate River Red 2019 can bottle", [red19])).preselected).toBe(false);
    expect((await match("Example Estate River Red 2019 can bottle", [wine("Example Estate", "River Red", 2019, 750, { packageKind: "can" })])).preselected).toBe(false);
  });
  it("keeps the producer and the wine apart when the list has a column for each", async () => {
    const swapped = wine("Red", "Estate", 2019), right = wine("Estate", "Red", 2019);
    const ask = (catalog: ApprovedCatalogRow[]) => matchDeliveryRows({ scope, rows: [{ id: "row", text: "Estate Red 2019 750 ml", producer: "Estate", wine: "Red" }] }, { catalog: { listApproved: async () => catalog } });
    expect((await ask([swapped]))[0].preselected).toBe(false);
    expect((await ask([swapped, right]))[0]).toMatchObject({ preselected: true, suggestions: [{ candidate: { packageId: right.packageId }, differs: [] }] });
    // Without the columns nobody can tell which of the two is meant.
    expect((await match("Estate Red 2019", [swapped, right])).preselected).toBe(false);
  });
  it.each([
    ["Casa", "Del Sol", "Casa Del", "Sol"], ["Casa", "Casa Sol", "Casa Casa", "Sol"], ["Ch. Casa", "Del Sol", "Château Casa Del", "Sol"], ["Casa", "Del Sol 2019", "Casa Del", "Sol"],
  ])("offers but does not preselect %s / %s for %s / %s, where the producer ends elsewhere", async (producer, name, listedProducer, listedName) => {
    const listed = wine(listedProducer, listedName, 2019);
    const [result] = await matchDeliveryRows({ scope, rows: [{ id: "row", text: `${producer} ${name} 2019 750 ml`, producer, wine: name }] }, { catalog: { listApproved: async () => [listed] } });
    expect(result).toMatchObject({ preselected: false, suggestions: [{ candidate: { packageId: listed.packageId }, differs: ["producer", "wine"], confirmable: true }] });
  });
  const named = async (producer: string, name: string, catalog: ApprovedCatalogRow[]) => (await matchDeliveryRows({ scope, rows: [{ id: "row", text: `${producer} ${name} 2019 750 ml`, producer, wine: name }] }, { catalog: { listApproved: async () => catalog } }))[0];
  it("does not take the wine that is left when the producer rules the other one out", async () => {
    const left = wine("Casa", "Sol", 2019), split = wine("Casa Del", "Sol", 2019);
    for (const catalog of [[split, left], [left]]) expect(await named("Casa", "Del Sol", catalog)).toMatchObject({ preselected: false });
    expect((await named("Casa", "Del Sol", [left])).suggestions).toMatchObject([{ differs: ["wine"], confirmable: true }]);
    expect((await match("Casa Del Sol 2019 750 ml", [left])).preselected).toBe(false);
    expect((await named("Casa", "Del Sol", [left, wine("Casa", "Del Sol", 2019)])).preselected).toBe(true);
  });
  it.each([["Casa", "Red 北", "Casa", "Red"], ["Casa", "Red", "Casa", "Red 北"], ["Casa Κτήμα", "Red Άλφα Βήτα", "Casa Κτήμα", "Red Άλφα"]])("does not take %s / %s for %s / %s: a word in another script is part of the name", async (producer, name, listedProducer, listedName) => {
    const listed = wine(listedProducer, listedName, 2019);
    expect(await named(producer, name, [listed])).toMatchObject({ preselected: false, suggestions: [{ differs: ["wine"] }] });
    expect((await match(`${producer} ${name} 2019 750 ml`, [listed])).preselected).toBe(false);
  });
  it("still preselects when only a year, a size or a pack is left over", async () => {
    for (const name of ["Red 北 2019", "Red 北 750 ml", "Red 北 6x750", "2019 Red 北 12x75cl", "Casa Red 北"]) expect((await named("Casa", name, [wine("Casa", "Red 北", 2019)])).preselected).toBe(true);
  });
  it("reads a name that JavaScript also uses", async () => {
    expect((await named("Constructor", "Red", [wine("Constructor", "Red", 2019), wine("Other", "Blue", 2019)])).preselected).toBe(true);
  });
  it("still preselects a producer that differs only in accents, case, commas or a usual short form", async () => {
    for (const producer of ["CHATEAU, Casa del", "Ch. Casa Del"]) {
      const [result] = await matchDeliveryRows({ scope, rows: [{ id: "row", text: `${producer} Sol 2019 750 ml`, producer, wine: "Sol" }] }, { catalog: { listApproved: async () => [wine("Château Casa Del", "Sol", 2019)] } });
      expect(result.preselected).toBe(true);
    }
  });
  it("still matches when the wine column repeats the producer", async () => {
    const [result] = await matchDeliveryRows({ scope, rows: [{ id: "row", text: "Example Estate River Red 2019 750 ml", producer: "Example Estate", wine: "Example Estate River Red" }] }, { catalog: { listApproved: async () => [red19] } });
    expect(result.preselected).toBe(true);
  });
  it("never takes a can for a bottle, or the other way round", async () => {
    const can = wine("Example Estate", "River Red", 2019, 750, { packageKind: "can" });
    expect(await match("Example Estate River Red 2019 750 ml bottle", [can])).toMatchObject({ preselected: false, suggestions: [{ differs: ["kind"] }] });
    expect(await match("Example Estate River Red 2019 750 ml", [can])).toMatchObject({ preselected: false, suggestions: [{ differs: ["kind"] }] });
    expect(await match("Example Estate River Red 2019 750 ml can", [red19])).toMatchObject({ preselected: false, suggestions: [{ differs: ["kind"] }] });
    // The catalog can't tell a can from a bottle of the same wine and size, so nobody can confirm either.
    expect(await match("Example Estate River Red 2019 750 ml", [can, red19])).toMatchObject({ preselected: false, suggestions: [{ confirmable: false }] });
    const other = wine("The Example Estate", "River Red", 2019, 750, { packageKind: "can" });
    expect((await match("Example Estate River Red 2019 750 ml", [other, red19])).preselected).toBe(false);
    expect((await match("Example Estate River Red 2019 750 ml can", [other, red19])).preselected).toBe(true);
  });
  it("sees another size of the wine even when its name has a filler word more", async () => {
    const large = wine("The Example Estate", "Red", 2019, 1500), usual = wine("Example Estate", "Red", 2019);
    expect((await match("Example Estate Red 2019", [usual, large])).preselected).toBe(false);
    expect((await match("Example Estate Red 2019 750 ml", [usual, large])).preselected).toBe(true);
  });
  it("returns at most three suggestions, best first, in the same order every time", async () => {
    const years = [2015, 2016, 2017, 2018, 2019].map((year) => wine("Example Estate", "River Red", year));
    const result = await match("Example Estate River Red 2017 750ml", years);
    expect(name(result)).toEqual(["Example Estate River Red 2017 750", "Example Estate River Red 2015 750", "Example Estate River Red 2016 750"]);
    expect(name(await match("Example Estate River Red 2017 750ml", [...years].reverse()))).toEqual(name(result));
  });
  it("suggests nothing for a row that is not a wine in this catalog", async () => {
    expect(await match("Delivery charge", [red19])).toEqual({ id: "row", preselected: false, suggestions: [] });
    expect(await match("2019", [red19])).toMatchObject({ suggestions: [] });
  });
  it("reads the catalog once for the whole list and leaves out another venue's wines", async () => {
    const listApproved = vi.fn(async () => [red19, wine("Example Estate", "River Red", 2021, 750, { venueId: "venue-b" }), wine("Example Estate", "River Red", 2022, 750, { businessId: "business-b" })]);
    const rows = Array.from({ length: 100 }, (_, index) => ({ id: String(index), text: "Example Estate River Red 2021 750ml" }));
    const result = await matchDeliveryRows({ scope, rows }, { catalog: { listApproved } });
    expect(listApproved).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(100);
    expect(new Set(result.flatMap((row) => row.suggestions.map((item) => item.candidate.packageId)))).toEqual(new Set([red19.packageId]));
  });
});
