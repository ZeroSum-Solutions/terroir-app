import { describe, expect, it, vi } from "vitest";

import { lookupApprovedProduct, normalizeIdentityText } from "./lookup";
import type { ApprovedCatalogPort, ApprovedCatalogRow } from "./types";

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const VENUE = "22222222-2222-4222-8222-222222222222";
const OTHER_VENUE = "33333333-3333-4333-8333-333333333333";

function row(overrides: Partial<ApprovedCatalogRow> = {}): ApprovedCatalogRow {
  return {
    approvalId: "aaaaaaaa-0000-4000-8000-000000000001",
    businessId: BUSINESS,
    venueId: VENUE,
    packageId: "bbbbbbbb-0000-4000-8000-000000000001",
    packageKind: "bottle",
    volumeMl: 750,
    releaseId: "cccccccc-0000-4000-8000-000000000001",
    vintageKind: "year",
    vintageYear: 2019,
    wineId: "dddddddd-0000-4000-8000-000000000001",
    wineName: "Clos de la Roche",
    producerId: "eeeeeeee-0000-4000-8000-000000000001",
    producerName: "Domaine Dujac",
    countryCode: "FR",
    ...overrides,
  };
}

function portReturning(rows: ApprovedCatalogRow[]): ApprovedCatalogPort {
  return { listApproved: vi.fn(() => Promise.resolve(rows)) };
}

