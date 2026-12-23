import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import { submitReceipt } from "@/app/pilot/receiving/receiving-api";

import {
  FAKE_ACTOR,
  FAKE_BUSINESS_A,
  FAKE_BUSINESS_B,
  FAKE_TWO_CONTEXTS,
  FAKE_USER,
  FAKE_VENUE_A1,
  fakeScopeClient,
  fakeVenueGrant,
  type FakeScopeOptions,
} from "@/test/fixtures/pilot-scope-client";

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));

/**
 * The real domain, observed. `receive` is wrapped rather than replaced, so
 * every other case in this file still runs the whole stack; the spy exists
 * because the command's `actorId` never reaches the RPC arguments (the ledger
 * derives its own actor) and is therefore invisible from `rpcCalls` alone.
 */
const receiveSpy = vi.hoisted(() => vi.fn());
vi.mock("@/domains/pilot/receiving", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/domains/pilot/receiving")>();
  return {
    ...actual,
    receive: (...args: Parameters<typeof actual.receive>) => {
      receiveSpy(...args);
      return actual.receive(...args);
    },
  };
});

import { POST } from "./route";

const APPROVAL = "30000000-0000-0000-0000-000000000001";
const PACKAGE = "40000000-0000-0000-0000-000000000001";
const KEY = "60000000-0000-0000-0000-000000000001";
const RECEIPT = "b1000000-0000-0000-0000-000000000001";
const LOT = "e1000000-0000-0000-0000-000000000001";

function body(overrides: Record<string, unknown> = {}) {
  return {
    operationKey: KEY,
    approvalId: APPROVAL,
    packageId: PACKAGE,
    packageCount: 6,
    packageVolumeMl: 750,
    sourceRef: "INV-42",
    ...overrides,
  };
}

