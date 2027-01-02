// @vitest-environment node
// P2→P3 seam closure — identity is populated ON WRITE, not only by the
// one-shot 0101 backfill.
//
// The gap this suite exists to close: 0097-0101 built canonical_wines,
// wine_variants and resolve_wine_variants_bulk, and 0101 backfilled the
// wines rows that existed at that moment. Nothing then called
// resolve_wine_variants_bulk again — grep for `.rpc("resolve_wine_variants
// _bulk"` finds callers only in tenant-isolation-live.test.ts. So every wine
// created after 0101 ran carried wine_variant_id IS NULL and (via the
// wines_derive_canonical_wine_id trigger, 0098) canonical_wine_id IS NULL
// forever. Measured on a freshly seeded local stack before this suite
// landed: 250 wines, 0 with either column set, and canonical_wines /
// wine_variants / wine_aliases all empty.
//
// That is not a cosmetic gap. src/lib/wine-intelligence/xwines-profile.ts
// prefers the canonical_wine_id link when set (0132) and silently falls
// back when it is not, so the whole spine degraded to dead weight.
//
// A live suite, same convention as tenant-isolation-live.test.ts:
// find_or_create_wines_batch and resolve_wine_variants_bulk are both
// SECURITY INVOKER, so RLS is the tenant boundary and a mocked client
// cannot prove any of this.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { openTwoRestaurants, type TwoRestaurants } from "@/test/fixtures/legacy-restaurants";

const PRODUCER = "Identity On Write Estate";

describe.skipIf(!liveRunRequested())("identity is populated on write (MANDATORY)", { timeout: 60_000 }, () => {
  let two: TwoRestaurants | undefined;
  let admin: SupabaseClient;
  let restaurantA: string;
  let restaurantB: string;
  let userAClient: SupabaseClient;
  let userBClient: SupabaseClient;

  beforeAll(async () => {
    two = await openTwoRestaurants(createPilotFreshFixture, ["Identity OnWrite A", "Identity OnWrite B"]);
    ({ admin, restaurantA, restaurantB, userAClient, userBClient } = two);
  }, 60_000);

  afterAll(async () => {
    await two?.close();
  }, 60_000);

  async function readIdentity(wineId: string) {
    const { data, error } = await admin
      .from("wines")
      .select("id, wine_variant_id, canonical_wine_id")
      .eq("id", wineId)
      .single();
    if (error || !data) throw error ?? new Error("wine not found");
    return data as { id: string; wine_variant_id: string | null; canonical_wine_id: string | null };
  }

  async function createWine(client: SupabaseClient, restaurantId: string, cuvee: string, vintage: number | null) {
    const { data, error } = await client.rpc("find_or_create_wines_batch", {
      p_restaurant_id: restaurantId,
      p_wines: [{ name: cuvee, producer: PRODUCER, vintage, size_ml: 750 }],
    } as never);
    if (error) throw error;
    const ids = data as string[];
    expect(ids).toHaveLength(1);
    return ids[0];
  }

  it("find_or_create_wines_batch resolves identity for a newly created wine", async () => {
    const wineId = await createWine(userAClient, restaurantA, "Grand Vin", 2019);
    const wine = await readIdentity(wineId);

    expect(wine.wine_variant_id).not.toBeNull();
    // wines_derive_canonical_wine_id (0098) is a BEFORE trigger on
    // wine_variant_id, so canonical must follow from variant without any
    // second write.
    expect(wine.canonical_wine_id).not.toBeNull();
  });

  it("resolving the same wine twice reuses one variant rather than forking a second", async () => {
    const first = await createWine(userAClient, restaurantA, "Reserve", 2020);
    const second = await createWine(userAClient, restaurantA, "Reserve", 2020);
    expect(second).toBe(first);

    const wine = await readIdentity(first);
    expect(wine.wine_variant_id).not.toBeNull();

    const { data: variants } = await admin
      .from("wine_variants")
      .select("id")
      .eq("restaurant_id", restaurantA)
      .eq("id", wine.wine_variant_id!);
    expect(variants).toHaveLength(1);
  });

  it("two tenants holding the same wine get separate variants under one canonical row", async () => {
    // The entire point of the spine: variants are tenant-scoped,
    // canonical_wines is global. Same producer/cuvee/vintage/size from
    // two restaurants must converge on one canonical identity while
    // keeping the tenant boundary at the variant level.
    const wineA = await createWine(userAClient, restaurantA, "Cross Tenant Cuvee", 2018);
    const wineB = await createWine(userBClient, restaurantB, "Cross Tenant Cuvee", 2018);

    const a = await readIdentity(wineA);
    const b = await readIdentity(wineB);

    expect(a.wine_variant_id).not.toBeNull();
    expect(b.wine_variant_id).not.toBeNull();
    expect(a.canonical_wine_id).not.toBeNull();

    expect(a.wine_variant_id).not.toBe(b.wine_variant_id);
    expect(a.canonical_wine_id).toBe(b.canonical_wine_id);
  });

  it("a wine whose producer and cuvee normalize to nothing is still created, just unresolved", async () => {
    // resolve_wine_variants_bulk (0099) deliberately drops rows whose
    // producer/cuvee collapse under normalization rather than inventing a
    // placeholder identity. Wine creation must not fail because of it —
    // an unresolvable name is a data-quality problem, not a write error.
    const { data, error } = await userAClient.rpc("find_or_create_wines_batch", {
      p_restaurant_id: restaurantA,
      p_wines: [{ name: "...", producer: "---", vintage: 2019, size_ml: 750 }],
    } as never);
    expect(error).toBeNull();

    const wineId = (data as string[])[0];
    expect(wineId).toBeTruthy();
    const wine = await readIdentity(wineId);
    expect(wine.wine_variant_id).toBeNull();
    expect(wine.canonical_wine_id).toBeNull();
  });

  it("one unresolvable wine in a batch does not cost the others their identity", async () => {
    // REGRESSION (found in production, 2026-08-29). The test above only
    // asserted that the write succeeds, which it did even while resolution
    // was failing outright: find_or_create_wines_batch catches resolution
    // errors and downgrades them to a warning, so a broken batch is
    // indistinguishable from a healthy one at the call site.
    //
    // What actually happened: resolve_wine_variants_bulk documents that it
    // drops rows whose producer collapses under normalization, but its
    // `_rwvb_input.producer_norm` is NOT NULL, so such a row raises 23502
    // and aborts the whole call. Every other wine in the batch lost its
    // identity with it. 1277 of 1385 production wines carry an empty
    // producer, so in production this was the common path, not the edge.
    //
    // A blank producer with a real name is the exact production shape —
    // the producer is embedded in `name` for those rows.
    const { data, error } = await userAClient.rpc("find_or_create_wines_batch", {
      p_restaurant_id: restaurantA,
      p_wines: [
        { name: "Benjamin Leroux Vosne-Romanee", producer: "", vintage: 2018, size_ml: 750 },
        { name: "Batch Survivor", producer: PRODUCER, vintage: 2018, size_ml: 750 },
      ],
    } as never);
    expect(error).toBeNull();

    const [unresolvableId, survivorId] = data as string[];

    // The blank-producer row is still created, just unresolved.
    const unresolvable = await readIdentity(unresolvableId);
    expect(unresolvable.wine_variant_id).toBeNull();

    // The point of the test: its neighbour still resolved.
    const survivor = await readIdentity(survivorId);
    expect(survivor.wine_variant_id).not.toBeNull();
    expect(survivor.canonical_wine_id).not.toBeNull();
  });
});
