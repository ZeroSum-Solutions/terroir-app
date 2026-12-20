// @vitest-environment node
//
// MANDATORY live suite for 0144's search_wines_fuzzy RPC. The thing under test is a
// Postgres function whose whole behaviour is trigram scoring, accent folding and RLS,
// none of which a mock can imitate. The only honest assertion is what a real
// authenticated session gets back from a real table.
//
// SCAN-06 regression fixture. Reported from the field: searching for a champagne by
// a misspelt, accent-dropped producer name returned an empty list (the fixture
// below uses invented names of the same shape). The route built
// ONE ILIKE pattern out of the WHOLE query, which fails twice over: a multi-word
// query cannot span producer + name, and ILIKE has no typo or diacritic tolerance.
// The first test asserts BOTH halves: that the old predicate still finds nothing (so
// the fixture really does reproduce the bug) and that the RPC finds the wine.
//
// Every wine fixture has an EMPTY producer with the producer name embedded in
// `name`, the shape most rows of a CSV import arrive in (see 0144). A matcher that
// assumes a populated producer is blind to them.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over RUN_PILOT_FRESH_LIVE_TESTS=1,
// FRESH_CANDIDATE_* and its verification marker. Live variables handed over any
// other way fail the file at load; with none the suite is skipped, and a skip is not
// a pass.
//
// Fixtures are synthetic: wines under the signup restaurants of two fixture actors
// (a1 owns the searched cellar, b1 is the outsider), whose signed-in clients come from
// the legacy live helper (src/test/fixtures/legacy-live.ts). The helper's owner-SQL
// insert refuses `wines` (wine_list_items references it by (wine_id, restaurant_id),
// not by the cleanup key alone), so each actor inserts its own wines through its own
// session under `wines` RLS, deletes them in afterAll and recounts them; the fixture's
// cleanup then removes both restaurants, which cascades anything left. Their ids end in
// 999999401-999999406, the key range of this suite. A row left by a stopped run holds
// its id under another run's restaurant, so the insert fails and nothing is written.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { openLegacyLive, type LegacyLive, type LegacySignedIn } from "@/test/fixtures/legacy-live";

const runLive = liveRunRequested();

// The route passes this explicitly for the reason spelled out in 0144: the hardest
// real case (a dropped letter plus dropped accents) scores 6/11 = 0.545455. It clears
// 0.5 and FAILS pg_trgm's default of 0.6. "tredric" -> "Trédoric" below has the same
// shape: 6 shared trigrams out of 11.
const THRESHOLD = 0.5;

const wineId = (n: number) => `00000000-0000-4000-8000-000${n}`;

const OWNER_WINES = [
  { id: wineId(999999401), name: "Trédoric Zorvane Haute Lune", producer: "" },
  { id: wineId(999999402), name: "Trédoric Zorvane Pale Dune", producer: "" },
  { id: wineId(999999403), name: "Vérêlle & Fils Cuvée Brume", producer: "" },
  { id: wineId(999999404), name: "Domaine Ostral Vallon-Morée", producer: "" },
  // Control: must never be returned by any of the queries below.
  { id: wineId(999999405), name: "Quarry Ridge Shiraz Cabernet", producer: "Ostrander Estate" },
];
// The outsider tenant holds a wine that WOULD match every "zorvane" query, so a leak
// shows up as a wrong row rather than as an empty list either way.
const OUTSIDER_WINE = { id: wineId(999999406), name: "Trédoric Zorvane Rosé Brut", producer: "" };

const NAME_BY_ID = new Map([...OWNER_WINES, OUTSIDER_WINE].map((wine) => [wine.id, wine.name]));

