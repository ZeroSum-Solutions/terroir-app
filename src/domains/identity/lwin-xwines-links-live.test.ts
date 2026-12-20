// @vitest-environment node
//
// Live suite for 0145's WS-IDENT linkage storage. The thing under test is the
// grant and RLS boundary of three tables and the CHECK constraints that shape a
// link row, so it cannot be mocked: the only honest assertion is what a real
// session gets back from a real table.
//
//   xwines_link_runs            run provenance (rule version, params)
//   lwin_xwines_links           one decision per LWIN row (the P1 dedupe read)
//   lwin_xwines_link_tombstones pairs a human split; never auto-linked again
//
// The read contract is asymmetric by design: lwin_xwines_links is global
// reference data shaped like lwin_catalog (authenticated select only; P1's
// palette dedupes on it), while runs and tombstones are operator and batch
// plumbing denied to application sessions at the privilege layer, like
// producer_backfill_audit (0137). The 42501 assertions pin that the grant was
// never issued: if a well-meaning grant appeared later, RLS would turn the error
// into a silent `[]`, and that regression must fail here.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over the live variables and its
// verification marker. With none the suite is skipped, and a skip is not a pass.
//
// Fixtures are synthetic: catalog, run and link rows go in through the owner
// session of the legacy live helper (src/test/fixtures/legacy-live.ts), which
// removes them in afterAll and recounts them. Their keys sit in this lane's range
// (999999101-999999103); timestamps are fixed so a row left by a stopped run is an
// exact twin the next run adopts. The CHECK constraints are proven through the
// same owner session: a refused insert writes nothing and is not tracked. The
// subject of every privilege assertion is an ordinary signed-in client.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { openLegacyLive, type LegacyLive, type LegacySignedIn } from "@/test/fixtures/legacy-live";

const runLive = liveRunRequested();

const LWIN_A = "999999101";
const LWIN_B = "999999102";
const LWIN_C = "999999103";
const XWINES_ID = 999999101;
const RUN_ID = "99999910-0000-4000-8000-000000000101";
const AT = "2026-01-01T00:00:00+00:00";

/** One link row with every column set, so an owner insert stages exactly this row. */
function link(overrides: Record<string, string | number | null>) {
  return {
    lwin_id: LWIN_B, xwines_wine_id: null, status: "abstained", method: null, score: null, producer_score: null,
    name_score: null, second_score: null, review_reason: null, run_id: RUN_ID, updated_at: AT, ...overrides,
  };
}

describe.skipIf(!runLive).sequential("lwin_xwines_links storage contract (live)", { timeout: 60_000 }, () => {
  let live: LegacyLive | undefined;
  let user: LegacySignedIn;

  const ownerInsertLink = (row: Record<string, string | number | null>) => () => live?.insert("lwin_xwines_links", "lwin_id", [link(row)]);

  beforeAll(async () => {
    live = await openLegacyLive(createPilotFreshFixture);
    live.insert("lwin_catalog", "lwin_id", [
      { lwin_id: LWIN_A, display_name: "Identity Lane Test Estate, Contract Cuvee A" },
      { lwin_id: LWIN_B, display_name: "Identity Lane Test Estate, Contract Cuvee B" },
      { lwin_id: LWIN_C, display_name: "Identity Lane Test Estate, Contract Cuvee C" },
    ]);
    live.insert("xwines_catalog", "wine_id", [{ wine_id: XWINES_ID, name: "Contract Cuvee A", winery_name: "Identity Lane Test Estate" }]);
    live.insert("xwines_link_runs", "id", [
      { id: RUN_ID, started_at: AT, finished_at: null, rule_version: "test-rule/0", params: '{"test":true}', notes: null },
    ]);
    live.insert("lwin_xwines_links", "lwin_id", [link({
      lwin_id: LWIN_A, xwines_wine_id: XWINES_ID, status: "accepted", method: "trigram",
      score: 0.91, producer_score: 0.95, name_score: 0.88,
    })]);
    user = await live.signIn("a1");
  }, 60_000);

  afterAll(async () => {
    await live?.cleanup();
  }, 60_000);

  it("an authenticated session can read links; P1's palette dedupes on them", async () => {
    const { data, error } = await user.client
      .from("lwin_xwines_links")
      .select("lwin_id, xwines_wine_id, status, score")
      .eq("lwin_id", LWIN_A);

    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({ xwines_wine_id: XWINES_ID, status: "accepted" });
  });

  it("an authenticated session cannot write links", async () => {
    const { error } = await user.client.from("lwin_xwines_links").insert({ lwin_id: LWIN_B, status: "abstained", run_id: RUN_ID });

    expect(error?.code).toBe("42501");
  });

  it("an authenticated session cannot read runs", async () => {
    const { data, error } = await user.client.from("xwines_link_runs").select("*");

    expect(error?.code).toBe("42501");
    expect(data).toBeNull();
  });

  it("an authenticated session cannot read tombstones", async () => {
    const { data, error } = await user.client.from("lwin_xwines_link_tombstones").select("*");

    expect(error?.code).toBe("42501");
    expect(data).toBeNull();
  });

  it("rejects an accepted link with no corpus wine attached", () => {
    expect(ownerInsertLink({ status: "accepted", method: "trigram", score: 0.9, producer_score: 0.9, name_score: 0.9 }))
      .toThrow(/violates check constraint "lwin_xwines_links_accepted_shape"/);
  });

  it("rejects a trigram acceptance with no score vector; §5 requires it", () => {
    expect(ownerInsertLink({ xwines_wine_id: XWINES_ID, status: "accepted", method: "trigram" }))
      .toThrow(/violates check constraint "lwin_xwines_links_accepted_shape"/);
  });

  it("rejects an abstained row that still names a corpus wine", () => {
    expect(ownerInsertLink({ xwines_wine_id: XWINES_ID, status: "abstained" }))
      .toThrow(/violates check constraint "lwin_xwines_links_abstained_shape"/);
  });

  it("requires a reason on review rows and refuses one elsewhere", () => {
    expect(ownerInsertLink({
      xwines_wine_id: XWINES_ID, status: "review", method: "trigram", score: 0.7, producer_score: 0.85, name_score: 0.65,
    })).toThrow(/violates check constraint "lwin_xwines_links_review_reason"/);
    expect(ownerInsertLink({ status: "abstained", review_reason: "ambiguous" }))
      .toThrow(/violates check constraint "lwin_xwines_links_review_reason"/);
  });

  it("accepts an exact-join link without a score vector; equality was the measurement", async () => {
    expect(ownerInsertLink({ lwin_id: LWIN_C, xwines_wine_id: XWINES_ID, status: "accepted", method: "exact" })).not.toThrow();

    const { data, error } = await user.client
      .from("lwin_xwines_links")
      .select("lwin_id, xwines_wine_id, status, method, score")
      .eq("lwin_id", LWIN_C);
    expect(error).toBeNull();
    expect(data).toEqual([{ lwin_id: LWIN_C, xwines_wine_id: XWINES_ID, status: "accepted", method: "exact", score: null }]);
  });
});
