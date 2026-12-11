// revertImportBatch RPC translation and lwin unstamping.
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { describe, expect, it, vi } from "vitest";
import { revertImportBatch } from "./batch-service";
import {
  RESTAURANT_ID,
  BATCH_ID,
  chain,
  type TrackedCall,
  trackedChain,
  noopCleanupFrom,
} from "./batch-service.helpers";

describe("revertImportBatch", () => {
  it("returns the reverted row count on success", async () => {
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 4, error: null }), from: noopCleanupFrom() };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 4, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
  });

  it("translates a not-found error", async () => {
    const supabase = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code: "P0002", message: "not found" } }),
      from: noopCleanupFrom(),
    };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("translates a not-completed error", async () => {
    const supabase = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code: "P0001", message: "not completed" } }),
      from: noopCleanupFrom(),
    };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toMatchObject({ ok: false, error: { code: "not_completed" } });
  });

  it("still calls the revert RPC and returns ok with zero cleanup counts when the applied-rows snapshot read itself throws (Sol audit 2026-08-27 round 3, finding 4 — the inventory revert must never be blocked by a cleanup-support read)", async () => {
    let rpcCalled = false;
    const supabase = {
      rpc: vi.fn((name: string) => {
        if (name === "revert_import_batch") rpcCalled = true;
        return Promise.resolve({ data: 9, error: null });
      }),
      from: vi.fn((table: string) => {
        if (table === "import_batch_rows") {
          // The snapshot read itself throws — e.g. a network error, not a
          // { data, error } response the query builder resolves normally.
          throw new Error("boom: snapshot read failed");
        }
        return chain({ data: [], error: null });
      }),
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(rpcCalled).toBe(true);
    expect(result).toEqual({ ok: true, revertedCount: 9, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 1 });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("reads the applied-rows snapshot BEFORE calling revert_import_batch — the RPC itself sets updated_at = now() on every row it reverts, so reading after would destroy the exact evidence the whole redesign depends on (Sol audit 2026-08-27 round 2, ordering requirement)", async () => {
    const callOrder: string[] = [];
    const supabase = {
      rpc: vi.fn((name: string) => {
        callOrder.push(`rpc:${name}`);
        return Promise.resolve({ data: 1, error: null });
      }),
      from: vi.fn((table: string) => {
        if (table === "import_batch_rows" && !callOrder.includes("from:import_batch_rows")) {
          callOrder.push("from:import_batch_rows");
        }
        if (table === "wines") return { select: () => chain({ data: [], error: null }) };
        return chain({ data: [], error: null });
      }),
    };
    await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    const snapshotRead = callOrder.indexOf("from:import_batch_rows");
    const rpcCall = callOrder.indexOf("rpc:revert_import_batch");
    expect(snapshotRead).toBeGreaterThanOrEqual(0);
    expect(rpcCall).toBeGreaterThanOrEqual(0);
    expect(snapshotRead).toBeLessThan(rpcCall);
  });

  it("pages the applied-rows snapshot with .range AND a deterministic .order (Sol audit 2026-08-27 round 2, finding 4/6 — .range alone does not guarantee page 2 picks up where page 1 left off)", async () => {
    const calls: TrackedCall[] = [];
    const page1 = Array.from({ length: 1000 }, (_, i) => ({
      id: `row-${i}`,
      applied_wine_id: null,
      updated_at: "2026-01-01T00:00:00.000000Z",
      lwin_id: null,
      lwin_score: null,
    }));
    const page2 = Array.from({ length: 300 }, (_, i) => ({
      id: `row-${1000 + i}`,
      applied_wine_id: null,
      updated_at: "2026-01-01T00:00:00.000000Z",
      lwin_id: null,
      lwin_score: null,
    }));
    let snapshotCall = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        snapshotCall += 1;
        if (snapshotCall === 1) return trackedChain(calls, table, { data: page1, error: null });
        if (snapshotCall === 2) return trackedChain(calls, table, { data: page2, error: null });
        return trackedChain(calls, table, { data: [], error: null });
      }
      if (table === "wines") return { select: () => trackedChain(calls, table, { data: [], error: null }) };
      return trackedChain(calls, table, { data: [], error: null });
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1300, error: null }), from };

    await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);

    const snapshotReads = calls.filter((c) => c.table === "import_batch_rows" && c.range);
    expect(snapshotReads.map((c) => c.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(snapshotReads.every((c) => c.order?.[0] === "id")).toBe(true);
  });
});

