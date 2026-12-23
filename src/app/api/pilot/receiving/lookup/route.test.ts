import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  FAKE_BUSINESS_A,
  FAKE_TWO_CONTEXTS,
  FAKE_VENUE_A1,
  fakeScopeClient,
  fakeVenueGrant,
} from "@/test/fixtures/pilot-scope-client";

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));

const listApproved = vi.hoisted(() => vi.fn());
vi.mock("@/adapters/pilot/receiving-catalog", () => ({
  createApprovedCatalogAdapter: () => ({ listApproved }),
}));

import { GET } from "./route";

const PACKAGE_750 = "40000000-0000-0000-0000-000000000001";
const PACKAGE_1500 = "40000000-0000-0000-0000-000000000002";

function request(params = ""): Request {
  return new Request(`http://localhost/api/pilot/receiving/lookup${params}`);
}

function approved(overrides: Record<string, unknown> = {}) {
  return {
    approvalId: "30000000-0000-0000-0000-000000000001",
    businessId: FAKE_BUSINESS_A,
    venueId: FAKE_VENUE_A1,
    packageId: PACKAGE_750,
    packageKind: "bottle",
    volumeMl: 750,
    releaseId: "70000000-0000-0000-0000-000000000001",
    vintageKind: "year",
    vintageYear: 2019,
    wineId: "80000000-0000-0000-0000-000000000001",
    wineName: "Clos Rougeard",
    producerId: "90000000-0000-0000-0000-000000000001",
    producerName: "Foucault",
    countryCode: "FR",
    ...overrides,
  };
}

describe("GET /api/pilot/receiving/lookup", () => {
  beforeEach(() => {
    createClientMock.mockReset();
    listApproved.mockReset();
    listApproved.mockResolvedValue([approved()]);
  });

  it("requires a verified session before reading anything", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient({ user: null }));
    const response = await GET(request("?q=foucault"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(listApproved).not.toHaveBeenCalled();
  });

  it("distinguishes an unavailable Auth service from a signed-out caller", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient({ user: null, authError: { status: 503 } }));
    expect((await GET(request("?q=foucault"))).status).toBe(503);
  });

  it("denies when no active grant covers an RLS-visible venue", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient({
      grants: { data: [fakeVenueGrant({ revoked_at: "2026-09-08T00:00:00.000Z" })], error: null },
    }));
    const response = await GET(request("?q=foucault"));
    expect(response.status).toBe(403);
    expect(listApproved).not.toHaveBeenCalled();
  });

  it("asks for a context, with the same envelope as the catalog route", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient(FAKE_TWO_CONTEXTS));
    const response = await GET(request("?q=foucault"));
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("pilot_context_required");
    expect(body.contexts).toHaveLength(2);
    expect(listApproved).not.toHaveBeenCalled();
  });

  it("rejects a missing, empty, duplicated or oversized query", async () => {
    for (const params of ["", "?q=", "?q=%20%20", "?q=a&q=b", `?q=${"x".repeat(201)}`]) {
      createClientMock.mockResolvedValueOnce(fakeScopeClient());
      const response = await GET(request(params));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: "Enter a product to look up." });
    }
  });

  it("confirms one exact canonical-identity match inside the resolved scope", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient());
    const response = await GET(request("?q=Foucault%20Clos%20Rougeard%202019%20750ml"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.scope).toMatchObject({ businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 });
    expect(body.result.kind).toBe("exact");
    expect(body.result.confirmable).toBe(true);
    expect(body.result.candidate).toMatchObject({ packageId: PACKAGE_750, volumeMl: 750 });
    expect(listApproved).toHaveBeenCalledWith({
      businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1,
    });
  });

  it("blocks confirmation when the query matches more than one identity", async () => {
    listApproved.mockResolvedValue([
      approved(),
      approved({
        approvalId: "30000000-0000-0000-0000-000000000002",
        packageId: PACKAGE_1500,
        volumeMl: 1500,
      }),
    ]);
    createClientMock.mockResolvedValue(fakeScopeClient());
    const response = await GET(request("?q=foucault"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result).toMatchObject({ kind: "ambiguous", confirmable: false, reason: "no_exact_identity" });
    expect(body.result.candidates).toHaveLength(2);
  });

  it("caps a broad loose match deterministically and says it was truncated, still non-confirmable", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => approved({
      approvalId: `30000000-0000-0000-0000-${String(1000 - i).padStart(12, "0")}`,
      packageId: `40000000-0000-0000-0000-${String(2000 + i).padStart(12, "0")}`,
      wineName: `Cuvee ${String(60 - i).padStart(2, "0")}`,
    }));
    listApproved.mockResolvedValue(rows);
    createClientMock.mockResolvedValue(fakeScopeClient());
    const first = await (await GET(request("?q=750"))).json();
    listApproved.mockResolvedValue([...rows].reverse());
    createClientMock.mockResolvedValue(fakeScopeClient());
    const second = await (await GET(request("?q=750"))).json();
    for (const body of [first, second]) {
      expect(body.result).toMatchObject({
        kind: "ambiguous", confirmable: false, reason: "no_exact_identity",
        truncated: true, totalCandidates: 60,
      });
      expect(body.result.candidates).toHaveLength(25);
    }
    expect(second.result.candidates).toEqual(first.result.candidates);
    const names = first.result.candidates.map((c: { wineName: string }) => c.wineName);
    expect(names).toEqual([...names].sort());
    expect(names[0]).toBe("Cuvee 01");
  });

  it("does not flag truncation at or under the cap", async () => {
    listApproved.mockResolvedValue(Array.from({ length: 25 }, (_, i) => approved({
      approvalId: `30000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`,
      wineName: `Cuvee ${i}`,
    })));
    createClientMock.mockResolvedValue(fakeScopeClient());
    const body = await (await GET(request("?q=750"))).json();
    expect(body.result.candidates).toHaveLength(25);
    expect(body.result).toMatchObject({ truncated: false, totalCandidates: 25, confirmable: false });
  });

  it("reports an unmatched query as not found rather than guessing", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient());
    const body = await (await GET(request("?q=chateau%20nowhere"))).json();
    expect(body.result).toEqual({ kind: "not_found", confirmable: false });
  });

  it("never returns cost or source columns", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient());
    const body = await (await GET(request("?q=foucault%20clos%20rougeard%202019%20750%20ml"))).json();
    expect(JSON.stringify(body)).not.toMatch(/cost|currency|sourceRef/);
  });

  it("reports a catalog fault as unavailability without describing it", async () => {
    listApproved.mockRejectedValue(new Error("approved_catalog_unavailable"));
    createClientMock.mockResolvedValue(fakeScopeClient());
    const response = await GET(request("?q=foucault"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: "Pilot data is temporarily unavailable." });
  });

  it("says which wines of a short search the catalog lists twice", async () => {
    const copy = (end: string) => approved({ approvalId: `30000000-0000-0000-0000-00000000000${end}`, wineName: "Hill Red" });
    listApproved.mockResolvedValue([approved(), copy("2"), copy("3")]);
    createClientMock.mockResolvedValue(fakeScopeClient());
    const body = await (await GET(request("?q=foucault"))).json();
    expect(body.result.reason).toBe("no_exact_identity");
    expect(body.result.duplicates).toEqual([copy("2").approvalId, copy("3").approvalId]);
  });
});
