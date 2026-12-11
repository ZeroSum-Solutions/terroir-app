// approvedLwinRows behaviour, the fail-open re-score exploit and the v3/v4
// digest namespaces.
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { confirmImportBatch } from "./batch-service";
import { fakeImportBatchesTable, makeRpc } from "./batch-service.fakes";
import { RESTAURANT_ID, USER_ID, BATCH_ID, csv } from "./batch-service.helpers";

// BLOCK 2 (Sol audit round 3, finding 2) — end-to-end through
// confirmImportBatch: confirm ALWAYS re-derives the match itself
// (match_lwin_bulk here), and approvedLwinRows can only ever cause LESS to
// be persisted than that re-match alone would — never more, never
// different. This is the property that matters most: a client claiming an
// approval for a lwin_id the server's own re-match does NOT independently
// agree with can never get it written.
describe("confirmImportBatch — approvedLwinRows behavior (BLOCK 2)", () => {
  it("rejects an out-of-bounds approved-row index without ever calling create_import_batch", async () => {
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
      { approvedLwinRows: { "2": "LWIN001" } },
    );

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_approved_lwin_row" } });
    expect(rpc).not.toHaveBeenCalledWith("create_import_batch", expect.anything());
  });

  it("rejects a non-string/empty approved lwin_id value", async () => {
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
      { approvedLwinRows: { "1": "" } },
    );

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_approved_lwin_row" } });
    expect(rpc).not.toHaveBeenCalledWith("create_import_batch", expect.anything());
  });

  it("persists the match normally when the approved id AGREES with the server's own re-match", async () => {
    let createArgs:
      | { p_rows: Array<{ row_number: number; lwin_status: string; lwin_id: string | null; resolution: string }> }
      | undefined;
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }], error: null }),
        create_import_batch: (args) => {
          createArgs = args as typeof createArgs;
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([]),
    };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
      { approvedLwinRows: { "1": "LWIN001" } },
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false });
    expect(createArgs?.p_rows[0]).toMatchObject({ row_number: 1, lwin_status: "matched", lwin_id: "LWIN001" });
  });

  // The core fail-safe: the server's own match_lwin_bulk mock returns a
  // DIFFERENT lwin_id than what the operator approved — simulating
  // match_lwin's non-deterministic catalogue tie-break resolving
  // differently between preview and confirm. The disagreeing match must
  // NEVER be persisted.
  it("vetoes the row (no LWIN link, pending resolution) when the server's own re-match DISAGREES with the approved id, even though the re-match is itself a real, scoring-fine match", async () => {
    let createArgs:
      | {
          p_rows: Array<{
            row_number: number;
            lwin_status: string;
            lwin_id: string | null;
            lwin_score: number | null;
            resolution: string;
          }>;
        }
      | undefined;
    const supabase = {
      rpc: makeRpc({
        // The server's own from-scratch re-match resolves to LWIN_TIE_B —
        // a DIFFERENT catalogue row than the operator approved.
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: "LWIN_TIE_B", score: 0.9 }], error: null }),
        create_import_batch: (args) => {
          createArgs = args as typeof createArgs;
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([]),
    };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
      // The operator approved LWIN_TIE_A in preview — the tie's OTHER
      // equally-scoring candidate.
      { approvedLwinRows: { "1": "LWIN_TIE_A" } },
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false });
    expect(createArgs?.p_rows[0]).toMatchObject({
      row_number: 1,
      lwin_status: "unmatched",
      lwin_id: null,
      lwin_score: null,
      resolution: "pending",
    });
    // The summary the caller sees must agree with what was persisted.
    if (result.ok && !result.alreadyExists) {
      expect(result.summary.matchedRows).toBe(0);
      expect(result.summary.pendingResolutionRows).toBe(1);
    }
  });

  it("a row is persisted exactly as the server's own re-match decided when approvedLwinRows is OMITTED ENTIRELY (the key itself absent, not just empty) — never trusts the client for anything it didn't send, and there is no visibility signal here to fail closed WITH", async () => {
    let createArgs: { p_rows: Array<{ row_number: number; lwin_status: string; lwin_id: string | null }> } | undefined;
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }], error: null }),
        create_import_batch: (args) => {
          createArgs = args as typeof createArgs;
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([]),
    };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
      // approvedLwinRows key omitted entirely — a bare API caller with no
      // preview UI to show anything through, never the real ImportClient
      // (which always sends this field, even as `{}` — see the next
      // describe block below).
      {},
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false });
    expect(createArgs?.p_rows[0]).toMatchObject({ row_number: 1, lwin_status: "matched", lwin_id: "LWIN001" });
  });
});