function request(payload: unknown, params = ""): Request {
  return new Request(`http://localhost/api/pilot/receiving${params}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

const APPROVED_ROW = {
  approval_id: APPROVAL,
  business_id: FAKE_BUSINESS_A,
  venue_id: FAKE_VENUE_A1,
  package_id: PACKAGE,
  package_kind: "bottle",
  volume_ml: 750,
  release_id: "70000000-0000-0000-0000-000000000001",
  vintage_kind: "year",
  vintage_year: 2019,
  wine_id: "80000000-0000-0000-0000-000000000001",
  wine_name: "Clos Rougeard",
  producer_id: "90000000-0000-0000-0000-000000000001",
  producer_name: "Foucault",
  country_code: "FR",
};

const RPC_RESULT = {
  version: 1,
  operation_id: "a1000000-0000-0000-0000-000000000001",
  operation_key: KEY,
  kind: "receive",
  receipt_id: RECEIPT,
  reversed_receipt_id: null,
  event_ids: ["c1000000-0000-0000-0000-000000000001"],
  committed_at: "2026-09-09T00:00:00.000000Z",
};

/** The whole stack behind the route: real domain, real adapters, fake Supabase. */
function client(options: FakeScopeOptions = {}) {
  return fakeScopeClient({
    rpc: { data: RPC_RESULT, error: null },
    ...options,
    relations: {
      pilot_v1_approved_catalog: { data: [APPROVED_ROW], error: null },
      stock_cellar: { data: [{
        lot_id: LOT,
        package_count: 6,
        package_volume_ml: 750,
        received_at: "2026-09-09T00:00:00.000Z",
      }], error: null },
      ...options.relations,
    },
  });
}

describe("POST /api/pilot/receiving", () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    createClientMock.mockReset();
    receiveSpy.mockReset();
  });

  it("requires a verified session before anything is commanded", async () => {
    const fake = client({ user: null });
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fake.rpcCalls).toEqual([]);
  });

  it("asks for a context rather than guessing one", async () => {
    const fake = client(FAKE_TWO_CONTEXTS);
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("pilot_context_required");
    expect(fake.rpcCalls).toEqual([]);
  });

  it("denies a claimed context absent from the actor's grants", async () => {
    const fake = client();
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body(),
      `?businessId=${FAKE_BUSINESS_B}&venueId=${FAKE_VENUE_A1}`));
    expect(response.status).toBe(403);
    expect(fake.rpcCalls).toEqual([]);
  });

  it("commits one receipt and reports the ledger's own result", async () => {
    const fake = client();
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      canonicalSubmission: JSON.stringify({ operationKey: KEY, approvalId: APPROVAL, packageId: PACKAGE, packageCount: 6, packageVolumeMl: 750, sourceRef: "INV-42", expectedActorUserId: FAKE_USER }),
      scope: {
        actorUserId: FAKE_USER,
        businessId: FAKE_BUSINESS_A,
        businessName: "Business A",
        venueId: FAKE_VENUE_A1,
        venueName: "Venue A1",
        role: "staff",
      },
      status: "committed",
      receipt: {
        operationKey: KEY,
        receiptId: RECEIPT,
        eventIds: ["c1000000-0000-0000-0000-000000000001"],
        committedAt: "2026-09-09T00:00:00.000000Z",
      },
      balance: {
        lotId: LOT,
        packageCount: 6,
        packageVolumeMl: 750,
        receivedAt: "2026-09-09T00:00:00.000Z",
      },
    });
    expect(fake.rpcCalls).toEqual([{
      name: "pilot_commit_receipt",
      args: {
        p_business_id: FAKE_BUSINESS_A,
        p_venue_id: FAKE_VENUE_A1,
        p_operation_key: KEY,
        p_command: {
          version: 1,
          kind: "receive",
          source_ref: "INV-42",
          approval_id: APPROVAL,
          package_id: PACKAGE,
          package_count: "6",
          cost: null,
        },
      },
    }]);
  });

  it("takes the scope and the actor from the session, never from the body", async () => {
    const fake = client();
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body({
      businessId: FAKE_BUSINESS_B,
      venueId: "20000000-0000-0000-0000-0000000000ff",
      actorId: "50000000-0000-0000-0000-0000000000ff",
    })));
    expect(response.status).toBe(200);
    expect(fake.rpcCalls[0].args).toMatchObject({
      p_business_id: FAKE_BUSINESS_A,
      p_venue_id: FAKE_VENUE_A1,
    });
    expect(fake.auth.getUser).toHaveBeenCalled();
    expect(JSON.stringify(fake.rpcCalls)).not.toContain(FAKE_USER);
  });

  it("binds the grant's actors.id into the command, never the auth user id", async () => {
    // 0153:548,563 hashes `actor := scope_internal.current_actor_id()` — a
    // public.actors.id — into the canonical payload. scope_grants.actor_id is
    // the authenticated-readable path to it (0152:497-499).
    const fake = client();
    createClientMock.mockResolvedValue(fake);

    expect((await POST(request(body()))).status).toBe(200);

    expect(receiveSpy).toHaveBeenCalledTimes(1);
    const command = receiveSpy.mock.calls[0][0] as { actorId: string };
    expect(command.actorId).toBe(FAKE_ACTOR);
    expect(command.actorId).not.toBe(FAKE_USER);
  });

  it("refuses a body the ledger would refuse, before the ledger sees it", async () => {
    const invalid = [
      "not json",
      [],
      body({ packageCount: 0 }),
      body({ packageCount: 1.5 }),
      body({ operationKey: "not-a-uuid" }),
      body({ sourceRef: "  padded  " }),
      body({ sourceRef: "" }),
      body({ unexpected: true }),
      body({ cost: { costMinor: "12.50", currency: "USD" } }),
      body({ cost: { costMinor: "1250", currency: "usd" } }),
      // The operator's volume echo disagrees with the approved package.
      body({ packageVolumeMl: 1500 }),
    ];
    for (const payload of invalid) {
      const fake = client();
      createClientMock.mockResolvedValueOnce(fake);
      const response = await POST(request(payload));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        message: "Check the product, quantity and reference, then try again.",
      });
      expect(fake.rpcCalls).toEqual([]);
    }
  });

  it("denies a grant that cannot receive, without calling the ledger", async () => {
    const fake = client({
      grants: { data: [fakeVenueGrant({ can_receive: false })], error: null },
    });
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "Pilot access is not assigned." });
    expect(fake.rpcCalls).toEqual([]);
  });

  it("requires a prepared private record for a costful HTTP receipt", async () => {
    const fake = client({ grants: { data: [fakeVenueGrant({ enter_cost: true, view_cost: true })], error: null } });
    createClientMock.mockResolvedValue(fake);
    expect((await POST(request(body({ cost: { costMinor: "1250", currency: "USD" } })))).status).toBe(400);
    expect(fake.rpcCalls).toEqual([]);
  });

  it("reports the ledger's idempotency conflict as 409 with its own code", async () => {
    const fake = client({
      rpc: { data: null, error: { code: "23505", message: "STOCK_OPERATION_CONFLICT" } },
    });
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "stock_operation_conflict",
      message: "This request was already submitted with different details.",
    });
  });

  it("reports a ledger denial as 403 without naming the rule", async () => {
    const fake = client({
      rpc: { data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } },
    });
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "Pilot access is not assigned." });
  });

  it("reports every other ledger code, and any transport fault, as unavailability", async () => {
    const faults = [
      { code: "22023", message: "STOCK_RECEIPT_UNAVAILABLE" },
      { code: "23514", message: "STOCK_BALANCE_MISSING_OR_DRIFT" },
      { code: "PGRST301", message: "JWT expired" },
    ];
    for (const error of faults) {
      createClientMock.mockResolvedValueOnce(client({ rpc: { data: null, error } }));
      const response = await POST(request(body()));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ message: "Pilot data is temporarily unavailable." });
    }
  });

  it("reports the RPC's fresh-write denial when approval is unavailable", async () => {
    const fake = client({
      relations: { pilot_v1_approved_catalog: { data: [], error: null } },
      rpc: { data: null, error: { code: "22023", message: "STOCK_APPROVAL_UNAVAILABLE" } },
    });
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "stock_approval_unavailable", message: "Pilot data is temporarily unavailable." });
    expect(fake.rpcCalls).toHaveLength(1);
  });

  it("still reports the receipt when the balance read-back returns nothing", async () => {
    const fake = client({ relations: { stock_cellar: { data: [], error: null } } });
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.balance).toBeNull();
    expect(payload.receipt.receiptId).toBe(RECEIPT);
  });
  it("rejects a retained actor mismatch before the RPC and never treats the hint as ledger identity", async () => {
    const fake = client(); createClientMock.mockResolvedValue(fake);
    const changed = await POST(request(body({ expectedActorUserId: "50000000-0000-0000-0000-000000000008" })));
    expect(changed.status).toBe(403); expect(fake.rpcCalls).toEqual([]);
    const invalid = await POST(request(body({ expectedActorUserId: "not-a-user" })));
    expect(invalid.status).toBe(400); expect(fake.rpcCalls).toEqual([]);
    const matched = await POST(request(body({ expectedActorUserId: FAKE_USER })));
    expect(matched.status).toBe(200);
    expect(receiveSpy.mock.calls.at(-1)?.[0].actorId).toBe(FAKE_ACTOR);
    expect(fake.rpcCalls[0].args).not.toHaveProperty("p_command.expectedActorUserId");
    expect((await matched.json()).scope.actorUserId).toBe(FAKE_USER);
  });

  it("fails closed at the route/client boundary for a receive result without its immutable receipt identity", async () => {
    const fake = client({ rpc: { data: { ...RPC_RESULT, receipt_id: null }, error: null } });
    createClientMock.mockResolvedValue(fake);
    const scope = { actorUserId: FAKE_USER, businessId: FAKE_BUSINESS_A, businessName: "Business A", venueId: FAKE_VENUE_A1, venueName: "Venue A1", role: "staff" };
    const statuses: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const response = await POST(new Request(`http://localhost${url}`, init));
      statuses.push(response.status); return response;
    }));
    // Real browser API -> real route -> real domain/adapters; only Supabase I/O is synthetic.
    const outcome = await submitReceipt(scope, { ...body(), expectedActorUserId: FAKE_USER });
    expect(fake.rpcCalls).toHaveLength(1);
    expect(statuses).toEqual([503]);
    expect(outcome).toEqual({ kind: "error", message: "Pilot data is temporarily unavailable." });
  });

  it("rejects the shared RPC's reverse result on the receive-only HTTP endpoint", async () => {
    const fake = client({ rpc: { data: { ...RPC_RESULT, kind: "reverse", receipt_id: null, reversed_receipt_id: RECEIPT }, error: null } });
    createClientMock.mockResolvedValue(fake);
    const response = await POST(request(body()));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: "Pilot data is temporarily unavailable." });
  });

  it("accepts the same non-null immutable receipt through the real route/client path with absent replay balance", async () => {
    const fake = client({ relations: { stock_cellar: { data: [], error: null } } });
    createClientMock.mockResolvedValue(fake);
    const scope = { actorUserId: FAKE_USER, businessId: FAKE_BUSINESS_A, businessName: "Business A", venueId: FAKE_VENUE_A1, venueName: "Venue A1", role: "staff" };
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => POST(new Request(`http://localhost${url}`, init))));
    const submission = { ...body(), expectedActorUserId: FAKE_USER };
    const first = await submitReceipt(scope, submission);
    const replay = await submitReceipt(scope, submission);
    expect(first.kind).toBe("recorded"); expect(replay).toEqual(first);
    if (replay.kind === "recorded") {
      expect(replay.receipt.receipt.receiptId).toBe(RECEIPT);
      expect(replay.receipt.balance).toBeNull();
    }
    expect(fake.rpcCalls).toHaveLength(2);
    expect(fake.rpcCalls[1]).toEqual(fake.rpcCalls[0]);
  });

});

