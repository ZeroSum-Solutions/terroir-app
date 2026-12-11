// Shared fixtures and query-builder mocks for the batch-service.*.test.ts
// suites (split out of the former batch-service.test.ts). Not a test file.
// The stateful table/RPC fakes stay in batch-service.fakes.ts.

import { vi } from "vitest";
import { type PreviewRow } from "./preview-service";

export const RESTAURANT_ID = "11111111-1111-4111-8111-111111111111";
export const USER_ID = "22222222-2222-4222-8222-222222222222";
export const BATCH_ID = "33333333-3333-4333-8333-333333333333";

export function csv(rows: string) {
  return Buffer.from(`producer,name,vintage,quantity,unit_cost\n${rows}`);
}


// Shared by applyLwinRejections' own tests below and applyLwinApprovalVeto's
// (BLOCK 2, Sol audit round 3 finding 2) — a single matched-row fixture
// builder so the two describe blocks can never drift on what a "matched
// row" fixture actually looks like.
export function matchedRow(overrides: Partial<PreviewRow> = {}): PreviewRow {
  return {
    rowNumber: 1,
    raw: {
      producer: "Domaine A",
      name: "Cuvee 1",
      vintage: "2020",
      varietal: null,
      region: null,
      country: null,
      size_ml: null,
      format: null,
      currency: null,
      quantity: "6",
      unit_cost: "24.50",
      bin: null,
      section: null,
    },
    rawText: {
      producer: "Domaine A",
      name: "Cuvee 1",
      vintage: "2020",
      varietal: "",
      region: "",
      country: "",
      size_ml: "",
      format: "",
      currency: "",
      quantity: "6",
      unit_cost: "24.50",
      bin: "",
      section: "",
    },
    rowState: "valid",
    errors: [],
    lwinStatus: "matched",
    lwinId: "LWIN001",
    lwinScore: 0.9,
    lwinDisplayName: "Domaine A Cuvee One 2020",
    costStatus: "present", producerStatus: "present",
    resolution: "auto",
    mergedFromRowNumbers: [],
    duplicateReason: null,
    ...overrides,
  };
}


/** A thenable mini query-builder: every chain method returns itself (so
 * any call order/combination works), and `await`ing the chain (or calling
 * a terminal method like .maybeSingle()) resolves to `result`. Good
 * enough for mocks that don't need to inspect which filters were applied. */