// BLOCK 1 (round 5 fix) — the actual exploit this round closes: a row that
// was sub-threshold or unmatched at PREVIEW (so it was never in the
// operator's approved-linking set) can legitimately re-score >=
// LWIN_APPLY_MIN_SCORE by the time confirm re-derives it from scratch — a
// catalogue update between preview and confirm, or match_lwin's own
// non-deterministic tie-break landing on a candidate this time. Before this
// round, confirmImportBatch had NO WAY to distinguish "the client sent
// nothing about this row because it never showed it as linking" from "the
// client sent nothing because it's an old client that doesn't do this at
// all" — both looked identical (no entry in approvedLwinRows), and both
// were treated permissively. The real client (import-client.tsx) now
// always sends approvedLwinRows, even as `{}`, whenever it has shown a
// preview at all — so its PRESENCE alone is now the "the operator saw the
// full linking picture" signal, and any row absent from it fails closed.
describe("confirmImportBatch — the fail-open re-score exploit is closed (BLOCK 1, round 5 fix)", () => {
  it("does NOT stamp a row that re-scores >= LWIN_APPLY_MIN_SCORE at confirm when approvedLwinRows was sent as `{}` (full picture, nothing approved) — the exact re-score exploit this round closes", async () => {
    let createArgs:
      | {
          p_rows: Array<{
            row_number: number;
            lwin_status: string;
            lwin_id: string | null;
            lwin_score: number | null;
            resolution: string;
          }>;
        }
      | undefined;
    const supabase = {
      rpc: makeRpc({
        // The row was unmatched or below-threshold at PREVIEW (never in
        // approvedLwinRows to begin with) but the server's own from-scratch
        // re-match at CONFIRM now finds a real, high-scoring match.
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }], error: null }),
        create_import_batch: (args) => {
          createArgs = args as typeof createArgs;
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([]),
    };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
      // Full-picture mode, explicitly zero approvals — exactly what
      // ImportClient sends for a file whose preview showed no linking
      // matches at all.
      { approvedLwinRows: {} },
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false });
    expect(createArgs?.p_rows[0]).toMatchObject({
      row_number: 1,
      lwin_status: "unmatched",
      lwin_id: null,
      lwin_score: null,
      resolution: "pending",
    });
    if (result.ok && !result.alreadyExists) {
      expect(result.summary.matchedRows).toBe(0);
      expect(result.summary.pendingResolutionRows).toBe(1);
    }
  });

  it("does NOT stamp a SECOND row that re-scores above threshold, even while a FIRST row's approved (and still-agreeing) link is preserved — the veto is per-row, not all-or-nothing", async () => {
    let createArgs:
      | { p_rows: Array<{ row_number: number; lwin_status: string; lwin_id: string | null }> }
      | undefined;
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({
          data: [
            { idx: 0, lwin_id: "LWIN001", score: 0.9 },
            { idx: 1, lwin_id: "LWIN002", score: 0.9 },
          ],
          error: null,
        }),
        create_import_batch: (args) => {
          createArgs = args as typeof createArgs;
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([]),
    };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\nDomaine B,Cuvee 2,2019,3,19.00\n"),
      // Row 1 was approved at preview; row 2 was not (unmatched or
      // below-threshold there) but now re-scores 0.9.
      { approvedLwinRows: { "1": "LWIN001" } },
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false });
    expect(createArgs?.p_rows[0]).toMatchObject({ row_number: 1, lwin_status: "matched", lwin_id: "LWIN001" });
    expect(createArgs?.p_rows[1]).toMatchObject({ row_number: 2, lwin_status: "unmatched", lwin_id: null });
  });
});

