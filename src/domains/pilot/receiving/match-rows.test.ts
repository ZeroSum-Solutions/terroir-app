import { describe, expect, it, vi } from "vitest";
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
  ])("reads the bottle size and ignores bottles per case in %s", (text, volumeMl) => {
    expect(readRowText(text)).toEqual({ words: ["example", "estate", "red"], volumeMl, vintage: { kind: "years", years: [2019] } });
  });
  it.each(["Example Brut NV", "Example Brut N/V", "Example Brut non-vintage"])("reads %s as a wine without a vintage", (text) => {
    expect(readRowText(text)).toMatchObject({ words: ["example", "brut"], vintage: { kind: "non_vintage" } });
  });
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
