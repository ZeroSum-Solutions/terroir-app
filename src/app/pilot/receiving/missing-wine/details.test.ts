import { describe, expect, it } from "vitest";

import { id } from "@/domains/custody/fixtures.test-helper";
import { lookupApprovedProduct } from "@/domains/pilot/receiving/lookup";
import { reviewedPackageSchema } from "@/domains/pilot/receiving/review-draft";
import type { ApprovedCatalogRow } from "@/domains/pilot/receiving/types";
import type { LookupResultView } from "../receiving-api";
import { noteForOwner, pickAdded, queryFor, type AddedWine, type MissingWineFacts } from "./details";

const scope = { businessId: id(1), venueId: id(2) };
const added = (patch: Partial<AddedWine> = {}): AddedWine => ({ line: 1, producer: "Château Example", wine: "Côte d’Or 1er", vintageKind: "year", vintageYear: 2020, volumeMl: 750, packageId: id(41), approvalId: id(31), outcome: "added", ...patch });
const listed = (wine: AddedWine, patch: Partial<ApprovedCatalogRow> = {}): ApprovedCatalogRow => ({ approvalId: wine.approvalId, ...scope, packageId: wine.packageId, packageKind: "bottle", volumeMl: wine.volumeMl, releaseId: id(51),
  vintageKind: wine.vintageKind, vintageYear: wine.vintageYear, wineId: id(61), wineName: wine.wine, producerId: id(71), producerName: wine.producer, countryCode: null, ...patch });

/** The real lookup, as the route answers it. */
async function look(wine: AddedWine, catalog: ApprovedCatalogRow[]): Promise<LookupResultView> {
  const result = await lookupApprovedProduct({ scope: scope as never, text: queryFor(wine) }, { catalog: { listApproved: async () => catalog } });
  const plain = (row: unknown) => reviewedPackageSchema.strip().parse(row);
  return (result.kind === "exact" ? { ...result, candidate: plain(result.candidate) } : result.kind === "ambiguous" ? { ...result, candidates: result.candidates.map(plain) } : result) as LookupResultView;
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