export function chain(result: { data: unknown; error: unknown }) {
  const node: Record<string, unknown> = {
    select: () => node,
    eq: () => node,
    neq: () => node,
    in: () => node,
    not: () => node,
    gte: () => node,
    order: () => node,
    range: () => node,
    maybeSingle: async () => result,
    single: async () => result,
    then: (resolve: (v: typeof result) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return node;
}

/** Sol audit 2026-08-27 round 3, finding 8(a): a query-builder mock that
 * RECORDS every `.range()`/`.order()` call it receives (into `calls`,
 * pushed by the caller) rather than just serving canned pages by
 * invocation count — so a pagination test can assert the actual
 * from/to/column values a paging loop used, not just that it happened to
 * call `from()` the right number of times. */
export type TrackedCall = { table: string; range?: [number, number]; order?: [string, unknown] };
export function trackedChain(calls: TrackedCall[], table: string, result: { data: unknown; error: unknown }) {
  const record: TrackedCall = { table };
  calls.push(record);
  const node: Record<string, unknown> = {
    select: () => node,
    eq: () => node,
    neq: () => node,
    in: () => node,
    not: () => node,
    gte: () => node,
    order: (column: string, opts?: unknown) => {
      record.order = [column, opts];
      return node;
    },
    range: (from: number, to: number) => {
      record.range = [from, to];
      return node;
    },
    then: (resolve: (v: typeof result) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return node;
}

/** A `from` mock for revertImportBatch's cleanup step that finds nothing
 * to clean up — for tests that only care about the RPC-translation
 * behavior, not the cleanup itself. The snapshot read (import_batch_rows,
 * apply_status = 'applied') now happens BEFORE the RPC call regardless of
 * whether the RPC ends up succeeding, so this needs to answer that call
 * even for the RPC-error tests below. */
export function noopCleanupFrom() {
  return vi.fn((table: string) => {
    if (table === "import_batch_rows") {
      return chain({ data: [], error: null });
    }
    if (table === "wines") {
      return { select: () => chain({ data: [], error: null }) };
    }
    return chain({ data: [], error: null });
  });
}



/** Builds the full `from` dispatcher for a revert cleanup call. All
 * timestamp-equality evidence (`snapshotRows`, `wineRows.created_at`)
 * is supplied explicitly by each test — nothing here infers it — so a
 * test that means guard 1 (the timestamp-equality check, proof against
 * non-malicious writers only — see cleanupOrphanWines' own header) to
 * MATCH must say so with matching timestamps, and a test that means it
 * NOT to match must say so with mismatched ones. `referencedByTable`
 * lists, per wine-referencing table, which wine ids that table has a
 * row for. `crossBatchWineIds` lists wine ids some OTHER batch's
 * import_batch_rows.applied_wine_id still names. */
export function makeCleanupSupabase(opts: {
  snapshotRows: Array<{ applied_wine_id: string; updated_at: string }>;
  wineRows: Array<{ id: string; restaurant_id: string; created_at: string }>;
  referencedByTable?: Record<string, string[]>;
  crossBatchWineIds?: string[];
}) {
  let importBatchRowsCalls = 0;
  const from = vi.fn((table: string) => {
    if (table === "import_batch_rows") {
      importBatchRowsCalls += 1;
      if (importBatchRowsCalls === 1) {
        // The snapshot, read BEFORE the revert RPC.
        return chain({
          data: opts.snapshotRows.map((r) => ({ ...r, lwin_id: null, lwin_score: null })),
          error: null,
        });
      }
      // Every subsequent import_batch_rows read is an "other batch"
      // cross-check inside findReferencedWineIds.
      return chain({ data: (opts.crossBatchWineIds ?? []).map((id) => ({ applied_wine_id: id })), error: null });
    }
    if (table === "wines") {
      return {
        select: (columns: string) => {
          if (columns.includes("lwin")) {
            // clearBatchLwinStamps' read — these cleanup-focused tests
            // never send a qualifying lwin row, so it never gets here,
            // but answer harmlessly in case that changes.
            return chain({ data: [], error: null });
          }
          return chain({ data: opts.wineRows.map((w) => ({ id: w.id, created_at: w.created_at })), error: null });
        },
        delete: () => {
          const filters: Record<string, unknown> = {};
          const builder = {
            eq: (column: string, value: unknown) => {
              filters[column] = value;
              return builder;
            },
            select: async () => {
              // The CAS guard's `.eq("updated_at", ...)` (Sol audit round
              // 6, finding 1) compares against the exact created_at value
              // this mock's own SELECT just returned for the wine — these
              // fixtures never model a separate updated_at column, so the
              // CAS naturally matches whenever nothing else in the test
              // moved the wine (the common case every pre-round-6 test
              // here means). A dedicated CAS-mismatch test below builds
              // its own delete mock instead, to model a real concurrent
              // update actually changing the row between the SELECT and
              // the DELETE.
              const match = opts.wineRows.find((row) =>
                Object.entries(filters).every(([k, v]) => {
                  const r = row as Record<string, unknown>;
                  if (k === "updated_at") return r.created_at === v;
                  return r[k] === v;
                }),
              );
              return { data: match ? [{ id: match.id }] : [], error: null };
            },
          };
          return builder;
        },
      };
    }
    const refs = opts.referencedByTable?.[table] ?? [];
    return chain({ data: refs.map((id) => ({ wine_id: id })), error: null });
  });
  return { rpc: vi.fn().mockResolvedValue({ data: 1, error: null }), from };
}