describe("revertImportBatch lwin unstamping", () => {
  const WINE_ID = "66666666-6666-4666-8666-666666666666";
  const APPLY_TS = "2026-01-01T00:00:05.000000Z";
  const STAMP = { lwinId: "LWIN-1234567", score: 0.85 };

  /** Builds the full `from` dispatcher for a revert unstamp call.
   * `snapshotRows` are this batch's own applied rows as read BEFORE the
   * revert RPC ran (updated_at, lwin_id, lwin_score); `wineRows` are the
   * wines' CURRENT state (as if read fresh AFTER the RPC — revert itself
   * never touches wines, so nothing here needs to simulate the RPC
   * changing them). cleanupOrphanWines' own "wines" read (columns
   * without "lwin") always returns empty — these tests are only about
   * unstamping, and giving cleanup nothing to do keeps that true without
   * every test having to say so. */
  function makeUnstampSupabase(opts: {
    snapshotRows: Array<{ applied_wine_id: string; updated_at: string; lwin_id: string | null; lwin_score: number | null }>;
    wineRows: Array<{ id: string; restaurant_id: string; lwin_id: string | null; lwin_match_score: number | null; updated_at: string }>;
  }) {
    let importBatchRowsCalls = 0;
    const updates: Array<Record<string, unknown>> = [];
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) return chain({ data: opts.snapshotRows, error: null });
        return chain({ data: [], error: null }); // no other-batch rows in these tests
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: opts.wineRows, error: null });
            return chain({ data: [], error: null }); // cleanupOrphanWines: nothing to do
          },
          update: (payload: Record<string, unknown>) => {
            let filtered = opts.wineRows;
            const filters: Record<string, unknown> = {};
            const builder = {
              eq: (column: string, value: unknown) => {
                filters[column] = value;
                filtered = filtered.filter((row) => (row as Record<string, unknown>)[column] === value);
                return builder;
              },
              select: async () => {
                updates.push({ payload, ...filters });
                return { data: filtered.map((row) => ({ id: row.id })), error: null };
              },
            };
            return builder;
          },
        };
      }
      return chain({ data: [], error: null });
    });
    return { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from, updates };
  }

  it("clears a stamp this batch wrote when nothing else has touched the wine since", async () => {
    const supabase = makeUnstampSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: STAMP.score }],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: STAMP.score, updated_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 1, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(supabase.updates).toHaveLength(1);
    expect(supabase.updates[0]).toMatchObject({
      payload: { lwin_id: null, lwin_match_score: null },
      id: WINE_ID,
      restaurant_id: RESTAURANT_ID,
      lwin_id: STAMP.lwinId,
      lwin_match_score: STAMP.score,
      updated_at: APPLY_TS,
    });
  });

  it("clears a stamp that was already live on a PRE-EXISTING wine before apply ran, when apply's conflict UPDATE re-affirmed the identical pair (Sol audit 2026-08-27 round 3, finding 2 — this IS the documented contract now, not a residual bug: 'clear the LWIN linkage this batch's apply left live, whether it wrote it fresh or re-affirmed an identical pre-existing value'; recovery path is re-running LWIN matching, which restores the stamp)", async () => {
    // A pre-existing wine already carries the exact (lwin_id, score) pair
    // this row's own LWIN match would also compute — e.g. a re-imported
    // file, or a coincidental earlier stamp. apply's dedup-match UPDATE
    // still fires (ON CONFLICT DO UPDATE always runs), the CASE leaves
    // the values themselves unchanged (this row's score doesn't beat the
    // existing one), but wines_set_updated_at still bumps updated_at to
    // this row's own apply-chunk now() — the mock below models exactly
    // that: the wine's CURRENT state already matches this row's own
    // values, both because the pair was always identical AND because
    // apply's own transaction is what most recently touched updated_at.
    const supabase = makeUnstampSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: STAMP.score }],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: STAMP.score, updated_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    // Cleared — per the documented contract, NOT an authorship claim: the
    // mechanism cannot and does not try to distinguish "apply wrote this
    // pair fresh" from "apply re-affirmed an identical pre-existing
    // pair" — both are "the linkage apply's own transaction left live,"
    // and clearing it on revert is intended behavior either way.
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 1, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(supabase.updates).toHaveLength(1);
  });

  it("clears using whichever of several same-wine rows actually has live values, without picking a 'highest score' winner up front (Sol audit 2026-08-27 round 2, finding 5 — round 1's max-score map and its tie nondeterminism are gone)", async () => {
    const supabase = makeUnstampSupabase({
      snapshotRows: [
        { applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: 0.95 },
        { applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: "LWIN-LOST", lwin_score: 0.7 },
      ],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: 0.95, updated_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 1, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(supabase.updates).toHaveLength(1);
    expect(supabase.updates[0]).toMatchObject({ lwin_id: STAMP.lwinId, lwin_match_score: 0.95 });
  });

  it("leaves a wine whose current lwin differs from this batch's stamp (another writer won apply's own CASE)", async () => {
    const supabase = makeUnstampSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: STAMP.score }],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, lwin_id: "LWIN-OTHER", lwin_match_score: 0.95, updated_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(supabase.updates).toHaveLength(0);
  });

  it("leaves a wine whose current score is null (written by another path, e.g. match_lwin_batch)", async () => {
    const supabase = makeUnstampSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: STAMP.score }],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: null, updated_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(supabase.updates).toHaveLength(0);
  });

  it("leaves a stamp when the wine was written again AFTER this batch's apply and BEFORE this revert, even if the pair coincidentally matches (Sol audit 2026-08-27 round 2, finding 3 — the round-1 exact-pair-only check this replaces would have wrongly cleared it; the timestamp proof is what closes the RLS hole, since wines RLS grants any member unrestricted UPDATE)", async () => {
    const LATER_TS = "2026-01-01T00:05:00.000000Z";
    const supabase = makeUnstampSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: STAMP.score }],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: STAMP.score, updated_at: LATER_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(supabase.updates).toHaveLength(0);
  });

  it("ignores a row whose own score never cleared LWIN_APPLY_MIN_SCORE — it could never have been forwarded into wines.lwin_id by apply", async () => {
    const supabase = makeUnstampSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: 0.4 }],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: 0.4, updated_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    // cleanupOrphanWines still looks the wine up (any applied row is a
    // cleanup candidate, regardless of its lwin score) — this wine's
    // wineRows fixture isn't provided to the cleanup ("id, created_at")
    // read, so it comes back empty and cleanup no-ops. The lwin_score
    // gate is clearBatchLwinStamps' own, and it never reaches the wines
    // table AT ALL for its own (lwin-columns) read, since the row is
    // filtered out of qualifyingRows before any wine id is looked up.
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(supabase.updates).toHaveLength(0);
  });

  it("never discards a clear already counted when a later candidate's update errors (Sol audit 2026-08-27 round 2, finding 7)", async () => {
    const WINE_OK = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const WINE_BAD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          return chain({
            data: [
              { applied_wine_id: WINE_OK, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: STAMP.score },
              { applied_wine_id: WINE_BAD, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: STAMP.score },
            ],
            error: null,
          });
        }
        return chain({ data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) {
              return chain({
                data: [
                  { id: WINE_OK, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: STAMP.score, updated_at: APPLY_TS },
                  { id: WINE_BAD, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: STAMP.score, updated_at: APPLY_TS },
                ],
                error: null,
              });
            }
            return chain({ data: [], error: null });
          },
          update: () => {
            const filters: Record<string, unknown> = {};
            const builder = {
              eq: (column: string, value: unknown) => {
                filters[column] = value;
                return builder;
              },
              select: async () => {
                if (filters.id === WINE_BAD) throw new Error("boom: update failed for this wine only");
                return { data: [{ id: filters.id }], error: null };
              },
            };
            return builder;
          },
        };
      }
      return chain({ data: [], error: null });
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 2, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 2, orphanWinesDeleted: 0, lwinStampsCleared: 1, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 1 });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("pages clearBatchLwinStamps' own wine lookup with .range()/.order() too, not just cleanupOrphanWines' (Sol audit 2026-08-27 round 4, finding 7 — the earlier pagination test only ever exercised the orphan-cleanup wine lookup)", async () => {
    const calls: TrackedCall[] = [];
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          return chain({
            data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: STAMP.lwinId, lwin_score: STAMP.score }],
            error: null,
          });
        }
        return trackedChain(calls, table, { data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) {
              return trackedChain(calls, table, {
                data: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, lwin_id: STAMP.lwinId, lwin_match_score: STAMP.score, updated_at: APPLY_TS }],
                error: null,
              });
            }
            return trackedChain(calls, table, { data: [], error: null });
          },
          update: (payload: Record<string, unknown>) => {
            const filters: Record<string, unknown> = {};
            const builder = {
              eq: (column: string, value: unknown) => {
                filters[column] = value;
                return builder;
              },
              select: async () => ({ data: [{ id: filters.id }], error: null }),
            };
            void payload;
            return builder;
          },
        };
      }
      return trackedChain(calls, table, { data: [], error: null });
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 1, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });

    // Every recorded call (cleanupOrphanWines' own candidate lookup, the
    // reference sweep it runs, AND clearBatchLwinStamps' lwin-columns wine
    // lookup) must carry both .range() and .order() — looped, not
    // hand-picked (finding 7).
    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) {
      expect(call.range, `expected ${call.table} to call .range()`).toBeDefined();
      expect(call.order, `expected ${call.table} to call .order()`).toBeDefined();
    }
  });
});