describe("C8 prepared private receipt HTTP binding", () => {
  const preparedId = "10000000-0000-4000-8000-000000000010";
  const cost = { costMinor: "0", currency: "USD", basis: "per_package" };
  const wire = (): Record<string, unknown> => body({ expectedActorUserId: FAKE_USER, cost, costRecord: { id: preparedId, revision: 4 } });
  function costClient() {
    const fake = client({ grants: { data: [fakeVenueGrant({ enter_cost: true, view_cost: true })], error: null } });
    fake.rpc.mockImplementation(async (name, args) => {
      fake.rpcCalls.push({ name, args });
      const expected = wire(); delete expected.costRecord;
      const passed = args as { p_id: string; p_revision: number; p_submission: unknown };
      if (name !== "pilot_commit_prepared_receiving_cost" || passed.p_id !== preparedId || passed.p_revision !== 4
        || JSON.stringify(passed.p_submission) !== JSON.stringify(receiptSubmissionSchema.parse(expected))) return { data: null, error: { code: "23505", message: "STOCK_OPERATION_CONFLICT" } };
      return { data: RPC_RESULT, error: null };
    });
    return fake;
  }
  it("uses the sole prepared wrapper and returns a full cost/basis/ref bound canonical acknowledgement", async () => {
    const fake = costClient(); createClientMock.mockResolvedValue(fake);
    const result = await POST(request(wire())); expect(result.status).toBe(200);
    expect(JSON.parse((await result.json()).canonicalSubmission)).toEqual(wire());
    expect(fake.rpcCalls).toHaveLength(1); expect(fake.rpcCalls[0].name).toBe("pilot_commit_prepared_receiving_cost");
  });
  it("replays exactly after lost acknowledgement and conflicts on changed cost/currency/body/reference", async () => {
    const fake = costClient(); createClientMock.mockResolvedValue(fake);
    expect((await POST(request(wire()))).status).toBe(200); expect((await POST(request(wire()))).status).toBe(200);
    for (const patch of [{ cost: { ...cost, costMinor: "1" } }, { cost: { ...cost, currency: "EUR" } }, { packageCount: 7 }, { sourceRef: "changed" }, { costRecord: { id: preparedId, revision: 5 } }]) {
      expect((await POST(request({ ...wire(), ...patch }))).status).toBe(409);
    }
  });
  it("rejects split or revoked cost authority before invoking the prepared RPC", async () => {
    for (const data of [[fakeVenueGrant({ enter_cost: true }), fakeVenueGrant({ view_cost: true })], [fakeVenueGrant({ enter_cost: true, view_cost: true, revoked_at: "2026-10-14T00:00:00Z" })]]) {
      const fake = client({ grants: { data, error: null } }); createClientMock.mockResolvedValue(fake);
      expect((await POST(request(wire()))).status).toBe(403); expect(fake.rpcCalls).toEqual([]);
    }
  });
  it("suppresses a cost acknowledgement after a late account change and rejects the previous expected actor before invoking SQL", async () => {
    const fake = costClient(); createClientMock.mockResolvedValue(fake);
    fake.auth.getUser.mockResolvedValueOnce({ data: { user: { id: FAKE_USER } }, error: null }).mockResolvedValueOnce({ data: { user: { id: FAKE_BUSINESS_A } }, error: null });
    const result = await POST(request(wire())); expect(result.status).toBe(403); expect(await result.text()).not.toMatch(/costMinor|USD/);
    expect((await POST(request({ ...wire(), expectedActorUserId: FAKE_BUSINESS_A }))).status).toBe(403);
    expect(fake.rpcCalls).toHaveLength(1);
  });
});
