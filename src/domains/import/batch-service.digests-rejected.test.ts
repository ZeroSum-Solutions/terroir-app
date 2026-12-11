// deriveBatchStatus, canonicalizeRowOverrides, content_sha256 digests and
// rejectedLwinRows behaviour.
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalizeRowOverrides,
  confirmImportBatch,
  deriveBatchStatus,
  type BatchCounts,
} from "./batch-service";
import { fakeImportBatchesTable, makeRpc, type FakeBatchRow } from "./batch-service.fakes";
import { RESTAURANT_ID, USER_ID, BATCH_ID, csv } from "./batch-service.helpers";

describe("deriveBatchStatus", () => {
  const base: BatchCounts = { total: 10, applied: 0, excluded: 0, pending: 0, eligibleNotApplied: 10 };

  it("is 'created' when nothing has been applied yet", () => {
    expect(deriveBatchStatus(base)).toBe("created");
  });

  it("is 'applying' once some rows are applied but work remains", () => {
    expect(deriveBatchStatus({ ...base, applied: 3, eligibleNotApplied: 7 })).toBe("applying");
  });

  it("is 'applying' while any row is still pending resolution, even if all eligible rows are applied", () => {
    expect(deriveBatchStatus({ total: 10, applied: 8, excluded: 0, pending: 2, eligibleNotApplied: 0 })).toBe(
      "applying",
    );
  });

  it("is 'completed' once every row has a final fate and nothing is pending", () => {
    expect(deriveBatchStatus({ total: 10, applied: 7, excluded: 3, pending: 0, eligibleNotApplied: 0 })).toBe(
      "completed",
    );
  });
});

describe("canonicalizeRowOverrides", () => {
  it("returns null for undefined overrides", () => {
    expect(canonicalizeRowOverrides(undefined)).toBeNull();
  });

  it("returns null when every row's override is an empty field set", () => {
    expect(canonicalizeRowOverrides({ "1": {}, "2": {} })).toBeNull();
  });

  it("sorts rows numerically and fields in CANONICAL_HEADERS order, regardless of input order", () => {
    const a = canonicalizeRowOverrides({ "10": { quantity: "1" }, "2": { unit_cost: "5.00", name: "X" } });
    const b = canonicalizeRowOverrides({ "2": { name: "X", unit_cost: "5.00" }, "10": { quantity: "1" } });
    expect(a).toBe(b);
    expect(a).toBe(JSON.stringify([
      [2, [["name", "X"], ["unit_cost", "5.00"]]],
      [10, [["quantity", "1"]]],
    ]));
  });
});

// Item 2 — per-row LWIN match visibility/rejection. The digest-format tests
// here are the LOAD-BEARING regression gate for this feature: every one of
// these must pass BEFORE and AFTER this feature's own changes, unchanged,
// because they pin the exact bytes already sitting in the (restaurant_id,
// content_sha256) unique index for every batch confirmed before rejection
// existed. See the item-2 brief's decision 2 for the full scheme.
describe("content_sha256 digest — backward compatibility (item 2 regression gate)", () => {
  it("a confirm with neither overrides nor rejections still hashes to the bare fileDigestHex, byte-for-byte", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    let captured: string | undefined;
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
        create_import_batch: (args) => {
          captured = (args as { p_content_sha256: string }).p_content_sha256;
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([]),
    };

    await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(captured).toBe(fileHex);
    expect(captured).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a confirm with overrides only still hashes to the exact pre-item-2 overrides-v1 format, unchanged", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const rowOverrides = { "1": { quantity: "12" } };
    const overridesJson = canonicalizeRowOverrides(rowOverrides);
    if (overridesJson === null) throw new Error("expected a non-null canonical overrides JSON");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const overridesHex = createHash("sha256").update(overridesJson).digest("hex");
    const expected = `overrides-v1:${overridesHex}:${fileHex}`;

    let captured: string | undefined;
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
        create_import_batch: (args) => {
          captured = (args as { p_content_sha256: string }).p_content_sha256;
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([]),
    };

    await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, { rowOverrides });

    expect(captured).toBe(expected);
  });
});

