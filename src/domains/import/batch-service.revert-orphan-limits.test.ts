// revertImportBatch orphan wine cleanup (part 2: failure handling, paging
// and the cleanup budget).
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { describe, expect, it, vi } from "vitest";
import { revertImportBatch } from "./batch-service";
import { CLEANUP_BUDGET_FROM_ENTRY_MS } from "./constants";
import {
  RESTAURANT_ID,
  BATCH_ID,
  chain,
  type TrackedCall,
  trackedChain,
} from "./batch-service.helpers";

describe("revertImportBatch orphan wine cleanup", () => {
  const WINE_ID = "55555555-5555-4555-8555-555555555555";
  const APPLY_TS = "2026-01-01T00:00:01.000000Z";

  it("never fails the revert when cleanup itself errors before ever finding a candidate", async () => {
    let importBatchRowsCalls = 0;
    const supabase = {
      rpc: vi.fn().mockResolvedValue({ data: 3, error: null }),
      from: vi.fn((table: string) => {
        if (table === "import_batch_rows") {
          importBatchRowsCalls += 1;
          if (importBatchRowsCalls === 1) {
            return chain({
              data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }],
              error: null,
            });
          }
        }
        throw new Error("boom: cleanup query failed");
      }),
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 3, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 1 });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("spares a wine whose only reference hides past PostgREST's 1,000-row page (pagination fail-safe), and every paged read the cleanup path issues — every reference table in the sweep, the cross-batch check, and the candidate wine lookup, not just the one table that happened to paginate — carries BOTH .range() and .order() (Sol audit 2026-08-27 round 3, finding 8(a); loop broadened round 4, finding 7 — a hand-picked single-table check could miss a paged read elsewhere in the same sweep that silently dropped its own .order())", async () => {
    // Sol audit 2026-08-27 round 1, finding 2: max_rows truncation on a
    // reference query fails UNSAFE — wine B's single reference hidden
    // behind 1,000 rows of wine A's references made B look orphaned.
    // fetchAllRows pages until a short page; this mock serves B's
    // reference only on page 2.
    const WINE_A = "77777777-7777-4777-8777-777777777777";
    const WINE_B = "88888888-8888-4888-8888-888888888888";
    const calls: TrackedCall[] = [];
    let invPage = 0;
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          // The snapshot read — not part of the cleanup path proper (never
          // deadline-gated, and its own pagination is separately pinned by
          // "pages the applied-rows snapshot..." above), so intentionally
          // left off the tracked call log this test asserts over.
          return chain({
            data: [
              { applied_wine_id: WINE_A, updated_at: APPLY_TS, lwin_id: null, lwin_score: null },
              { applied_wine_id: WINE_B, updated_at: APPLY_TS, lwin_id: null, lwin_score: null },
            ],
            error: null,
          });
        }
        return trackedChain(calls, table, { data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return trackedChain(calls, table, {
              data: [
                { id: WINE_A, created_at: APPLY_TS },
                { id: WINE_B, created_at: APPLY_TS },
              ],
              error: null,
            });
          },
          delete: () => {
            throw new Error("wines must never be deleted — both candidates are referenced");
          },
        };
      }
      if (table === "inventory_items") {
        invPage += 1;
        if (invPage === 1) {
          return trackedChain(calls, table, { data: Array.from({ length: 1000 }, () => ({ wine_id: WINE_A })), error: null });
        }
        return trackedChain(calls, table, { data: [{ wine_id: WINE_B }], error: null });
      }
      return trackedChain(calls, table, { data: [], error: null });
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(invPage).toBe(2);

    const inventoryReads = calls.filter((c) => c.table === "inventory_items" && c.range);
    expect(inventoryReads.map((c) => c.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ]);

    // Broadened assertion (finding 7): loop over EVERY recorded call —
    // every WINE_REFERENCING_TABLES table the bulk sweep + the per-wine
    // re-check touched, the cross-batch import_batch_rows check, AND the
    // candidate wine lookup — rather than hand-picking inventory_items
    // alone. Every one of them must carry both .range() and a deterministic
    // .order() naming a real column, with no exceptions.
    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) {
      expect(call.range, `expected ${call.table} to call .range()`).toBeDefined();
      expect(call.order, `expected ${call.table} to call .order()`).toBeDefined();
      expect(typeof call.order?.[0]).toBe("string");
      expect((call.order?.[0] as string).length).toBeGreaterThan(0);
    }
  });

  it("runs reference checks against the service-role client, not the caller's RLS-scoped client (Sol audit 2026-08-27 round 3, finding 3) — a reference invisible to the RLS client but visible to the service client still spares the wine", async () => {
    // Two DISTINCT dispatchers: `rlsFrom` stands in for the caller's own
    // tenant-scoped client (as if RLS is hiding a tenant-B
    // stock_adjustments row from tenant A), `serviceFrom` stands in for
    // the service-role client that sees every tenant's rows. If
    // cleanupOrphanWines ever ran its reference sweep against the wrong
    // one, the wine would get deleted here — this test is written so
    // that mistake fails loudly.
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
            throw new Error("wines must never be deleted — the service client sees a live reference");
          },
        };
      }
      // Every WINE_REFERENCING_TABLES table, on the RLS client: nothing
      // visible (as if RLS is hiding the cross-tenant row).
      return chain({ data: [], error: null });
    });

    const serviceFrom = vi.fn((table: string) => {
      if (table === "stock_adjustments") {
        // The service-role client sees a cross-tenant reference the RLS
        // client cannot.
        return chain({ data: [{ wine_id: WINE_ID }], error: null });
      }
      if (table === "import_batch_rows") return chain({ data: [], error: null });
      return chain({ data: [], error: null });
    });

    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from: rlsFrom };
    const serviceClient = { from: serviceFrom };

    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, serviceClient as never);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(serviceFrom).toHaveBeenCalledWith("stock_adjustments");
  });

  it("skips orphan-wine cleanup entirely (never deletes, never errors, never falls back to the RLS client) when no service-role client is available (Sol audit 2026-08-27 round 3, finding 3)", async () => {
    const from = vi.fn((table: string) => {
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
            throw new Error("wines must never be deleted when no service-role client is available");
          },
        };
      }
      throw new Error(`unexpected reference-table read on the RLS client for table ${table} — cleanup should have no-opped before reaching here`);
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, null);
    expect(result).toEqual({ ok: true, revertedCount: 1, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: false, orphanCleanupSkipped: true, cleanupFailures: 0 });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("halts the bulk reference sweep BEFORE issuing its next chunk request once CLEANUP_BUDGET_FROM_ENTRY_MS elapses MID-sweep — proved via the recorded call log, not just the truncated flag after the fact (Sol audit 2026-08-27 round 4, finding 2 — deadline now measured from revertImportBatch's own entry and checked before EVERY cleanup-path request)", async () => {
    const wineIds = [
      "11111111-1111-4aaa-8aaa-111111111111",
      "22222222-2222-4aaa-8aaa-222222222222",
      "33333333-3333-4aaa-8aaa-333333333333",
    ];

    // A monotonically-advancing fake clock, captured at revertImportBatch's
    // own ENTRY (t0 = 1,000,000). Every cleanup-path request below advances
    // the clock by STEP_MS=4,000 AFTER the deadline check that gates it has
    // already passed — modeling real per-request latency. With
    // CLEANUP_BUDGET_FROM_ENTRY_MS=20,000, the deadline (1,020,000) falls
    // strictly BETWEEN two of the bulk sweep's own chunk requests (the 5th,
    // open_bottles, still checks in at exactly 1,020,000 — not-greater-than
    // still passes; the 6th, pour_events, checks in at 1,024,000 and must
    // never fire) — not before the sweep starts and not only after it
    // finishes over budget. The snapshot read (never deadline-gated) does
    // not advance the clock at all, matching revertImportBatch's own
    // contract that it's exempt.
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const STEP_MS = 4_000;

    const calls: TrackedCall[] = [];
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          // The snapshot read — exempt from the deadline; no clock advance.
          return chain({
            data: wineIds.map((id) => ({ applied_wine_id: id, updated_at: APPLY_TS, lwin_id: null, lwin_score: null })),
            error: null,
          });
        }
        // The bulk sweep's cross-batch check.
        now += STEP_MS;
        return trackedChain(calls, table, { data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            now += STEP_MS;
            return trackedChain(calls, table, { data: wineIds.map((id) => ({ id, created_at: APPLY_TS })), error: null });
          },
          delete: () => {
            throw new Error("the deadline was already blown mid-sweep — no delete should ever be attempted");
          },
        };
      }
      now += STEP_MS;
      return trackedChain(calls, table, { data: [], error: null });
    });

    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 3, error: null }), from };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);

    expect(result).toEqual({ ok: true, revertedCount: 3, orphanWinesDeleted: 0, lwinStampsCleared: 0, cleanupTruncated: true, orphanCleanupSkipped: false, cleanupFailures: 0 });
    expect(errorSpy).toHaveBeenCalled();

    // The call log is the actual proof: the candidate wine lookup, then
    // the cross-batch check, then the sweep's own reordered table list
    // (WINE_REFERENCING_TABLES) up through open_bottles (the 5th table) —
    // and NOTHING after it. pour_events (6th) and every table after it,
    // including the cross-tenant-forgeable stock_adjustments/
    // bottle_closeouts checked LAST (finding 1), must never appear —
    // proving the halt happened BEFORE that next request was issued, not
    // merely that the sweep was later flagged as having run over budget.
    expect(calls.map((c) => c.table)).toEqual([
      "wines",
      "import_batch_rows",
      "wine_list_items",
      "inventory_items",
      "availability_events",
      "open_bottles",
    ]);

    errorSpy.mockRestore();
    nowSpy.mockRestore();
  });

  it("halts a single lookup's own ID-CHUNK loop BEFORE issuing its 2nd id-chunk request once the deadline elapses mid-chunk (Sol audit 2026-08-27 round 5, finding 5 — the round 4 fake-clock test only ever proved a halt at a table/candidate boundary, never an id-chunk boundary within one lookup)", async () => {
    // 150 candidate wine ids => the candidate wine lookup's own
    // fetchAllRowsForIds chunks them into two id-chunks of 100 + 50
    // (IN_CLAUSE_CHUNK_SIZE=100) — this test forces the deadline to elapse
    // exactly between those two chunk requests.
    const wineIds = Array.from({ length: 150 }, (_, i) => `wine-chunk-${i}`);
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    let wineSelectCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        // Snapshot only — the flow never reaches a cross-batch check in
        // this test, since the candidate lookup itself halts first.
        return chain({
          data: wineIds.map((id) => ({ applied_wine_id: id, updated_at: APPLY_TS, lwin_id: null, lwin_score: null })),
          error: null,
        });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            wineSelectCalls += 1;
            if (wineSelectCalls === 1) {
              // 1st id-chunk (100 ids) succeeds, but consumes enough time
              // to blow the deadline before the 2nd id-chunk request.
              now += CLEANUP_BUDGET_FROM_ENTRY_MS + 1;
              return chain({ data: wineIds.slice(0, 100).map((id) => ({ id, created_at: APPLY_TS })), error: null });
            }
            throw new Error("a 2nd id-chunk request must never be issued once the deadline has passed");
          },
          delete: () => {
            throw new Error("no delete should ever be attempted — the deadline was blown mid-chunk-loop");
          },
        };
      }
      throw new Error(`unexpected reference-table read for ${table} — the candidate lookup should halt before reaching it`);
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 150, error: null }), from };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toMatchObject({ ok: true, cleanupTruncated: true, orphanWinesDeleted: 0 });
    expect(wineSelectCalls).toBe(1);
    errorSpy.mockRestore();
    nowSpy.mockRestore();
  });

  it("halts a single reference table's own PAGE loop BEFORE issuing its 2nd page request once the deadline elapses mid-page (Sol audit 2026-08-27 round 5, finding 5 — the round 4 fake-clock test only ever proved a halt at a table/candidate boundary, never a page boundary within one table)", async () => {
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    let wineListItemsCalls = 0;
    let importBatchRowsCalls = 0;
    const from = vi.fn((table: string) => {
      if (table === "import_batch_rows") {
        importBatchRowsCalls += 1;
        if (importBatchRowsCalls === 1) {
          return chain({ data: [{ applied_wine_id: WINE_ID, updated_at: APPLY_TS, lwin_id: null, lwin_score: null }], error: null });
        }
        // The bulk sweep's cross-batch check — a single, empty page.
        return chain({ data: [], error: null });
      }
      if (table === "wines") {
        return {
          select: (columns: string) => {
            if (columns.includes("lwin")) return chain({ data: [], error: null });
            return chain({ data: [{ id: WINE_ID, created_at: APPLY_TS }], error: null });
          },
          delete: () => {
            throw new Error("no delete should ever be attempted — the deadline was blown mid-page-loop");
          },
        };
      }
      if (table === "wine_list_items") {
        wineListItemsCalls += 1;
        if (wineListItemsCalls === 1) {
          // A full 1,000-row page (some other wine's references — this
          // test doesn't care whose) forces fetchAllRows to request a 2nd
          // page; consume enough time first to blow the deadline before
          // that 2nd page request goes out.
          now += CLEANUP_BUDGET_FROM_ENTRY_MS + 1;
          return chain({ data: Array.from({ length: 1000 }, () => ({ wine_id: "some-other-wine" })), error: null });
        }
        throw new Error("a 2nd page request for this table must never be issued once the deadline has passed");
      }
      throw new Error(`unexpected reference-table read for ${table} — the sweep should halt before reaching it`);
    });
    const supabase = { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await revertImportBatch(supabase as never, RESTAURANT_ID, BATCH_ID, supabase as never);
    expect(result).toMatchObject({ ok: true, cleanupTruncated: true, orphanWinesDeleted: 0 });
    expect(wineListItemsCalls).toBe(1);
    errorSpy.mockRestore();
    nowSpy.mockRestore();
  });
});
