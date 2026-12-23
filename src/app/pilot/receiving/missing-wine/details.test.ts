import { describe, expect, it } from "vitest";

import { id } from "@/domains/custody/fixtures.test-helper";
import { lookupApprovedProduct } from "@/domains/pilot/receiving/lookup";
import { reviewedPackageSchema } from "@/domains/pilot/receiving/review-draft";
import { newDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { ApprovedCatalogRow } from "@/domains/pilot/receiving/types";
import type { LookupResultView } from "../receiving-api";
import { alreadyListed, factsOf, noteForOwner, pickAdded, queryFor, type AddedWine, type MissingWineFacts } from "./details";

const scope = { businessId: id(1), venueId: id(2) };
const added = (patch: Partial<AddedWine> = {}): AddedWine => ({ line: 1, producer: "Château Example", wine: "Côte d’Or 1er", vintageKind: "year", vintageYear: 2020, volumeMl: 750, packageId: id(41), approvalId: id(31), outcome: "added", ...patch });
const listed = (wine: AddedWine, patch: Partial<ApprovedCatalogRow> = {}): ApprovedCatalogRow => ({ approvalId: wine.approvalId, ...scope, packageId: wine.packageId, packageKind: "bottle", volumeMl: wine.volumeMl, releaseId: id(51),
  vintageKind: wine.vintageKind, vintageYear: wine.vintageYear, wineId: id(61), wineName: wine.wine, producerId: id(71), producerName: wine.producer, countryCode: null, ...patch });

/** The real lookup, as the route answers it. */
async function look(wine: AddedWine, catalog: ApprovedCatalogRow[]): Promise<LookupResultView> {
  const result = await lookupApprovedProduct({ scope: scope as never, text: queryFor(wine) }, { catalog: { listApproved: async () => catalog } });
  const plain = (row: unknown) => reviewedPackageSchema.strip().parse(row);
  return (result.kind === "exact" ? { ...result, candidate: plain(result.candidate) }
    : result.kind === "ambiguous" ? { ...result, candidates: result.candidates.slice(0, 25).map(plain), truncated: result.candidates.length > 25, totalCandidates: result.candidates.length } : result) as LookupResultView;
}

describe("finding the wine that was just added", () => {
  it.each([
    ["a year", {}], ["non-vintage", { vintageKind: "non_vintage", vintageYear: null }], ["an unknown vintage", { vintageKind: "unknown", vintageYear: null }], ["a magnum", { volumeMl: 1500 }],
  ] as const)("finds %s exactly, beside other vintages and sizes of the same wine", async (_name, patch) => {
    const wine = added(patch);
    const others = [listed(wine, { approvalId: id(32), packageId: id(42), vintageKind: "year", vintageYear: 1999 }), listed(wine, { approvalId: id(33), packageId: id(43), volumeMl: 375 })];
    const result = await look(wine, [...others, listed(wine)]);
    expect(result.kind).toBe("exact"); expect(pickAdded(result, wine)).toMatchObject({ approvalId: wine.approvalId, packageId: wine.packageId });
  });
  it("still finds a wine whose names are too long for one search", async () => {
    const wine = added({ producer: `Example ${"Estate ".repeat(25)}`.trim(), wine: `River ${"Parcel ".repeat(25)}`.trim() });
    expect(queryFor(wine).length).toBeLessThanOrEqual(200);
    expect(pickAdded(await look(wine, [listed(wine, { approvalId: id(32), packageId: id(42), wineName: wine.wine + " Two" }), listed(wine)]), wine)).toMatchObject({ approvalId: wine.approvalId });
  });
  it("never takes another approval, and never one the catalog has twice", async () => {
    const wine = added();
    expect(pickAdded(await look(wine, [listed(wine, { approvalId: id(99) })]), wine)).toBeNull();
    expect(pickAdded(await look(wine, [listed(wine), listed(wine, { approvalId: id(99), packageId: id(98) })]), wine)).toBe("twice");
    expect(pickAdded(await look(wine, []), wine)).toBeNull();
  });
});

describe("the note for an owner", () => {
  const facts: MissingWineFacts = { words: "Other House Unknown Wine 2015", named: null, row: { sourceRow: 3, planned: "4", sourceRef: "INV-7" }, substituted: false, offered: false };
  it("says which wine, where, how many and on which invoice", () => {
    expect(noteForOwner(facts, "Venue").split("\n")).toEqual(["This wine is not on the wine list at Venue.", "Wine: Other House Unknown Wine 2015", "Delivery row: 3", "Ordered: 4", "Invoice or delivery note: INV-7", "An owner can add it in Terroir under Set up. Then it can be received."]);
  });
  it("leaves out what nobody stated, and never calls the ordered wine the one that came", () => {
    expect(noteForOwner({ ...facts, row: null }, "Venue")).not.toContain("Ordered");
    const note = noteForOwner({ ...facts, substituted: true }, "Venue"); expect(note).toContain("It came instead of: Other House Unknown Wine 2015"); expect(note).not.toContain("Wine: ");
  });
});

describe("what the form may be filled in with", () => {
  const row = { ...newDeliveryRow(id(80), 2, "Other House Unknown Wine", "INV-7") };
  const wineOf = (wine: string) => factsOf(row, new Map([[2, { producer: "Other House", wine }]]), false).named;
  it.each(["Unknown Wine 2015", "Unknown Wine 750 ml", "Unknown Wine 1.5L", "Unknown Wine 6x750", "Unknown Wine NV", "Unknown Wine case",
    "Unknown Wine N/V", "Unknown Wine N.V.", "Unknown Wine nonvintage", "Unknown Wine non-vintage", "Unknown Wine '15", "Unknown Wine ’15", "Unknown Wine 0.75", "Unknown Wine 0,375", "Unknown Wine 1.5", "Unknown Wine 750",
    "Unknown Wine Magnum", "Magnums Unknown Wine", "Unknown Wine Double Magnum", "Unknown Wine Jéroboam", "Unknown Wine half bottle", "Unknown Wine half-bottles"])("leaves the wine blank for “%s”", (wine) => {
    expect(wineOf(wine)).toEqual({ producer: "Other House", wine: "" });
  });
  it.each(["Unknown Wine", "1865 Reserve", "Cuvée No. 7", "Cuvée No.5", "Lot.2", "1er Cru", "1,000 Stories", "Cuvée 15", "L'Envie d'11 Amis", "Brut Impérial", "Demi-Sec", "Canvas"])("keeps “%s”", (wine) => { expect(wineOf(wine)).toEqual({ producer: "Other House", wine }); });
  it("gives nothing for a wine that came instead", () => { expect(factsOf({ ...row, disposition: "substitution" }, new Map([[2, { producer: "Other House", wine: "Unknown Wine" }]]), false).named).toBeNull(); });
});

describe("a wine that is on the list before it is added", () => {
  const line = { producer: "Chateau Example", wine: "Cote d'Or 1er", vintageKind: "year", vintageYear: 2020, volumeMl: 750 } as const;
  it("is the same wine under another accent or punctuation, and no other vintage or size", async () => {
    const wine = added();
    expect(alreadyListed(await look(wine, [listed(wine)]), line)).toMatchObject({ approvalId: wine.approvalId });
    expect(alreadyListed(await look(wine, [listed(wine, { vintageYear: 2019 })]), line)).toBeNull(); expect(alreadyListed(await look(wine, []), line)).toBeNull();
    expect(alreadyListed(await look(wine, [listed(wine), listed(wine, { approvalId: id(99) })]), line)).toBe("twice");
  });
  it("is found when its names are too long for one search", async () => {
    const wine = added({ producer: `Example ${"Estate ".repeat(25)}`.trim(), wine: `River ${"Parcel ".repeat(25)}`.trim() });
    const other = listed(wine, { approvalId: id(32), packageId: id(42), wineName: `${wine.wine} Two` });
    expect(alreadyListed(await look(wine, [other, listed(wine)]), wine)).toMatchObject({ approvalId: wine.approvalId });
    expect(alreadyListed(await look(wine, [other]), wine)).toBeNull();
    expect(pickAdded(await look(wine, [listed(wine), listed(wine, { approvalId: id(99), packageId: id(98) })]), wine)).toBe("twice");
  });
  it("is not decided when a shortened search has more answers than it shows", async () => {
    const wine = added({ producer: `Example ${"Estate ".repeat(25)}`.trim(), wine: `River ${"Parcel ".repeat(25)}`.trim() });
    const others = (count: number) => Array.from({ length: count }, (_, n) => listed(wine, { approvalId: id(100 + n), packageId: id(200 + n), wineName: `${wine.wine} ${n}` }));
    const cut = await look(wine, [...others(25), listed(wine)]);
    expect(alreadyListed(cut, wine)).toBe("unchecked"); expect(pickAdded(cut, wine)).toBe("unchecked");
    const whole = await look(wine, [...others(24), listed(wine)]);
    expect(alreadyListed(whole, wine)).toMatchObject({ approvalId: wine.approvalId }); expect(pickAdded(whole, wine)).toMatchObject({ approvalId: wine.approvalId });
  });
  it("is not the same wine when the names are split differently between producer and wine", async () => {
    const wine = added({ producer: "Hill", wine: "Farm Red" }), result = await look(wine, [listed(wine)]);
    expect(alreadyListed(result, { ...wine, producer: "Hill Farm", wine: "Red" })).toEqual({ alike: "producer Hill, wine Farm Red" });
    expect(alreadyListed(result, { ...wine, producer: "HILL", wine: "Farm, Red" })).toMatchObject({ approvalId: wine.approvalId });
  });
  it("is never a can or another wine that the search reads the same way", async () => {
    const wine = added(), can = await look(wine, [listed(wine, { packageKind: "can" })]);
    expect(alreadyListed(can, line)).toEqual({ alike: "producer Château Example, wine Côte d’Or 1er, as a can" });
    const greek = added({ producer: "Κτήμα", wine: "Άλφα" }); expect(alreadyListed(await look(greek, [listed(greek)]), { ...greek, wine: "Βήτα" })).toEqual({ alike: "producer Κτήμα, wine Άλφα" });
    expect(alreadyListed(await look(greek, [listed(greek)]), { ...greek, wine: "άλφα" })).toMatchObject({ approvalId: greek.approvalId });
  });
});
