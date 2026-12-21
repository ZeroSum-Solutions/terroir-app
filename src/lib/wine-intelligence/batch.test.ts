import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException }));

const { mockEnrichWine } = vi.hoisted(() => ({ mockEnrichWine: vi.fn() }));
vi.mock("./enrich", () => ({
  enrichWine: (...args: unknown[]) => mockEnrichWine(...args),
}));

const { enrichRestaurantBatch } = await import("./batch");

const RULE_MISS = {
  drinkWindowStart: null,
  drinkWindowEnd: null,
  peakYear: null,
  ratingSource: null,
  reviewExcerpt: null,
  servingTempMin: null,
  servingTempMax: null,
  servingTempLabel: null,
  decantMinutes: null,
};

const RULE_HIT = {
  drinkWindowStart: 2022,
  drinkWindowEnd: 2030,
  peakYear: 2026,
  ratingSource: "rule_engine",
  reviewExcerpt: null,
  servingTempMin: 14,
  servingTempMax: 16,
  servingTempLabel: "cellar",
  decantMinutes: null,
};

type QueryRecord = { table: string; column: string; ids: string[] };

function makeSupabase(opts: {
  wines: Array<{
    id: string;
    producer: string;
    name: string;
    varietal: string | null;
    region: string | null;
    country: string | null;
    vintage: number | null;
    manual_overrides?: string[] | null;
    drink_window_basis?: string | null;
  }>;
  matchLwinError?: { message: string } | null;
  winesWithLwinById?: Map<string, string>;
  winesInError?: { message: string } | null;
  catalogByLwinId?: Map<string, { region: string | null; country: string | null; varietal: string | null; colour: string | null }>;
  catalogInError?: { message: string } | null;
  enrichRpcData?: number;
}) {
  const inQueries: QueryRecord[] = [];
  const rpcCalls: Array<{ fn: string; args: unknown }> = [];
  let winesQueryCount = 0;

  const from = vi.fn((table: string) => {
    if (table === "wines") {
      return {
        select: () => ({
          eq: () => ({
            or: () => ({
              limit: () => {
                winesQueryCount += 1;
                return Promise.resolve({
                  data: winesQueryCount === 1 ? opts.wines : [],
                  error: null,
                });
              },
            }),
            is: () => ({
              limit: () => Promise.resolve({ data: [], error: null }),
            }),
          }),
          in: (column: string, ids: string[]) => {
            inQueries.push({ table: "wines", column, ids });
            return {
              not: () => {
                if (opts.winesInError) {
                  return Promise.resolve({ data: null, error: opts.winesInError });
                }
                const rows = ids
                  .filter((id) => opts.winesWithLwinById?.has(id))
                  .map((id) => ({ id, lwin_id: opts.winesWithLwinById!.get(id)! }));
                return Promise.resolve({ data: rows, error: null });
              },
            };
          },
        }),
      };
    }

    if (table === "lwin_catalog") {
      return {
        select: () => ({
          in: (column: string, ids: string[]) => {
            inQueries.push({ table: "lwin_catalog", column, ids });
            if (opts.catalogInError) {
              return Promise.resolve({ data: null, error: opts.catalogInError });
            }
            const rows = ids
              .filter((lwinId) => opts.catalogByLwinId?.has(lwinId))
              .map((lwinId) => ({
                lwin_id: lwinId,
                ...opts.catalogByLwinId!.get(lwinId)!,
              }));
            return Promise.resolve({ data: rows, error: null });
          },
        }),
      };
    }

    throw new Error(`Unexpected table: ${table}`);
  });

  const rpc = vi.fn((fn: string, args: unknown) => {
    rpcCalls.push({ fn, args });
    if (fn === "match_lwin_batch") {
      if (opts.matchLwinError) {
        return Promise.resolve({ data: null, error: opts.matchLwinError });
      }
      const wineIds = (args as { p_wine_ids: string[] }).p_wine_ids;
      return Promise.resolve({
        data: wineIds.map((wine_id) => ({ wine_id })),
        error: null,
      });
    }
    if (fn === "enrich_wines_batch") {
      const payload = (args as { p_enrichments: unknown[] }).p_enrichments;
      return Promise.resolve({
        data: opts.enrichRpcData ?? payload.length,
        error: null,
      });
    }
    return Promise.resolve({ data: null, error: null });
  });

  return {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    inQueries,
    rpcCalls,
  };
}

