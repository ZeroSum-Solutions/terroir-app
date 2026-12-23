import { describe, expect, it } from "vitest";

import {
  ReceivingAdapterError,
  createApprovedCatalogAdapter,
  createAuthorityAdapter,
  readApprovedCatalog,
  type ReceivingDb,
} from "./receiving-catalog";
import { fakePostgrest } from "./postgrest-fake.test-helper";
import { fakeSupabase, catalogRow, BUSINESS, PACKAGE, SCOPE, VENUE, ACTOR } from "./test-doubles";
import { lookupApprovedProduct, type AuthorityRequest } from "@/domains/pilot/receiving";

describe("approved catalog adapter", () => {
  it("reads the approved projection in scope and camel-cases every column", async () => {
    const { client, calls } = fakeSupabase();
    const rows = await createApprovedCatalogAdapter(client).listApproved(SCOPE);
    expect(calls.from).toEqual(["pilot_v1_approved_catalog", "pilot_v1_approved_catalog"]); // the second read is the empty page that ends the keyset scan
    expect(calls.eq).toEqual([["business_id", BUSINESS], ["venue_id", VENUE], ["business_id", BUSINESS], ["venue_id", VENUE]]);
    expect(calls.select[0]).not.toMatch(/cost|currency/);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      approvalId: "30000000-0000-0000-0000-000000000001",
      businessId: BUSINESS,
      venueId: VENUE,
      packageId: PACKAGE,
      volumeMl: 750,
      producerName: "Foucault",
      wineName: "Clos Rougeard",
      vintageKind: "year",
      vintageYear: 2019,
    });
  });

  it("narrows to one package when the caller names one", async () => {
    const { client, calls } = fakeSupabase();
    await readApprovedCatalog(client, SCOPE, PACKAGE);
    expect(calls.eq).toContainEqual(["package_id", PACKAGE]);
  });

  it("returns approved products beyond the API's 1,000-row page", async () => {
    const { client, calls } = fakeSupabase({ sequences: {
      pilot_v1_approved_catalog: [
        { data: Array.from({ length: 1000 }, (_, index) => catalogRow({ approval_id: `30000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}` })), error: null },
        { data: [catalogRow({ approval_id: "30000000-0000-0000-0000-000000001001", package_id: "later-package" })], error: null },
      ],
    } });
    const rows = await readApprovedCatalog(client, SCOPE);
    expect(rows).toHaveLength(1001);
    expect(rows[1000].packageId).toBe("later-package");
    expect(calls.range).toEqual([[0, 999], [0, 999], [0, 999]]);
    expect(calls.order).toEqual(["approval_id", "approval_id", "approval_id"]);
    expect(calls.eq).toEqual([
      ["business_id", BUSINESS], ["venue_id", VENUE],
      ["business_id", BUSINESS], ["venue_id", VENUE],
      ["business_id", BUSINESS], ["venue_id", VENUE],
    ]);
  });

  it("reads a venue catalog above 10,000 approvals exactly, once, in scope", async () => {
    const data = Array.from({ length: 12_345 }, (_, index) => catalogRow({
      approval_id: `30000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
    }));
    const { client, calls } = fakeSupabase({ relations: { pilot_v1_approved_catalog: { data, error: null } } });
    const rows = await readApprovedCatalog(client, SCOPE);
    expect(rows.map((row) => row.approvalId)).toEqual(data.map((row) => row.approval_id));
    expect(calls.eq.every(([column, value]) => (column === "business_id" && value === BUSINESS) || (column === "venue_id" && value === VENUE))).toBe(true);
    expect(calls.select.join()).not.toMatch(/cost|currency/);
  });

  it("lets receiving lookup find a product at a venue with more than 10,000 approvals", async () => {
    const data = Array.from({ length: 10_050 }, (_, index) => catalogRow({
      approval_id: `30000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
      wine_name: `Wine ${index}`,
    }));
    data[10_049] = { ...data[10_049], producer_name: "Zed", wine_name: "Last Cuvee", vintage_kind: "non_vintage" };
    const { client } = fakeSupabase({ relations: { pilot_v1_approved_catalog: { data, error: null } } });
    const result = await lookupApprovedProduct(
      { scope: SCOPE, text: "Zed Last Cuvee NV 750ml" },
      { catalog: createApprovedCatalogAdapter(client) },
    );
    expect(result).toMatchObject({ kind: "exact", candidate: { approvalId: data[10_049].approval_id } });
  });

  it("does not skip the next approval when an earlier approval is withdrawn between pages", async () => {
    const data = Array.from({ length: 1001 }, (_, index) => catalogRow({
      approval_id: `30000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
    }));
    const finalId = data[1000].approval_id;
    let pages = 0;
    const { client } = fakeSupabase({ relations: { pilot_v1_approved_catalog: { data, error: null } },
      afterCatalogPage: () => { if (++pages === 1) data.shift(); },
    });
    const rows = await readApprovedCatalog(client, SCOPE);
    expect(rows).toHaveLength(1001);
    expect(rows[1000].approvalId).toBe(finalId);
  });

  it("continues past a short page so a hosted row cap below 1000 cannot truncate the catalog", async () => {
    const page = (from: number) => ({ data: Array.from({ length: 3 }, (_, index) => catalogRow({ approval_id: `30000000-0000-0000-0000-${String(from + index).padStart(12, "0")}` })), error: null });
    const { client, calls } = fakeSupabase({ sequences: { pilot_v1_approved_catalog: [page(1), page(4), { data: [], error: null }] } });
    expect(await readApprovedCatalog(client, SCOPE)).toHaveLength(6);
    expect(calls.range).toHaveLength(3);
  });

  it("refuses a page that does not advance the cursor instead of looping", async () => {
    const row = catalogRow({ approval_id: "30000000-0000-0000-0000-000000000005" });
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "gt", "order", "range"]) chain[method] = () => chain;
    chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [row], error: null }).then(resolve);
    const client = { from: () => chain } as unknown as ReceivingDb;
    await expect(readApprovedCatalog(client, SCOPE)).rejects.toBeInstanceOf(ReceivingAdapterError);
  });

  it("rejects a later page fault instead of returning a partial catalog", async () => {
    const { client } = fakeSupabase({ sequences: {
      pilot_v1_approved_catalog: [
        { data: Array.from({ length: 1000 }, (_, index) => catalogRow({ approval_id: `30000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}` })), error: null },
        { data: null, error: { code: "PGRST000" } },
      ],
    } });
    await expect(readApprovedCatalog(client, SCOPE)).rejects.toBeInstanceOf(ReceivingAdapterError);
  });

  it("reports a projection fault as an adapter error, never as a domain rejection", async () => {
    const { client } = fakeSupabase({
      relations: { pilot_v1_approved_catalog: { data: null, error: { code: "PGRST116" } } },
    });
    await expect(createApprovedCatalogAdapter(client).listApproved(SCOPE))
      .rejects.toBeInstanceOf(ReceivingAdapterError);
  });

  it("refuses a row the projection contract does not describe", async () => {
    const { client } = fakeSupabase({
      relations: {
        pilot_v1_approved_catalog: { data: [catalogRow({ volume_ml: "750" })], error: null },
      },
    });
    await expect(createApprovedCatalogAdapter(client).listApproved(SCOPE))
      .rejects.toBeInstanceOf(ReceivingAdapterError);
  });
});

function grant(overrides: Record<string, unknown> = {}) {
  return {
    tenant_id: BUSINESS,
    scope_kind: "venue",
    venue_id: VENUE,
    revoked_at: null,
    can_receive: true,
    can_correct: false,
    enter_cost: false,
    view_cost: false,
    ...overrides,
  };
}

function authorityClient(rows: unknown[]): ReceivingDb {
  return fakeSupabase({ relations: { scope_grants: { data: rows, error: null } } }).client;
}

const RECEIVE_REQUEST: AuthorityRequest = {
  actorId: ACTOR,
  businessId: BUSINESS,
  venueId: VENUE,
  required: ["can_receive"],
};

describe("authority pre-flight", () => {
  it("allows a venue grant that carries every required capability", async () => {
    const decision = await createAuthorityAdapter(authorityClient([grant()]))
      .decide({ ...RECEIVE_REQUEST, required: ["can_receive"] });
    expect(decision).toEqual({ allowed: true });
  });

  it("allows a business-wide grant covering the venue", async () => {
    const rows = [grant({ scope_kind: "business_all", venue_id: null })];
    await expect(createAuthorityAdapter(authorityClient(rows)).decide({ ...RECEIVE_REQUEST }))
      .resolves.toEqual({ allowed: true });
  });

  it("finds this venue's grant however many other venues the person has", async () => {
    const others = Array.from({ length: 1001 }, (_, n) => grant({ venue_id: `20000000-0000-4000-8000-${String(n + 100).padStart(12, "0")}` }));
    const client = (rows: Record<string, unknown>[]) => fakePostgrest({ scope_grants: rows as never }, { rowCap: 1000 }).client as unknown as ReceivingDb;
    await expect(createAuthorityAdapter(client([...others, grant()])).decide({ ...RECEIVE_REQUEST })).resolves.toEqual({ allowed: true });
    await expect(createAuthorityAdapter(client([...others, grant({ scope_kind: "business_all", venue_id: null })])).decide({ ...RECEIVE_REQUEST })).resolves.toEqual({ allowed: true });
    await expect(createAuthorityAdapter(client(others)).decide({ ...RECEIVE_REQUEST })).resolves.toEqual({ allowed: false });
  });

  it("refuses a grant for another venue, another business, or a revoked one", async () => {
    const denied = [
      grant({ venue_id: "20000000-0000-0000-0000-0000000000ff" }),
      grant({ tenant_id: "10000000-0000-0000-0000-0000000000ff" }),
      grant({ revoked_at: "2026-09-08T00:00:00.000Z" }),
      grant({ scope_kind: "personal", venue_id: null }),
      grant({ can_receive: false }),
    ];
    for (const row of denied) {
      await expect(createAuthorityAdapter(authorityClient([row])).decide({ ...RECEIVE_REQUEST }))
        .resolves.toEqual({ allowed: false });
    }
  });

  it("will not assemble one authority out of two grants, as the RPC will not", async () => {
    const rows = [grant({ enter_cost: true, view_cost: false }), grant({
      can_receive: false, enter_cost: false, view_cost: true,
    })];
    await expect(createAuthorityAdapter(authorityClient(rows)).decide({
      ...RECEIVE_REQUEST,
      required: ["can_receive", "enter_cost", "view_cost"],
    })).resolves.toEqual({ allowed: false });
  });

  it("allows a costed receive only when one grant enters AND views cost", async () => {
    const rows = [grant({ enter_cost: true, view_cost: true })];
    await expect(createAuthorityAdapter(authorityClient(rows)).decide({
      ...RECEIVE_REQUEST,
      required: ["can_receive", "enter_cost", "view_cost"],
    })).resolves.toEqual({ allowed: true });
  });

  it("treats an unreadable grant relation as a fault, not as a denial", async () => {
    const { client } = fakeSupabase({
      relations: { scope_grants: { data: null, error: { code: "PGRST301" } } },
    });
    await expect(createAuthorityAdapter(client).decide({ ...RECEIVE_REQUEST }))
      .rejects.toBeInstanceOf(ReceivingAdapterError);
  });
});

describe("receiving read boundaries", () => {
  it("omits all cost fields for a catalog viewer without cost access", async () => {
    const row = catalogRow({
      producer_name: "Producer A", wine_name: "Item A",
      cost_minor: "private", currency: "private", cost: { amount: "private" },
    });
    const { client, calls } = fakeSupabase({ relations: {
      scope_grants: { data: [grant({ can_view_catalog: true, view_cost: false })], error: null },
      pilot_v1_approved_catalog: { data: [row], error: null },
    } });
    await expect(createAuthorityAdapter(client).decide({ ...RECEIVE_REQUEST, required: ["view_cost"] }))
      .resolves.toEqual({ allowed: false });
    const rows = await readApprovedCatalog(client, SCOPE);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual([
      "approvalId", "businessId", "venueId", "packageId", "packageKind", "volumeMl",
      "releaseId", "vintageKind", "vintageYear", "wineId", "wineName", "producerId",
      "producerName", "countryCode",
    ].sort());
    expect(calls.select.slice(1).join()).not.toMatch(/cost|currency/i);
  });

  it("reads the approved view directly without looking up catalog flags", async () => {
    // Catalog visibility is supplied by the view and the upstream scope reader.
    const { client, calls } = fakeSupabase({ relations: {
      scope_grants: { data: [], error: null },
      pilot_v1_approved_catalog: { data: [], error: null },
    } });
    expect(await readApprovedCatalog(client, SCOPE)).toEqual([]);
    expect(calls.from).toEqual(["pilot_v1_approved_catalog"]);
  });

  it("uses the client's grant rows without matching the request actor or rechecking catalog visibility", async () => {
    // The pre-flight assumes the authenticated client already confines the grant rows.
    const { client, calls } = fakeSupabase({ relations: {
      scope_grants: { data: [grant({ actor_id: "50000000-0000-0000-0000-000000000002", can_view_catalog: false })], error: null },
    } });
    await expect(createAuthorityAdapter(client).decide(RECEIVE_REQUEST)).resolves.toEqual({ allowed: true });
    expect(calls.from).toEqual(["scope_grants"]);
    expect(calls.eq).toEqual([["tenant_id", BUSINESS]]);
    expect(calls.select).toEqual([
      "tenant_id,scope_kind,venue_id,revoked_at,can_receive,can_correct,enter_cost,view_cost",
    ]);
  });

  it("does not derive correction from an owner label or receiving permission", async () => {
    const request: AuthorityRequest = { ...RECEIVE_REQUEST, required: ["can_correct"] };
    const owner = grant({ role_label: "owner" });
    await expect(createAuthorityAdapter(authorityClient([owner])).decide(request)).resolves.toEqual({ allowed: false });
    const staff = grant({ role_label: "staff", can_receive: false, can_correct: true });
    await expect(createAuthorityAdapter(authorityClient([staff])).decide(request)).resolves.toEqual({ allowed: true });
  });
});