// BLOCK 2 — content_sha256 v3 namespace (approvedLwinRows-bearing).
// Mirrors the "content_sha256 digest — rejectedLwinRows (item 2, new v2
// namespace)" describe block above exactly, one namespace version up.
describe("content_sha256 digest — approvedLwinRows (BLOCK 2, new v3 namespace)", () => {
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

  it("an approved-match set alone produces a NEW overrides-v3 digest, distinct from the bare digest", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const { supabase, captured } = captureDigestSupabase([{ idx: 0, lwin_id: "LWIN001", score: 0.9 }]);

    await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      approvedLwinRows: { "1": "LWIN001" },
    });

    expect(captured[0]).not.toBe(fileHex);
    expect(captured[0]).toMatch(/^overrides-v3:[0-9a-f]{64}:[0-9a-f]{64}$/);
    expect(captured[0].endsWith(`:${fileHex}`)).toBe(true);
  });

  it("an approved-match set alongside rejections also uses v3, distinct from a rejections-only v2 digest of the same rejections", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const matchRows = [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }];
    const { supabase: v2Supabase, captured: v2Captured } = captureDigestSupabase(matchRows);
    await confirmImportBatch(v2Supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rejectedLwinRows: ["1"],
    });

    const { supabase: v3Supabase, captured: v3Captured } = captureDigestSupabase(matchRows);
    await confirmImportBatch(v3Supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rejectedLwinRows: ["1"],
      approvedLwinRows: { "1": "LWIN001" },
    });

    expect(v2Captured[0]).toMatch(/^overrides-v2:/);
    expect(v3Captured[0]).toMatch(/^overrides-v3:/);
    expect(v3Captured[0]).not.toBe(v2Captured[0]);
  });

  it("a confirm with neither overrides, rejections, nor an approved-match set still hashes to the bare fileDigestHex — v3 never applies when nothing new is present (backward compat, mirrors the item-2 regression gate)", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const { supabase, captured } = captureDigestSupabase([{ idx: 0, lwin_id: null, score: null }]);

    await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {});

    expect(captured[0]).toBe(fileHex);
  });

  it("a different approved-match set hashes differently — not treated as a duplicate of the first", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const matchRows = [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }];
    const { supabase: a, captured: capturedA } = captureDigestSupabase(matchRows);
    await confirmImportBatch(a as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      approvedLwinRows: { "1": "LWIN001" },
    });
    const { supabase: b, captured: capturedB } = captureDigestSupabase(matchRows);
    await confirmImportBatch(b as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      approvedLwinRows: { "1": "LWIN002" },
    });

    expect(capturedA[0]).not.toBe(capturedB[0]);
  });
});

// BLOCK 1 (round 5 fix) — the NEW v4 namespace: approvedLwinRows PRESENT
// but empty (or every entry malformed, which checkApprovedLwinRows would
// already have rejected the whole confirm for — this is really just the
// `{}` case in practice). A state the pre-fix client could never produce
// (buildApprovedLwinRows only ever sent this field when non-empty), so
// nothing here changes v1/v2/v3's own byte-for-byte output for any input
// that could already occur — see canonicalizeConfirmExtrasV3's own
// unchanged tests above, still passing unmodified.
describe("content_sha256 digest — approvedLwinRows present but EMPTY (BLOCK 1, round 5 fix, new v4 namespace)", () => {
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

  it("approvedLwinRows sent as `{}` produces a NEW overrides-v4 digest, distinct from the bare digest AND from omitting the field entirely", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");

    const { supabase: bareSupabase, captured: bareCaptured } = captureDigestSupabase([{ idx: 0, lwin_id: null, score: null }]);
    await confirmImportBatch(bareSupabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {});

    const { supabase: emptySupabase, captured: emptyCaptured } = captureDigestSupabase([{ idx: 0, lwin_id: null, score: null }]);
    await confirmImportBatch(emptySupabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      approvedLwinRows: {},
    });

    // Omitting the field entirely still hashes to the bare fileDigestHex,
    // byte-for-byte unchanged.
    expect(bareCaptured[0]).toBe(fileHex);
    // Sending it as `{}` mints a NEW, distinct v4 digest — this is the fix
    // for the exact collision that would otherwise let a full-picture
    // "nothing approved" confirm resolve, via dedup, to an old-style
    // permissive-veto batch of the same file and never run its own veto.
    expect(emptyCaptured[0]).not.toBe(fileHex);
    expect(emptyCaptured[0]).toMatch(/^overrides-v4:[0-9a-f]{64}:[0-9a-f]{64}$/);
    expect(emptyCaptured[0].endsWith(`:${fileHex}`)).toBe(true);
    expect(emptyCaptured[0]).not.toBe(bareCaptured[0]);
  });

  it("approvedLwinRows sent as `{}` alongside overrides/rejections also uses v4, distinct from the v2 digest of the same overrides/rejections alone", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const matchRows = [{ idx: 0, lwin_id: null, score: null }];

    const { supabase: v2Supabase, captured: v2Captured } = captureDigestSupabase(matchRows);
    await confirmImportBatch(v2Supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rejectedLwinRows: ["1"],
    });

    const { supabase: v4Supabase, captured: v4Captured } = captureDigestSupabase(matchRows);
    await confirmImportBatch(v4Supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rejectedLwinRows: ["1"],
      approvedLwinRows: {},
    });

    expect(v2Captured[0]).toMatch(/^overrides-v2:/);
    expect(v4Captured[0]).toMatch(/^overrides-v4:/);
    expect(v4Captured[0]).not.toBe(v2Captured[0]);
  });

  it("a NON-EMPTY approvedLwinRows set still mints v3, unaffected by the new v4 tier", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const { supabase, captured } = captureDigestSupabase([{ idx: 0, lwin_id: "LWIN001", score: 0.9 }]);

    await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      approvedLwinRows: { "1": "LWIN001" },
    });

    expect(captured[0]).toMatch(/^overrides-v3:/);
  });
});