describe("lookupApprovedProduct", () => {
  it("confirms a single exact canonical identity match", async () => {
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "Domaine Dujac Clos de la Roche 2019 750ml" },
      { catalog: portReturning([row(), row({ approvalId: "aaaaaaaa-0000-4000-8000-000000000002", wineName: "Morey-Saint-Denis" })]) },
    );

    expect(result.kind).toBe("exact");
    expect(result.confirmable).toBe(true);
    if (result.kind !== "exact") throw new Error("expected an exact match");
    expect(result.candidate.approvalId).toBe("aaaaaaaa-0000-4000-8000-000000000001");
  });

  it("treats punctuation, accents and casing as the same canonical identity", async () => {
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "  domaine  dujac, clos-de-la-roche 2019 750 ML " },
      { catalog: portReturning([row()]) },
    );

    expect(result.kind).toBe("exact");
  });

  it("blocks confirmation when two approvals share one canonical identity", async () => {
    const duplicate = row({ approvalId: "aaaaaaaa-0000-4000-8000-000000000009" });
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "Domaine Dujac Clos de la Roche 2019 750ml" },
      { catalog: portReturning([row(), duplicate]) },
    );

    expect(result.kind).toBe("ambiguous");
    expect(result.confirmable).toBe(false);
    if (result.kind !== "ambiguous") throw new Error("expected ambiguity");
    expect(result.candidates.map((candidate) => candidate.approvalId)).toEqual([
      "aaaaaaaa-0000-4000-8000-000000000001",
      "aaaaaaaa-0000-4000-8000-000000000009",
    ]);
    expect(result.reason).toBe("duplicate_identity");
  });

  it("blocks confirmation on a single fuzzy-only match rather than auto-picking it", async () => {
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "dujac clos roche" },
      { catalog: portReturning([row()]) },
    );

    expect(result.kind).toBe("ambiguous");
    expect(result.confirmable).toBe(false);
    if (result.kind !== "ambiguous") throw new Error("expected ambiguity");
    expect(result.candidates).toHaveLength(1);
    expect(result.reason).toBe("no_exact_identity");
  });

  it("blocks confirmation when several rows match the same partial text", async () => {
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "dujac" },
      {
        catalog: portReturning([
          row(),
          row({ approvalId: "aaaaaaaa-0000-4000-8000-000000000003", volumeMl: 1500 }),
        ]),
      },
    );

    expect(result.kind).toBe("ambiguous");
    if (result.kind !== "ambiguous") throw new Error("expected ambiguity");
    expect(result.candidates).toHaveLength(2);
  });

  it("reports not_found when nothing in the approved catalog matches", async () => {
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "Krug Grande Cuvee" },
      { catalog: portReturning([row()]) },
    );

    expect(result.kind).toBe("not_found");
    expect(result.confirmable).toBe(false);
  });

  it("reports not_found for a blank query instead of listing the whole catalog", async () => {
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "   " },
      { catalog: portReturning([row()]) },
    );

    expect(result.kind).toBe("not_found");
  });

  it("never widens scope when the port returns rows from another venue", async () => {
    const foreign = row({ approvalId: "aaaaaaaa-0000-4000-8000-000000000004", venueId: OTHER_VENUE });
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "Domaine Dujac Clos de la Roche 2019 750ml" },
      { catalog: portReturning([foreign]) },
    );

    expect(result.kind).toBe("not_found");
  });

  it("passes the caller's scope through to the catalog port unchanged", async () => {
    const catalog = portReturning([row()]);
    await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "dujac" },
      { catalog },
    );

    expect(catalog.listApproved).toHaveBeenCalledWith({ businessId: BUSINESS, venueId: VENUE });
  });

  it("distinguishes non-vintage and unknown releases from a declared year", async () => {
    const nonVintage = row({
      approvalId: "aaaaaaaa-0000-4000-8000-000000000005",
      vintageKind: "non_vintage",
      vintageYear: null,
    });
    const result = await lookupApprovedProduct(
      { scope: { businessId: BUSINESS, venueId: VENUE }, text: "Domaine Dujac Clos de la Roche NV 750ml" },
      { catalog: portReturning([row(), nonVintage]) },
    );

    expect(result.kind).toBe("exact");
    if (result.kind !== "exact") throw new Error("expected an exact match");
    expect(result.candidate.approvalId).toBe("aaaaaaaa-0000-4000-8000-000000000005");
  });

  it("keeps the letters of another script, so two wines that differ only there are two wines", async () => {
    const red = row({ producerName: "Kura", wineName: "\u8d64", vintageYear: 2021 }), white = row({ approvalId: "aaaaaaaa-0000-4000-8000-000000000002", producerName: "Kura", wineName: "\u767d", vintageYear: 2021 });
    const ask = (text: string, rows: ApprovedCatalogRow[]) => lookupApprovedProduct({ scope: { businessId: BUSINESS, venueId: VENUE }, text }, { catalog: portReturning(rows) });
    expect(await ask("Kura \u767d 2021 750 ml", [red])).toEqual({ kind: "not_found", confirmable: false });
    expect(await ask("Kura \u767d 2021 750 ml", [red, white])).toMatchObject({ kind: "exact", candidate: { wineName: "\u767d" } });
    expect(await ask("\u8d64", [red, white])).toMatchObject({ kind: "ambiguous", duplicates: [], candidates: [{ wineName: "\u8d64" }] });
  });

  it("names wines the catalog lists twice in a short search too, also when only one copy would show", async () => {
    const copies = ["2", "3"].map((end) => row({ approvalId: `aaaaaaaa-0000-4000-8000-00000000000${end}`, packageId: `bbbbbbbb-0000-4000-8000-00000000000${end}`, wineName: "Hill Red" }));
    const result = await lookupApprovedProduct({ scope: { businessId: BUSINESS, venueId: VENUE }, text: "dujac" }, { catalog: portReturning([row(), ...copies]) });
    expect(result).toMatchObject({ kind: "ambiguous", reason: "no_exact_identity", duplicates: copies.map((copy) => copy.approvalId) });
    expect(result.kind === "ambiguous" && result.candidates).toHaveLength(3);
  });

  it.each([["Ch\u00e2teau Nº5, 750ml", "chateau n 5 750 ml"], ["C\u0153ur 1er", "c\u0153ur 1 er"], ["\u304c\u3064 12\u5e74", "\u304c\u3064 12 \u5e74"], ["M\u02bbkai", "m kai"]])("normalizes %s", (text, expected) => {
    expect(normalizeIdentityText(text)).toBe(expected);
  });

  it("keeps letters apart that only a mark tells apart in another script, and still forgives accents", async () => {
    expect(normalizeIdentityText("Kura \u041c\u0430\u0439")).not.toBe(normalizeIdentityText("Kura \u041c\u0430\u0438"));
    expect(normalizeIdentityText("\u039e\u03b9\u03bd\u03cc\u03bc\u03b1\u03c5\u03c1\u03bf")).toBe(normalizeIdentityText("\u039e\u0399\u039d\u039f\u039c\u0391\u03a5\u03a1\u039f"));
    expect(normalizeIdentityText("Vi\u1ec7t \u0043\u0327\u0301a")).toBe("viet ca");
    const only = row({ producerName: "Kura", wineName: "\u041c\u0430\u0438" });
    const found = await lookupApprovedProduct({ scope: { businessId: BUSINESS, venueId: VENUE } as never, text: "Kura \u041c\u0430\u0439 2019 750 ml" }, { catalog: { listApproved: async () => [only] } });
    expect(found.kind).toBe("not_found");
  });
});
