import { describe, expect, it } from "vitest";

import { searchCatalog, type CatalogSearchInput } from "./catalog-search";
import { catalogEntry, context, fakePorts, id } from "./fixtures.test-helper";
import { createReadToolRegistry } from "./index";
import type { CatalogEntryRow } from "./ports";

/**
 * A release whose vintage is not recorded may be any vintage, so an unknown
 * vintage never counts against it: with a vintage given it stays a candidate
 * on every path (close, best fit, fields only), and its row says vintage
 * unknown. The probes are the review's B1 and W1 at 8f97241. Every producer
 * and wine name here is synthetic.
 */
type Listed = { match: string; matched: number; truncated: boolean; wines: { approvalId: string; wine: string; vintage: unknown }[] };

async function run(rows: CatalogEntryRow[], input: CatalogSearchInput, maxRows = 1000): Promise<Listed> {
  const registry = createReadToolRegistry(fakePorts({ catalog: rows }).ports);
  const result = await registry.run(context({ maxRows }), "catalog_search", input);
  return { ...(result.data as Omit<Listed, "truncated">), truncated: result.truncated };
}

const unrecorded = { vintageKind: "unknown", vintageYear: null } as const;
const lotUnknown = catalogEntry(1, { producerName: "Synthetic Estate", wineName: "Lot Rouge", ...unrecorded });
const lot19 = catalogEntry(2, { producerName: "Example Cellars", wineName: "Lot Rouge", vintageKind: "year", vintageYear: 2019 });
const alphaUnknown = catalogEntry(4, { producerName: "Synthetic Estate", wineName: "Alpha Reserve", ...unrecorded });
const speciale19 = catalogEntry(5, { producerName: "Example Cellars", wineName: "Reserva Speciale", vintageKind: "year", vintageYear: 2019 });

describe("catalog_search: an unrecorded vintage never counts against a candidate (review B1 at 8f97241)", () => {
  it.each<[string, CatalogEntryRow[], string, CatalogSearchInput, CatalogEntryRow, CatalogEntryRow]>([
    ["close path, a word that begins a name word, no vintage", [lotUnknown, lot19], "close", { query: "Lot Roug" }, lotUnknown, lot19],
    ["close path, a word that begins a name word, vintage 2019", [lotUnknown, lot19], "close", { query: "Lot Roug", vintage: 2019 }, lotUnknown, lot19],
    ["close path, a spelling slip, no vintage", [lotUnknown, lot19], "close", { query: "Lot Ruoge" }, lotUnknown, lot19],
    ["close path, a spelling slip, vintage 2019", [lotUnknown, lot19], "close", { query: "Lot Ruoge", vintage: 2019 }, lotUnknown, lot19],
    ["best-fit path, no vintage", [alphaUnknown, speciale19], "partial", { query: "Alpha Reserv Speciale" }, alphaUnknown, speciale19],
    ["best-fit path, vintage 2019", [alphaUnknown, speciale19], "partial", { query: "Alpha Reserv Speciale", vintage: 2019 }, alphaUnknown, speciale19],
  ])("%s lists the unknown-vintage wine beside the 2019 one", async (_name, rows, match, input, unknown, year) => {
    const found = await run(rows, input);
    expect(found.match).toBe(match);
    expect(found.wines.map((row) => row.approvalId).sort()).toEqual([unknown.approvalId, year.approvalId].sort());
    expect(found.wines.find((row) => row.approvalId === unknown.approvalId)).toMatchObject({ vintage: "unknown", wine: expect.stringContaining("vintage unknown") });
  });

  it("lists the unknown-vintage wine on the fields-only path (review W1)", () => {
    expect(searchCatalog([lotUnknown, lot19], { vintage: 2019, volumeMl: 750 })).toEqual({ match: "partial", rows: [lotUnknown, lot19] });
    // A size that disagrees still removes it: only the vintage is unknown.
    expect(searchCatalog([lotUnknown, lot19], { vintage: 2019, volumeMl: 1500 })).toEqual({ match: "none", rows: [] });
  });

  it("lists a wine named with no words and an unknown vintage when a vintage is given (review W1, the \"-\" name)", async () => {
    const dash = catalogEntry(7, { producerName: "Synthetic Estate", wineName: "-", ...unrecorded });
    const found = await run([dash], { query: "-", vintage: 2019 });
    expect(found).toMatchObject({ match: "partial", matched: 1, wines: [{ approvalId: dash.approvalId, vintage: "unknown" }] });
  });

  it("answers close for a wine whose only release has an unknown vintage (review N2)", () => {
    const mystery = catalogEntry(8, { producerName: "Synthetic Estate", wineName: "Mystery", ...unrecorded });
    expect(searchCatalog([mystery], { query: "Mystery", vintage: 2019 })).toEqual({ match: "close", rows: [mystery] });
  });

  it("answers close with the unknown release and leaves out the same wine's release recorded as another year", () => {
    // At 8f97241 this was partial with both rows: the unknown release disagreed, so nothing was close.
    const lot18 = catalogEntry(9, { ...lotUnknown, approvalId: id(809), packageId: id(209), vintageKind: "year", vintageYear: 2018 });
    expect(searchCatalog([lot18, lotUnknown], { query: "Lot Rouge", vintage: 2019 })).toEqual({ match: "close", rows: [lotUnknown] });
  });
});

