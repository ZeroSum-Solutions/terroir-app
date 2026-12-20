// @vitest-environment node
//
// Cross-tenant cascade-delete containment — migration 0136.
//
// THE DEFECT THIS SUITE EXISTS TO CLOSE
// The INSERT policies on stock_adjustments and bottle_closeouts gated on
// membership of the row's OWN restaurant_id and nothing else. Neither
// verified that the row's wine_id belonged to that same tenant. Both
// columns are `references public.wines(id) on delete cascade`, and Postgres
// FK cascades run as the table owner and BYPASS RLS.
//
// So a member of tenant B could insert a fully policy-compliant row —
// restaurant_id = B, acting_user_id = themselves — naming tenant A's
// wine_id. When tenant A later deleted that wine, the cascade silently
// destroyed tenant B's immutable financial record. Both tables revoke
// update and delete from authenticated precisely because these rows are
// meant to be permanent, which is what makes a silent cascade delete of
// them worse than an ordinary bug.
//
// The boundary being tested IS row-level security, so a mocked client proves
// nothing here — only a real Postgres enforcing a real policy against a real
// signed-in JWT can.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over the fixture's variables and
// its verification marker. With none the suite is skipped, and a skip is not a pass.
//
// Tenants are the signup restaurants of two fixture actors (a1 is tenant A, b1 is
// tenant B), each signed in through the shared fixture's ordinary JWT client. Each
// tenant writes its own wine (and B its reason code) through its own client, which
// RLS permits. Tenant B's rows are removed in afterAll by B deleting its own wine,
// whose cascade takes them first: the reason code is ON DELETE RESTRICT from
// stock_adjustments, so the signup restaurant could not go while they remained. The
// fixture's cleanup then removes the signup restaurants. The legacy live helper
// (src/test/fixtures/legacy-live.ts) supplies the signed-in clients and checks their
// scope; this suite inserts no owner rows.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { openLegacyLive, type LegacyActor, type LegacyLive, type LegacySignedIn } from "@/test/fixtures/legacy-live";

const runLive = liveRunRequested();

const TENANT_A: LegacyActor = "a1";
const TENANT_B: LegacyActor = "b1";

describe.skipIf(!runLive).sequential("wine ownership on write policies (live)", { timeout: 60_000 }, () => {
  let live: LegacyLive | undefined;
  let tenantA: LegacySignedIn;
  let tenantB: LegacySignedIn;
  let userBId: string;
  let wineA: string | undefined;
  let wineB: string | undefined;
  let reasonCodeB: string;

  async function insertWine(user: LegacySignedIn, name: string): Promise<string> {
    const { data, error } = await user.client.from("wines")
      .insert({ restaurant_id: user.restaurantId, name, producer: "Lane Four Ownership Estate", size_ml: 750 })
      .select("id").single();
    if (error || !data) throw error ?? new Error(`failed to insert ${name}`);
    return (data as { id: string }).id;
  }

  async function deleteWine(user: LegacySignedIn, id: string): Promise<number> {
    const { data, error } = await user.client.from("wines").delete().eq("id", id).select("id");
    if (error) throw error;
    return (data ?? []).length;
  }

  async function adjustmentCountOfB(): Promise<number | null> {
    const { count, error } = await tenantB.client
      .from("stock_adjustments")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", tenantB.restaurantId);
    expect(error).toBeNull();
    return count;
  }

  beforeAll(async () => {
    live = await openLegacyLive(createPilotFreshFixture);
    tenantA = await live.signIn(TENANT_A);
    tenantB = await live.signIn(TENANT_B);
    userBId = live.fixture.actors[TENANT_B].id;
    expect(tenantA.restaurantId).not.toBe(tenantB.restaurantId);

    wineA = await insertWine(tenantA, "Tenant A Cuvee");
    wineB = await insertWine(tenantB, "Tenant B Cuvee");

    const { data: rc, error: rcErr } = await tenantB.client.from("reason_codes").insert({
      restaurant_id: tenantB.restaurantId, code: "ownership-test", label: "Ownership Test", category: "adjustment", active: true,
    }).select("id").single();
    if (rcErr || !rc) throw rcErr ?? new Error("failed to insert reason code");
    reasonCodeB = (rc as { id: string }).id;
  }, 60_000);

  afterAll(async () => {
    try {
      if (tenantA && wineA) await deleteWine(tenantA, wineA);
      if (tenantB && wineB) await deleteWine(tenantB, wineB);
    } finally {
      await live?.cleanup();
    }
  }, 60_000);

  it("refuses a stock_adjustment naming another tenant's wine", async () => {
    const { error } = await tenantB.client.from("stock_adjustments").insert({
      restaurant_id: tenantB.restaurantId,
      wine_id: wineA, // tenant A's wine — the whole point
      kind: "adjustment",
      bottles: -1,
      ml: 0,
      reason_code_id: reasonCodeB,
      acting_user_id: userBId,
    });

    // Every other clause of the policy is satisfied: B is a member of B, and
    // acting_user_id is genuinely B. Only wine ownership can reject this.
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/row-level security|violates/i);
  });

  it("still allows a stock_adjustment naming the tenant's own wine", async () => {
    const { error } = await tenantB.client.from("stock_adjustments").insert({
      restaurant_id: tenantB.restaurantId,
      wine_id: wineB,
      kind: "adjustment",
      bottles: -1,
      ml: 0,
      reason_code_id: reasonCodeB,
      acting_user_id: userBId,
    });
    expect(error).toBeNull();
  });

  it("refuses a bottle_closeout naming another tenant's wine", async () => {
    const { error } = await tenantB.client.from("bottle_closeouts").insert({
      restaurant_id: tenantB.restaurantId,
      wine_id: wineA,
      preservation_method: "none",
      theoretical_remaining_ml: 100,
      actual_remaining_ml: 100,
    });
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/row-level security|violates/i);
  });

  it("still allows a bottle_closeout naming the tenant's own wine", async () => {
    const { error } = await tenantB.client.from("bottle_closeouts").insert({
      restaurant_id: tenantB.restaurantId,
      wine_id: wineB,
      preservation_method: "none",
      theoretical_remaining_ml: 100,
      actual_remaining_ml: 100,
    });
    expect(error).toBeNull();
  });

  it("a tenant deleting its own wine cannot reach another tenant's rows", async () => {
    // The end-to-end statement of the defect. With the ownership check in
    // place, tenant B's rows can only ever name tenant B's wines, so a
    // delete of tenant A's wine has nothing of B's to cascade into.
    const before = await adjustmentCountOfB();
    expect(before).toBeGreaterThan(0);

    // Tenant A deletes its own wine through its own client, as it would in the app.
    expect(await deleteWine(tenantA, wineA!)).toBe(1);
    wineA = undefined;

    expect(await adjustmentCountOfB()).toBe(before);
  });
});