describe.skipIf(!runLive).sequential("search_wines_fuzzy (SCAN-06, MANDATORY, live)", { timeout: 60_000 }, () => {
  let live: LegacyLive | undefined;
  let owner: LegacySignedIn;
  let outsider: LegacySignedIn;

  async function fuzzy(client: SupabaseClient, restaurant: string, query: string, threshold = THRESHOLD) {
    const { data, error } = await client.rpc("search_wines_fuzzy", {
      p_restaurant_id: restaurant,
      p_query: query,
      p_threshold: threshold,
      p_limit: 20,
    });
    if (error) throw error;
    // Keeps the RPC's own ranking. A row this suite did not insert shows as its id.
    return ((data ?? []) as { wine_id: string }[]).map((row) => NAME_BY_ID.get(row.wine_id) ?? row.wine_id);
  }

  const inserted: { actor: LegacySignedIn; ids: string[] }[] = [];

  async function insertOwn(actor: LegacySignedIn, wines: readonly { id: string; name: string; producer: string }[]) {
    const rows = wines.map((wine) => ({ ...wine, restaurant_id: actor.restaurantId, size_ml: 750 }));
    const { data, error } = await actor.client.from("wines").insert(rows).select("id");
    if (error) throw new Error(`${actor.actor} could not insert its synthetic wines: ${error.message}`);
    const ids = ((data ?? []) as { id: string }[]).map((row) => row.id).sort();
    expect(ids).toEqual(wines.map((wine) => wine.id).sort());
    inserted.push({ actor, ids });
  }

  beforeAll(async () => {
    live = await openLegacyLive(createPilotFreshFixture);
    owner = await live.signIn("a1");
    outsider = await live.signIn("b1");
    expect(owner.restaurantId).not.toBe(outsider.restaurantId);
    await insertOwn(owner, OWNER_WINES);
    await insertOwn(outsider, [OUTSIDER_WINE]);
  }, 60_000);

  afterAll(async () => {
    const problems: string[] = [];
    for (const { actor, ids } of inserted.splice(0)) {
      const { error } = await actor.client.from("wines").delete().in("id", ids);
      if (error) problems.push(`${actor.actor} delete: ${error.message}`);
      const { count, error: countError } = await actor.client
        .from("wines")
        .select("id", { count: "exact", head: true })
        .in("id", ids);
      if (countError || count !== 0) problems.push(`${actor.actor} recount: ${countError?.message ?? `${count} left`}`);
    }
    try {
      await live?.cleanup();
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
    if (problems.length > 0) throw new Error(`fuzzy search cleanup failed: ${problems.join("; ")}`);
  }, 60_000);

  it("REGRESSION: 'Tredric zorvane' found nothing before and finds Zorvane now", async () => {
    // The exact predicate the route used before 0144 (route.ts quotePostgrestPattern).
    // This half is what makes the test a regression fixture rather than a feature
    // test: if it ever returns rows, the bug was never what we said it was.
    const { data: exact, error: exactError } = await owner.client
      .from("wines")
      .select("id")
      .eq("restaurant_id", owner.restaurantId)
      .or('name.ilike."%Tredric zorvane%",producer.ilike."%Tredric zorvane%"');
    expect(exactError).toBeNull();
    expect(exact).toEqual([]);

    const names = await fuzzy(owner.client, owner.restaurantId, "Tredric zorvane");
    expect(names).toContain("Trédoric Zorvane Haute Lune");
    expect(names).toContain("Trédoric Zorvane Pale Dune");
    expect(names).not.toContain("Quarry Ridge Shiraz Cabernet");
  });

  it("folds accents away: 'verelle' finds Vérêlle & Fils", async () => {
    const names = await fuzzy(owner.client, owner.restaurantId, "verelle");
    expect(names).toContain("Vérêlle & Fils Cuvée Brume");
    expect(names).not.toContain("Quarry Ridge Shiraz Cabernet");
  });

  it("matches a multi-word appellation: 'vallon moree' finds Vallon-Morée", async () => {
    expect(await fuzzy(owner.client, owner.restaurantId, "vallon moree")).toContain("Domaine Ostral Vallon-Morée");
  });

  it("matches on `name` alone, with the producer column empty", async () => {
    // The fixture stores "" in producer. Asserted explicitly so a future change that
    // starts matching `producer` only fails here loudly rather than quietly halving
    // the corpus it can see. Read through the owner's own session.
    const { data, error } = await owner.client
      .from("wines")
      .select("producer")
      .eq("id", wineId(999999401))
      .single();
    expect(error).toBeNull();
    expect(data?.producer).toBe("");
    expect(await fuzzy(owner.client, owner.restaurantId, "zorvane")).toContain("Trédoric Zorvane Haute Lune");
  });

  it("THE THRESHOLD IS LOAD-BEARING: 'tredric' matches at 0.5 and not at pg_trgm's 0.6 default", async () => {
    expect(await fuzzy(owner.client, owner.restaurantId, "tredric", 0.5)).toContain("Trédoric Zorvane Haute Lune");
    expect(await fuzzy(owner.client, owner.restaurantId, "tredric", 0.6)).toEqual([]);
  });

  it("scores a row as the MAX over tokens, so one misspelt token cannot exclude it", async () => {
    // "tredric" alone scores 0.545455 against this row while "zorvane" scores 1.0.
    // Under a whole-string or minimum-over-tokens rule the misspelt token would drag
    // the row under the bar; under MAX it does not.
    expect(await fuzzy(owner.client, owner.restaurantId, "Tredric zorvane")).toContain("Trédoric Zorvane Haute Lune");
  });

  it("TENANCY: a member of another restaurant passing this restaurant's id gets nothing", async () => {
    // The RPC is SECURITY INVOKER, so `wines` RLS applies to the real calling role.
    // p_restaurant_id is caller-supplied over PostgREST, so this is the assertion
    // that matters most in the whole suite: forging it must not return another
    // tenant's cellar.
    expect(await fuzzy(outsider.client, owner.restaurantId, "zorvane")).toEqual([]);

    // Control: the same session, the same query, its OWN restaurant, proving the
    // empty result above is containment and not a broken call.
    expect(await fuzzy(outsider.client, outsider.restaurantId, "zorvane")).toContain("Trédoric Zorvane Rosé Brut");

    // And the reverse direction: this tenant never sees the outsider's wine.
    expect(await fuzzy(owner.client, owner.restaurantId, "zorvane")).not.toContain("Trédoric Zorvane Rosé Brut");
  });
});
