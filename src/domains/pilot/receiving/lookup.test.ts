import { describe, expect, it, vi } from "vitest";

import { lookupApprovedProduct } from "./lookup";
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
});
