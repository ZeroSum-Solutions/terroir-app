// revertImportBatch orphan wine cleanup (part 1: guards and re-checks).
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { describe, expect, it, vi } from "vitest";
import { revertImportBatch } from "./batch-service";
import { RESTAURANT_ID, BATCH_ID, chain, makeCleanupSupabase } from "./batch-service.helpers";

describe("revertImportBatch orphan wine cleanup", () => {
  const WINE_ID = "55555555-5555-4555-8555-555555555555";
  const APPLY_TS = "2026-01-01T00:00:01.000000Z";

  it("deletes a wine whose created_at exactly equals this batch's own apply-time snapshot, unreferenced everywhere", async () => {
    const supabase = makeCleanupSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS }],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, created_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 1, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
  });

  it("spares a wine still referenced by another table (e.g. inventory_items)", async () => {
    const supabase = makeCleanupSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS }],
      referencedByTable: { inventory_items: [WINE_ID] },
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, created_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
  });

  it("spares a wine another (non-reverting) batch's import_batch_rows still names", async () => {
    const supabase = makeCleanupSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS }],
      crossBatchWineIds: [WINE_ID],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, created_at: APPLY_TS }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(supabase.from).toHaveBeenCalledWith("import_batch_rows");
  });

  it("spares a wine whose created_at does NOT match this batch's own apply-time snapshot (timestamp-equality guard, proof against non-malicious writers only — Sol audit 2026-08-27 round 2, finding 1 — replaces the old `created_at >= batch.created_at` heuristic a bare-wine write path like src/app/api/wines/create-from-lwin/route.ts could pass without ever being this batch's own wine)", async () => {
    const supabase = makeCleanupSupabase({
      snapshotRows: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS }],
      wineRows: [{ id: WINE_ID, restaurant_id: RESTAURANT_ID, created_at: "2025-06-01T00:00:00.000000Z" }],
    });
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
  });

  it("re-checks every non-RESTRICT WINE_REFERENCING_TABLES table immediately before deleting a wine, not just in the bulk sweep (Sol audit 2026-08-27 round 5, finding 1, extended round 6, finding 1, generalized round 7, finding 1 — only the three RESTRICT WINE_REFERENCING_TABLES are trusted from the bulk sweep alone; a race there is instead caught by the DELETE's own RESTRICT-FK failure, not re-checked here)", async () => {
    // A stock_adjustments reference that only shows up on the FRESH,
    // concurrent final re-check (not the bulk sweep) must still spare the
    // wine — proves findForgeableReferencesForWine actually runs and is
    // actually honored (replaces round 2 finding 2's inventory_items
    // version of this test, which exercised a table this design no longer
    // re-checks post-bulk-sweep).
    let stockAdjustmentsCall = 0;
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        // Call 1 is the snapshot (before the RPC); every later call is an
        // "other batch" cross-check, and none of these tests have another
        // batch to find.
        if (importBatchRowsCalls === 1) {
          return chain({ data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }], error: null });
        }
        return chain({ data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({ data: [{ id: WINE_ID, created_at: APPLY_TS }], error: null });
          },
          delete: () => {
            throw new Error("wines must never be deleted — the fresh concurrent re-check finds a reference");
          },
        };
      }
      if (table === "stock_adjustments") {
        stockAdjustmentsCall += 1;
        // Bulk sweep (call 1): no references. Final concurrent re-check
        // (call 2): a reference appeared — a concurrent, cross-tenant-
        // forgeable insert in the gap between the bulk sweep and the
        // delete.
        if (stockAdjustmentsCall === 1) return chain({ data: [], error: null });
        return chain({ data: [{ wine_id: WINE_ID }], error: null });
      }
      return chain({ data: [], error: null });
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(stockAdjustmentsCall).toBe(2);
  });

  it("spares a wine — AND the availability_events row it just gained — when a set_wine_availability call lands after the bulk sweep but is caught by the fresh concurrent re-check (Sol audit round 6, finding 1 — the BLOCK finding: availability_events was previously missing from findForgeableReferencesForWine entirely, so this exact scenario cascade-destroyed a legitimate manager action)", async () => {
    let availabilityEventsCall = 0;
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          return chain({ data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }], error: null });
        }
        return chain({ data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({ data: [{ id: WINE_ID, created_at: APPLY_TS }], error: null });
          },
          delete: () => {
            throw new Error("wines must never be deleted — the fresh concurrent re-check finds a legitimate availability_events row");
          },
        };
      }
      if (table === "availability_events") {
        availabilityEventsCall += 1;
        // Bulk sweep (call 1): no events yet. Final concurrent re-check
        // (call 2): a manager's set_wine_availability landed in the gap.
        if (availabilityEventsCall === 1) return chain({ data: [], error: null });
        return chain({ data: [{ wine_id: WINE_ID }], error: null });
      }
      return chain({ data: [], error: null });
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(availabilityEventsCall).toBe(2);
  });

  it("spares a wine when a SERVICE-ROLE open_bottles insert (POST /api/open-bottles) lands after the bulk sweep and is caught ONLY by the fresh concurrent re-check — there is no CAS backstop for this one, unlike availability_events (Sol audit round 7, finding 1 — the BLOCK finding: open_bottles, cellar_health, and pricing_recommendations were previously missing from findForgeableReferencesForWine entirely, even though a member being policy-denied from writing them directly does not stop these service-role writers)", async () => {
    let openBottlesCall = 0;
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          return chain({ data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }], error: null });
        }
        return chain({ data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({ data: [{ id: WINE_ID, created_at: APPLY_TS }], error: null });
          },
          delete: () => {
            throw new Error("wines must never be deleted — the fresh concurrent re-check finds a service-role open_bottles row");
          },
        };
      }
      if (table === "open_bottles") {
        openBottlesCall += 1;
        // Bulk sweep (call 1): no open bottle yet. Final concurrent
        // re-check (call 2): POST /api/open-bottles' service-role insert
        // landed in the gap — it never touches the wines row, so nothing
        // but this concurrent re-check can catch it.
        if (openBottlesCall === 1) return chain({ data: [], error: null });
        return chain({ data: [{ wine_id: WINE_ID }], error: null });
      }
      return chain({ data: [], error: null });
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(openBottlesCall).toBe(2);
  });

  it("issues all SEVEN non-RESTRICT-table re-checks CONCURRENTLY — holds every request pending and proves all seven are ISSUED before any one of them is allowed to resolve (Sol audit round 6, finding 3, extended round 7, finding 1 — the previous version of this test only recorded .from() call ORDER via a synchronous log, which sequential awaits would satisfy just as well as a real Promise.all; this version can only pass if the implementation actually calls all seven before awaiting any. Round 7 extends the set from four to seven: open_bottles, cellar_health, and pricing_recommendations join the group as the FULL set of non-RESTRICT WINE_REFERENCING_TABLES tables, not just the RLS-gap-forgeable ones)", async () => {
    // Every table that participates in the final re-check gets a
    // "deferred" mock on its SECOND call (the first call is the bulk
    // sweep, which must resolve immediately so the sequential bulk-sweep
    // loop can finish and reach the final concurrent re-check at all) —
    // its promise is held open until this test explicitly resolves it.
    const FINAL_RECHECK_TABLES = [
      "import_batch_rows",
      "stock_adjustments",
      "bottle_closeouts",
      "availability_events",
      "open_bottles",
      "cellar_health",
      "pricing_recommendations",
    ] as const;
    const issued: string[] = [];
    const resolvers: Partial<Record<string, (result: { data: unknown; error: unknown }) => void>> = {};
    function deferredChain(table: string) {
      issued.push(table);
      const node: Record<string, unknown> = {
        select: () => node,
        eq: () => node,
        neq: () => node,
        order: () => node,
        range: () => node,
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
          new Promise((res) => {
            resolvers[table] = res;
          }).then(resolve, reject),
      };
      return node;
    }

    let importBatchRowsCalls = 0;
    const bulkSweepCallCounts: Partial<Record<string, number>> = {};
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          // The snapshot, before the RPC.
          return chain({ data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }], error: null });
        }
        if (importBatchRowsCalls === 2) {
          // The bulk sweep's own cross-batch check — must resolve
          // immediately so the sequential bulk sweep can complete.
          return chain({ data: [], error: null });
        }
        // The final re-check's own cross-batch claim.
        return deferredChain("import_batch_rows");
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({ data: [{ id: WINE_ID, created_at: APPLY_TS }], error: null });
          },
          delete: () => {
            const builder = {
              eq: () => builder,
              select: async () => ({ data: [{ id: WINE_ID }], error: null }),
            };
            return builder;
          },
        };
      }
      if ((FINAL_RECHECK_TABLES as readonly string[]).includes(table)) {
        bulkSweepCallCounts[table] = (bulkSweepCallCounts[table] ?? 0) + 1;
        return bulkSweepCallCounts[table] === 1 ? chain({ data: [], error: null }) : deferredChain(table);
      }
      // The remaining bulk-sweep-only RESTRICT WINE_REFERENCING_TABLES
      // tables (inventory_items, wine_list_items, pour_events).
      return chain({ data: [], error: null });
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };

    const revertPromise = revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);

    // Wait until the implementation has actually issued all seven final
    // re-check requests — proving they were all STARTED (Promise.all)
    // rather than one being awaited before the next is even issued.
    await vi.waitFor(() => {
      if (issued.length < 7) throw new Error(`only ${issued.length}/7 issued so far`);
    });
    expect(new Set(issued)).toEqual(new Set(FINAL_RECHECK_TABLES));

    // Only now let them resolve — none referenced, so the wine qualifies.
    for (const table of FINAL_RECHECK_TABLES) {
      resolvers[table]!({ data: [], error: null });
    }

    const result = await revertPromise;
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 1, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
  });

  it("adds a CAS filter to the wine DELETE and treats a zero-row CAS mismatch as a skip, not a failure (Sol audit round 6, finding 1 — a legitimate mid-window mutation, e.g. set_wine_availability, bumps updated_at and must spare both the wine and its own new availability_events row)", async () => {
    const deleteFilters: Record<string, unknown> = {};
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          return chain({ data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }], error: null });
        }
        return chain({ data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({ data: [{ id: WINE_ID, created_at: APPLY_TS }], error: null });
          },
          delete: () => {
            const builder = {
              eq: (column: string, value: unknown) => {
                deleteFilters[column] = value;
                return builder;
              },
              select: async () => {
                // Simulates the real DB: a concurrent UPDATE (e.g.
                // set_wine_availability) already moved updated_at past
                // APPLY_TS by the time this DELETE's WHERE clause
                // evaluates, so it matches zero rows even though
                // id/restaurant_id alone would have matched.
                return { data: [], error: null };
              },
            };
            return builder;
          },
        };
      }
      // No references anywhere — nothing but the CAS itself spares the wine.
      return chain({ data: [], error: null });
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);

    // The .eq("updated_at", ...) filter was actually issued, carrying the
    // exact timestamp guard 1 matched against.
    expect(deleteFilters.updated_at).toBe(APPLY_TS);
    expect(deleteFilters.id).toBe(WINE_ID);
    expect(deleteFilters.restaurant_id).toBe(RESTAURANT_ID);

    // Zero rows deleted, but that's a skip — not counted in cleanupFailures.
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
  });

  it("skips a wine when the service-role sweep sees a forged cross-tenant import_batch_rows reference the RLS client cannot see (Sol audit 2026-08-27 round 5, finding 1(a) — import_batch_rows is itself member-insertable/updatable with an arbitrary applied_wine_id, so this cross-batch claim belongs in the forgeable group, not treated as unforgeable)", async () => {
    const rlsFrom = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        return chain({ data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({ data: [{ id: WINE_ID, created_at: APPLY_TS }], error: null });
          },
          delete: () => {
            throw new Error("wines must never be deleted — the service client sees a forged cross-batch reference");
          },
        };
      }
      return chain({ data: [], error: null });
    });

    let serviceImportBatchRowsCalls = 0;
    const serviceFrom = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        serviceImportBatchRowsCalls += 1;
        // A member forged a row in some OTHER batch directly naming this
        // wine as applied_wine_id — invisible to the RLS client whenever
        // it belongs to a different tenant, visible to the service-role
        // sweep regardless.
        return chain({ data: [{ applied_wine_id: WINE_ID }], error: null });
      }
      return chain({ data: [], error: null });
    });

    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from: rlsFrom };
    const serviceClient = { from: serviceFrom };

    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, serviceClient as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(serviceImportBatchRowsCalls).toBeGreaterThan(0);
  });

  it("increments cleanupFailures (without setting orphanCleanupSkipped) when the service-role client is present but fails on its first real request — e.g. an invalid-but-present SUPABASE_SERVICE_ROLE_KEY, which still constructs a client (createServiceRoleClient) but fails only once actually used (Sol audit 2026-08-27 round 5, finding 3)", async () => {
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          return chain({ data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }], error: null });
        }
        throw new Error("boom: invalid service-role key — request rejected");
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({ data: [{ id: WINE_ID, created_at: APPLY_TS }], error: null });
          },
          delete: () => {
            throw new Error("no delete should ever be attempted");
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 1 });
    errorSpy.mockRestore();
  });

  it("never fails the revert, and never discards a delete already counted, when a later candidate's cleanup errors (Sol audit 2026-08-27 round 2, finding 7)", async () => {
    const WINE_OK = "99999999-9999-4999-8999-999999999999";
    const WINE_BAD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          return chain({
            data: [
              { applied_wine_id: WINE_OK, updated_at: APPLY_TS, lwin_id: null, lwin_score: null },
              { applied_wine_id: WINE_BAD, updated_at: APPLY_TS, lwin_id: null, lwin_score: null },
            ],
            error: null,
          });
        }
        return chain({ data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({
              data: [
                { id: WINE_OK, created_at: APPLY_TS },
                { id: WINE_BAD, created_at: APPLY_TS },
              ],
              error: null,
            });
          },
          delete: () => {
            const filters: Record<string, unknown> = {};
            const builder = {
              eq: (column: string, value: unknown) => {
                filters[column] = value;
                return builder;
              },
              select: async () => {
                if (filters.id === WINE_BAD) throw new Error("boom: delete failed for this wine only");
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
    // WINE_OK's delete succeeded and its count must survive WINE_BAD's
    // failure, not get reset to 0 — that's the whole point of finding 7.
    expect(result).toEqual({ ok: true, revertedCount: 2, orphanWinesDeleted: 1, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 1 });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
