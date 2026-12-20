// @vitest-environment node
//
// Live suite for 0137's producer_backfill_audit. The thing under test is a
// Postgres privilege boundary, so it cannot be exercised against a mock: the
// only honest assertion is what a real authenticated session gets back from a
// real table.
//
// 0137 repaired 956 production wines' `producer` and recorded each prior value
// in producer_backfill_audit so the repair is reversible. That table is
// operator-facing: it names wines and restaurants across every tenant, and it
// exists to be read by a down migration, never by an application session.
//
// It is denied at TWO layers, and the distinction matters for what these tests
// assert. `create table` grants nothing to `authenticated`, so PostgREST is
// refused at the privilege layer with SQLSTATE 42501 before row-level security
// is ever consulted; RLS on with no policy sits behind that as the deny-all
// backstop. The observable result is an outright error, not an empty result
// set, which is the stronger of the two behaviours, because a silent `[]` is
// indistinguishable from "no rows matched". Both layers are easy to undo later
// by adding a well-meaning grant or policy. This suite is what notices.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over the live variables and its
// verification marker. With none the suite is skipped, and a skip is not a pass.
//
// Fixtures are synthetic. The signed-in owner creates its own wine in its own
// signup restaurant through its own client (members may insert wines), so the
// wine goes with that restaurant when the shared fixture cleans up. The audit row
// about that wine goes in through the owner session of the legacy live helper
// (src/test/fixtures/legacy-live.ts), which removes it in afterAll and recounts
// it. Its key is derived from this run's restaurant, so it never meets a row of
// another run or another suite.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { openLegacyLive, type LegacyLive, type LegacySignedIn } from "@/test/fixtures/legacy-live";

const runLive = liveRunRequested();

describe.skipIf(!runLive).sequential("producer_backfill_audit is operator-only (live)", { timeout: 60_000 }, () => {
  let live: LegacyLive | undefined;
  let owner: LegacySignedIn;
  let wineId: string;

  beforeAll(async () => {
    live = await openLegacyLive(createPilotFreshFixture);
    owner = await live.signIn("a1");

    const { data: wine, error: wineError } = await owner.client
      .from("wines")
      .insert({ restaurant_id: owner.restaurantId, name: "Audit Estate Grand Vin", producer: "Audit Estate", size_ml: 750 })
      .select("id")
      .single();
    if (wineError || !wine) throw new Error(`the owner could not create its own wine: ${wineError?.message ?? "no row"}`);
    wineId = (wine as { id: string }).id;

    // A row this tenant's own member would most plausibly be allowed to see: it is
    // about their own wine, in their own restaurant. If anything leaks, this is the
    // row that leaks.
    live.insert("producer_backfill_audit", "id", [{
      id: `99999910${owner.restaurantId.slice(8)}`,
      wine_id: wineId,
      restaurant_id: owner.restaurantId,
      old_producer: "",
      new_producer: "Audit Estate",
      matched_words: 2,
      migration: "0137",
      created_at: "2026-01-01T00:00:00+00:00",
    }]);
  }, 60_000);

  afterAll(async () => {
    await live?.cleanup();
  }, 60_000);

  it("an owner cannot read the audit row for their own wine", async () => {
    const { data, error } = await owner.client
      .from("producer_backfill_audit").select("*").eq("wine_id", wineId);

    // 42501 = insufficient_privilege. Asserted as the exact code rather than
    // "some error", because the two denial layers fail differently and only
    // this one proves the grant was never issued: if a SELECT grant were added
    // later, RLS would take over and this call would start returning an empty
    // array with a null error instead. That regression must fail here, and a
    // loose `expect(error).not.toBeNull()` would let it through.
    expect(error?.code).toBe("42501");
    expect(data).toBeNull();
  });

  it("an owner cannot write to it either", async () => {
    const { error } = await owner.client.from("producer_backfill_audit").insert({
      wine_id: wineId,
      restaurant_id: owner.restaurantId,
      old_producer: "forged",
      new_producer: "forged",
      matched_words: 1,
    });

    expect(error?.code).toBe("42501");
  });
});