describe("content_sha256 digest — rejectedLwinRows (item 2, new v2 namespace)", () => {
  function captureDigestSupabase(matchRows: Array<{ idx: number; lwin_id: string | null; score: number | null }>) {
    const captured: string[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: matchRows, error: null }),
        create_import_batch: (args) => {
          captured.push((args as { p_content_sha256: string }).p_content_sha256);
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([]),
    };
    return { supabase, captured };
  }

  it("rejections alone produce a NEW overrides-v2 digest, distinct from the bare digest", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const { supabase, captured } = captureDigestSupabase([{ idx: 0, lwin_id: "LWIN001", score: 0.9 }]);

    await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rejectedLwinRows: ["1"],
    });

    expect(captured[0]).not.toBe(fileHex);
    expect(captured[0]).toMatch(/^overrides-v2:[0-9a-f]{64}:[0-9a-f]{64}$/);
    expect(captured[0].endsWith(`:${fileHex}`)).toBe(true);
  });

  it("rejections + overrides together also use the v2 namespace, distinct from an overrides-only v1 digest of the same overrides", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const rowOverrides = { "1": { quantity: "12" } };
    const { supabase: overridesOnlySupabase, captured: overridesOnlyCaptured } = captureDigestSupabase([
      { idx: 0, lwin_id: "LWIN001", score: 0.9 },
    ]);
    await confirmImportBatch(overridesOnlySupabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides,
    });

    const { supabase: combinedSupabase, captured: combinedCaptured } = captureDigestSupabase([
      { idx: 0, lwin_id: "LWIN001", score: 0.9 },
    ]);
    await confirmImportBatch(combinedSupabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides,
      rejectedLwinRows: ["1"],
    });

    expect(overridesOnlyCaptured[0]).toMatch(/^overrides-v1:/);
    expect(combinedCaptured[0]).toMatch(/^overrides-v2:/);
    expect(combinedCaptured[0]).not.toBe(overridesOnlyCaptured[0]);
  });

  it("hashes identically for the same rejected-row set regardless of order or duplicates (resume still works)", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\nDomaine B,Cuvee 2,2019,3,18.00\n");
    const matchRows = [
      { idx: 0, lwin_id: "LWIN001", score: 0.9 },
      { idx: 1, lwin_id: "LWIN002", score: 0.9 },
    ];
    const { supabase: a, captured: capturedA } = captureDigestSupabase(matchRows);
    await confirmImportBatch(a as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rejectedLwinRows: ["1", "2"],
    });
    const { supabase: b, captured: capturedB } = captureDigestSupabase(matchRows);
    await confirmImportBatch(b as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      // Reversed order, plus a duplicate — must canonicalize identically.
      rejectedLwinRows: ["2", "1", "2"],
    });

    expect(capturedA[0]).toBe(capturedB[0]);
  });

  it("a different rejected-row set hashes differently — not treated as a duplicate of the first", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\nDomaine B,Cuvee 2,2019,3,18.00\n");
    const matchRows = [
      { idx: 0, lwin_id: "LWIN001", score: 0.9 },
      { idx: 1, lwin_id: "LWIN002", score: 0.9 },
    ];
    const { supabase: a, captured: capturedA } = captureDigestSupabase(matchRows);
    await confirmImportBatch(a as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, { rejectedLwinRows: ["1"] });
    const { supabase: b, captured: capturedB } = captureDigestSupabase(matchRows);
    await confirmImportBatch(b as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, { rejectedLwinRows: ["2"] });

    expect(capturedA[0]).not.toBe(capturedB[0]);
  });
});

describe("confirmImportBatch — rejectedLwinRows behavior (item 2)", () => {
  it("rejects an out-of-bounds rejected-row index without ever calling create_import_batch", async () => {
    const rpc = makeRpc({
      match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }], error: null }),
      create_import_batch: () => ({ data: { batchId: BATCH_ID }, error: null }),
    });
    const supabase = { rpc, from: fakeImportBatchesTable([]) };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
      { rejectedLwinRows: ["2"] },
    );

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_rejected_lwin_row" } });
    expect(rpc).not.toHaveBeenCalledWith("create_import_batch", expect.anything());
  });

  it("persists a rejected row with the exact unmatched shape — no LWIN link, resolution pending", async () => {
    let createArgs:
      | { p_rows: Array<{ row_number: number; lwin_status: string; lwin_id: string | null; lwin_score: number | null; resolution: string }> }
      | undefined;
    const rows: FakeBatchRow[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }], error: null }),
        create_import_batch: (args) => {
          createArgs = args as typeof createArgs;
          rows.push({
            id: BATCH_ID,
            status: "created",
            session_id: null,
            chunk_index: null,
            content_sha256: (args as { p_content_sha256: string }).p_content_sha256,
            restaurant_id: RESTAURANT_ID,
            created_at: "2026-08-27T00:00:00.000Z",
          });
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
      { rejectedLwinRows: ["1"] },
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false });
    expect(createArgs?.p_rows[0]).toMatchObject({
      row_number: 1,
      lwin_status: "unmatched",
      lwin_id: null,
      lwin_score: null,
      resolution: "pending",
    });
    // The summary the caller sees must agree with what was persisted —
    // decision 5's "apply once, before BOTH" requirement.
    if (result.ok && !result.alreadyExists) {
      expect(result.summary.matchedRows).toBe(0);
      expect(result.summary.pendingResolutionRows).toBe(1);
    }
  });

  it("rejecting a row that never matched is a harmless no-op — the row persists exactly as it would have anyway", async () => {
    let createArgs: { p_rows: Array<{ row_number: number; lwin_status: string; resolution: string }> } | undefined;
    const rows: FakeBatchRow[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
        create_import_batch: (args) => {
          createArgs = args as typeof createArgs;
          rows.push({
            id: BATCH_ID,
            status: "created",
            session_id: null,
            chunk_index: null,
            content_sha256: (args as { p_content_sha256: string }).p_content_sha256,
            restaurant_id: RESTAURANT_ID,
            created_at: "2026-08-27T00:00:00.000Z",
          });
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
      { rejectedLwinRows: ["1"] },
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false });
    expect(createArgs?.p_rows[0]).toMatchObject({ row_number: 1, lwin_status: "unmatched", resolution: "pending" });
  });
});