describe("enrichRestaurantBatch — lwinEnrichFallback chunking and error handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("chunks .in() queries into batches of 200 for large fallback sets", async () => {
    const count = 450;
    const wines = Array.from({ length: count }, (_, i) => ({
      id: `wine-${i}`,
      producer: `Producer ${i}`,
      name: `Wine ${i}`,
      varietal: null,
      region: null,
      country: null,
      vintage: null,
    }));
    const winesWithLwinById = new Map(
      wines.map((w, i) => [w.id, `LWIN-${i}`]),
    );
    const catalogByLwinId = new Map(
      wines.map((_, i) => [
        `LWIN-${i}`,
        { region: "Bordeaux", country: "France", varietal: "Merlot", colour: "Red" },
      ]),
    );

    mockEnrichWine.mockReturnValue(RULE_MISS);

    const { supabase, inQueries, rpcCalls } = makeSupabase({
      wines,
      winesWithLwinById,
      catalogByLwinId,
    });

    const result = await enrichRestaurantBatch({ supabase, restaurantId: "r-1" });

    expect(result).toMatchObject({
      total: count,
      lwinFallbackCount: count,
      enriched: count,
    });

    const winesChunks = inQueries.filter((q) => q.table === "wines");
    expect(winesChunks.map((q) => q.ids.length)).toEqual([200, 200, 50]);

    const catalogChunks = inQueries.filter((q) => q.table === "lwin_catalog");
    expect(catalogChunks.map((q) => q.ids.length)).toEqual([200, 200, 50]);

    const enrichCall = rpcCalls.find((c) => c.fn === "enrich_wines_batch");
    expect((enrichCall?.args as { p_enrichments: unknown[] }).p_enrichments).toHaveLength(count);
  });

  it("handles match_lwin_batch RPC error cleanly without discarding rule-engine results", async () => {
    mockEnrichWine.mockReturnValueOnce(RULE_HIT).mockReturnValueOnce(RULE_MISS);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { supabase, rpcCalls } = makeSupabase({
      wines: [
        { id: "w-1", producer: "A", name: "Hit", varietal: "Pinot Noir", region: "Burgundy", country: "FR", vintage: 2020 },
        { id: "w-2", producer: "B", name: "Miss", varietal: null, region: null, country: null, vintage: null },
      ],
      matchLwinError: { message: "rpc failed" },
    });

    const result = await enrichRestaurantBatch({ supabase, restaurantId: "r-1" });

    expect(result).toMatchObject({
      ruleEnrichedCount: 1,
      lwinFallbackCount: 0,
      enriched: 1,
    });
    expect(captureException).toHaveBeenCalledWith(
      { message: "rpc failed" },
      expect.objectContaining({ tags: { surface: "wines-enrich", phase: "lwin-match-rpc" } }),
    );
    const enrichCall = rpcCalls.find((c) => c.fn === "enrich_wines_batch");
    expect((enrichCall?.args as { p_enrichments: unknown[] }).p_enrichments).toHaveLength(1);
    consoleSpy.mockRestore();
  });

  it("handles wines .in() error (e.g. HTTP 414) cleanly and preserves rule-engine results", async () => {
    mockEnrichWine.mockReturnValueOnce(RULE_HIT).mockReturnValueOnce(RULE_MISS);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { supabase, inQueries } = makeSupabase({
      wines: [
        { id: "w-1", producer: "A", name: "Hit", varietal: "Pinot Noir", region: "Burgundy", country: "FR", vintage: 2020 },
        { id: "w-2", producer: "B", name: "Miss", varietal: null, region: null, country: null, vintage: null },
      ],
      winesInError: { message: "414 Request-URI Too Large" },
    });

    const result = await enrichRestaurantBatch({ supabase, restaurantId: "r-1" });

    expect(result).toMatchObject({
      ruleEnrichedCount: 1,
      lwinFallbackCount: 0,
      enriched: 1,
    });
    expect(inQueries.some((q) => q.table === "lwin_catalog")).toBe(false);
    expect(captureException).toHaveBeenCalledWith(
      { message: "414 Request-URI Too Large" },
      expect.objectContaining({ tags: { surface: "wines-enrich", phase: "lwin-wines-fetch" } }),
    );
    consoleSpy.mockRestore();
  });

  it("handles lwin_catalog .in() error cleanly and preserves rule-engine results", async () => {
    mockEnrichWine.mockReturnValueOnce(RULE_HIT).mockReturnValueOnce(RULE_MISS);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { supabase } = makeSupabase({
      wines: [
        { id: "w-1", producer: "A", name: "Hit", varietal: "Pinot Noir", region: "Burgundy", country: "FR", vintage: 2020 },
        { id: "w-2", producer: "B", name: "Miss", varietal: null, region: null, country: null, vintage: null },
      ],
      winesWithLwinById: new Map([["w-2", "LWIN-2"]]),
      catalogInError: { message: "catalog query failed" },
    });

    const result = await enrichRestaurantBatch({ supabase, restaurantId: "r-1" });

    expect(result).toMatchObject({
      ruleEnrichedCount: 1,
      lwinFallbackCount: 0,
      enriched: 1,
    });
    expect(captureException).toHaveBeenCalledWith(
      { message: "catalog query failed" },
      expect.objectContaining({ tags: { surface: "wines-enrich", phase: "lwin-catalog-fetch" } }),
    );
    consoleSpy.mockRestore();
  });
});