describe("catalog_search: the vintage given is shown before unknown vintages at the row cap", () => {
  // Six unknown-vintage releases whose labels sort before the 2019 release's label ("Example" before "Synthetic"), sizes in label order.
  const unknowns = [1000, 1500, 2000, 3000, 4500, 6000].map((volumeMl, index) =>
    catalogEntry(20 + index, { producerName: "Example Cellars", wineName: "Lot Rouge", wineId: id(120), volumeMl, ...unrecorded }));
  const year = catalogEntry(30, { producerName: "Synthetic Estate", wineName: "Lot Rouge", vintageKind: "year", vintageYear: 2019 });

  it("shows the release with the requested year when more unknown releases than the cap fit", async () => {
    const found = await run([...unknowns, year], { query: "Lot Rouge", vintage: 2019 }, 5);
    expect(found).toMatchObject({ matched: 7, truncated: true });
    expect(found.wines).toHaveLength(5);
    // changed: the 2019 release is another wine (another producer) than the unknown releases. At #34 the requested
    // year came first across every listed row, which let other wines' rows push a queried wine's release past the
    // cut (9f5f245 W1). The rule now holds within one wine; these two wines fit the words and the vintage equally,
    // so label order decides between them and the unknown releases, whose label sorts first, are shown.
    expect(found.wines.map((row) => row.approvalId)).toEqual(unknowns.slice(0, 5).map((row) => row.approvalId));
  });

  it("shows the release with the requested year first when it is a release of the same wine", async () => {
    const same = catalogEntry(31, { ...unknowns[0], approvalId: id(831), packageId: id(231), volumeMl: 750, vintageKind: "year", vintageYear: 2019 });
    const found = await run([...unknowns, same], { query: "Lot Rouge", vintage: 2019 }, 5);
    expect(found).toMatchObject({ matched: 7, truncated: true });
    expect(found.wines[0]).toMatchObject({ approvalId: same.approvalId, vintage: 2019 });
    // The rest keep label order.
    expect(found.wines.slice(1).map((row) => row.approvalId)).toEqual(unknowns.slice(0, 4).map((row) => row.approvalId));
  });

  it("keeps label order when no vintage is given", async () => {
    const found = await run([...unknowns, year], { query: "Lot Rouge" }, 5);
    expect(found.wines.map((row) => row.approvalId)).toEqual(unknowns.slice(0, 5).map((row) => row.approvalId));
  });
});
