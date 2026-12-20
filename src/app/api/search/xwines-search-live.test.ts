// @vitest-environment node
//
// Live suite for 0146's xwines_search RPC: the X-Wines half of the unified
// palette's catalogue pass (P1 slice 1). The thing under test is trigram matching
// and grants on a real table, so it cannot be mocked.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over RUN_PILOT_FRESH_LIVE_TESTS=1,
// FRESH_CANDIDATE_* and its verification marker. Live variables handed over any
// other way fail the file at load; with none the suite is skipped, and a skip is not
// a pass.
//
// Fixtures are synthetic and hermetic (no corpus is seeded on the local stack): two
// rows with ids past the real corpus range and a winery name no real corpus row
// carries go in through the owner session of the legacy live helper
// (src/test/fixtures/legacy-live.ts), which removes them in afterAll and checks they
// are gone. The subject is an ordinary signed-in client of the shared fixture.
// The last test proves the helper's cleanup contract on the real schema: a key that
// is not unique and a row that only shares a key are refused, and an exact twin is
// adopted rather than rewritten.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { openLegacyLive, type LegacyLive, type LegacySignedIn } from "@/test/fixtures/legacy-live";

const runLive = liveRunRequested();

type XwinesRow = { wine_id: number; name: string; winery_name: string | null; country: string | null; score: number };

describe.skipIf(!runLive).sequential("xwines_search RPC (live)", { timeout: 60_000 }, () => {
  let live: LegacyLive | undefined;
  let user: LegacySignedIn;
  const wineIdA = 999999911;
  const wineIdB = 999999912;
  const winery = "Zambezi Contract Cellars";
  const rowA = { wine_id: wineIdA, name: "Contract Cuvee Search", winery_name: winery, country: "Testland" };

  async function search(query: string, limit: number): Promise<XwinesRow[]> {
    const { data, error } = await user.client.rpc("xwines_search", { p_query: query, p_limit: limit });
    expect(error).toBeNull();
    return (data ?? []) as XwinesRow[];
  }

  beforeAll(async () => {
    live = await openLegacyLive(createPilotFreshFixture);
    live.insert("xwines_catalog", "wine_id", [rowA, { ...rowA, wine_id: wineIdB }]);
    user = await live.signIn("a1");
  }, 60_000);

  afterAll(async () => {
    await live?.cleanup();
  }, 60_000);

  it("an authenticated session finds a corpus row by fuzzy winery name", async () => {
    const ours = (await search("zambezi contract", 5)).filter((r) => r.winery_name === winery);
    expect(ours.length).toBeGreaterThan(0);
    expect(ours[0]).toMatchObject({ name: "Contract Cuvee Search", country: "Testland" });
    expect(typeof ours[0].score).toBe("number");
  });

  it("tolerates a dropped accent/letter in the wine name", async () => {
    expect((await search("contrct cuvee search", 5)).some((r) => r.winery_name === winery)).toBe(true);
  });

  it("orders equal-scoring rows deterministically by wine_id — 0127's rule", async () => {
    const ours = (await search("Contract Cuvee Search", 10)).filter((r) => r.winery_name === winery).map((r) => r.wine_id);
    expect(ours).toEqual([wineIdA, wineIdB]);
  });

  it("the helper refuses a non-unique key and a row that only shares a key, and adopts an exact twin", async () => {
    expect(() => live?.insert("xwines_catalog", "name", [{ ...rowA, wine_id: 999999913 }])).toThrow(/REFUSING: name is not a primary key/);
    expect(() => live?.insert("xwines_catalog", "wine_id", [{ ...rowA, name: "Contract Cuvee Other" }])).toThrow(/LEGACY_LIVE_NOT_TWIN/);
    expect(() => live?.insert("xwines_catalog", "wine_id", [rowA])).not.toThrow();
    const ours = (await search("Contract Cuvee Search", 10)).filter((r) => r.winery_name === winery);
    expect(ours.map((r) => [r.wine_id, r.name])).toEqual([[wineIdA, "Contract Cuvee Search"], [wineIdB, "Contract Cuvee Search"]]);
  });
});
