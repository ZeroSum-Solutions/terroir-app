// confirmImportBatch — the main confirm describe.
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalizeApprovedLwinRows,
  canonicalizeConfirmExtrasV3,
  confirmImportBatch,
} from "./batch-service";
import { fakeImportBatchesTable, makeRpc, type FakeBatchRow } from "./batch-service.fakes";
import { RESTAURANT_ID, USER_ID, BATCH_ID, csv } from "./batch-service.helpers";

describe("confirmImportBatch", () => {
  it("persists the batch via ONE create_import_batch RPC call (C09: batch+rows insert is now one atomic function call, not two client statements)", async () => {
    let createArgs: { p_rows: unknown[]; p_content_sha256: string } | undefined;
    // Sol round-3 audit finding 2's post-write check reads the
    // just-created batch back by id — the fake row list here mirrors
    // that INSERT so the read-back finds it, matching real DB behavior.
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
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false, batchId: BATCH_ID, totalRows: 1 });
    expect(createArgs?.p_rows).toHaveLength(1);
    expect(createArgs?.p_rows[0]).toMatchObject({ row_number: 1, row_state: "valid" });
    // §2.2: hashed over the raw bytes, server-side — a real sha256 hex
    // digest, not empty/undefined.
    expect(createArgs?.p_content_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  // Sol audit (2026-08-27) finding 5: producer-less rows must reach the
  // create_import_batch RPC payload with producer as EMPTY STRING, never
  // JSON null — apply (0108) inserts raw->>'producer' straight into
  // wines.producer, which is NOT NULL (0002), so a null here would fail
  // every such row at apply time.
  it("sends producer as empty string (never null) in the RPC payload for a producer-less file", async () => {
    let createArgs: { p_rows: Array<{ raw: Record<string, unknown>; row_state: string }> } | undefined;
    const rows: FakeBatchRow[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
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
      Buffer.from("wine name,quantity,cost price\nA.F. Gros Richebourg Grand Cru,3,$678.00\n"),
      // SD-41: this file is the real Binwise/BevSpot/CellarTracker shape —
      // no producer column at all — so confirm now requires the operator to
      // have acknowledged it. What the import PRODUCES is unchanged (the
      // assertions below are the pre-guard ones, verbatim); only the
      // acknowledgement is new. See producer-acknowledgement.ts.
      { acknowledgedMissingProducerRows: 1 },
    );

    expect(result).toMatchObject({ ok: true, totalRows: 1 });
    expect(createArgs?.p_rows[0]?.row_state).toBe("valid");
    expect(createArgs?.p_rows[0]?.raw.producer).toBe("");
    expect(createArgs?.p_rows[0]?.raw.name).toBe("A.F. Gros Richebourg Grand Cru");
    expect(createArgs?.p_rows[0]?.raw.unit_cost).toBe("678.00");
  });

  // SD-41 — the root-cause guard. A CSV import wrote 1,277 wines with a
  // blank producer and the producer buried in `name`; identity resolution is
  // producer-first, so none of them reached the spine, and 321 of them are
  // still unrepaired in production. The preview counted and warned, but
  // nothing had to act on the warning. These two tests pin the gate itself:
  // ZERO rows are written for an unacknowledged producer-less file, and the
  // check lives on the SERVER, so a regressed preview panel cannot reopen it.
  it("REFUSES a producer-less file when the confirm carries no acknowledgement, writing nothing", async () => {
    const rows: FakeBatchRow[] = [];
    const create = vi.fn(() => ({ data: { batchId: BATCH_ID }, error: null }));
    const supabase = {
      rpc: makeRpc({ match_lwin_bulk: () => ({ data: [], error: null }), create_import_batch: create }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      Buffer.from("wine name,quantity,cost price\nA.F. Gros Richebourg Grand Cru,3,$678.00\n"),
    );

    expect(result).toMatchObject({ ok: false, error: { code: "missing_producer_unacknowledged" } });
    expect(create).not.toHaveBeenCalled();
  });

  it("needs no acknowledgement at all when every row carries a producer", async () => {
    const rows: FakeBatchRow[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: (args) => {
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
    );

    expect(result).toMatchObject({ ok: true, alreadyExists: false, totalRows: 1 });
  });

  it("propagates a create_import_batch failure as-is (C09: the function's own implicit transaction is the only rollback needed — no separate client-side cleanup step exists anymore)", async () => {
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: () => ({ data: null, error: { code: "23514", message: "check violation" } }),
      }),
      from: fakeImportBatchesTable([]),
    };

    await expect(
      confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", csv("Domaine A,Cuvee 1,2020,6,24.50\n")),
    ).rejects.toThrow();
  });

  // Sol round-2 audit (2026-08-27) finding 2 added a PROACTIVE underlying-file
  // check before this RPC call ever runs (see the dedicated describe
  // block below) — so the only way to still reach this exception-handler
  // fallback is a genuine TOCTOU race: the pre-check finds nothing (rows
  // starts empty), then a concurrent request's insert becomes visible
  // between that check and this RPC call, which the mock models by
  // pushing the now-conflicting row only once create_import_batch itself
  // "fails" with 23505.
  it("looks up and returns the pre-existing batch as a resume pointer on a 23505 content_sha256 conflict from a genuine insert race (P3 §2.2)", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const bareHash = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: () => {
          rows.push({
            id: BATCH_ID,
            status: "completed",
            session_id: "session-x",
            chunk_index: null,
            content_sha256: bareHash,
            restaurant_id: RESTAURANT_ID,
            created_at: "2026-08-27T00:00:00.000Z",
          });
          return {
            data: null,
            error: { code: "23505", message: 'duplicate key value violates unique constraint "import_batches_content_sha256_idx"' },
          };
        },
        count_import_batch_rows: () => ({
          data: [{ total: 5, applied: 5, excluded: 0, pending: 0, eligible_not_applied: 0 }],
          error: null,
        }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    // sessionId is the EXISTING batch's own session — a chunked-upload
    // caller compares this against the session it's uploading into, so a
    // duplicate that belongs to a DIFFERENT session is never silently
    // adopted (see session-step.tsx's confirmChunkedSession).
    expect(result).toMatchObject({ ok: true, alreadyExists: true, batchId: BATCH_ID, status: "completed", sessionId: "session-x" });
  });

  // Round-7 audit finding 1: the 23505 fallback used to hand back its own
  // exact-hash match directly, silently ignoring any OTHER live batch for
  // the same underlying file (e.g. an orphan left by an earlier
  // revert-failure). It now routes through the SAME reconciliation logic
  // the pre-check uses — this pins that an orphan sitting alongside the
  // batch the 23505 actually collided with gets swept up and reverted too,
  // not left behind for a future resume to stumble onto.
  // Round-10 audit (BLOCK 1's architectural fix): reconciliation no longer
  // auto-resolves a multi-candidate race by picking one and reverting the
  // rest — it never calls revertImportBatch at all. Two live candidates for
  // the same underlying file is now always a non-retryable conflict.
  it("routes the 23505 fallback through reconciliation — a second live candidate for the same underlying file is a conflict, never auto-resolved", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const bareHash = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [];
    const supabase = {
      // revert_import_batch is deliberately absent — reconciliation must
      // never call it; doing so would throw "unexpected rpc" and fail this
      // test.
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: () => {
          // Simulates a genuine TOCTOU race landing exactly between the
          // pre-check (which found nothing) and this insert: BOTH an
          // unrelated pre-existing orphan (a different content_sha256
          // FORMAT for the same underlying file) and the batch that
          // actually collided via the exact-hash unique index become
          // visible at this exact instant.
          rows.push({
            id: "orphan",
            status: "created",
            session_id: null,
            chunk_index: null,
            content_sha256: `overrides-v1:${"e".repeat(64)}:${bareHash}`,
            restaurant_id: RESTAURANT_ID,
            created_at: "2020-01-01T00:00:00.000Z",
          });
          rows.push({
            id: "matched-batch",
            status: "applying",
            session_id: null,
            chunk_index: null,
            content_sha256: bareHash,
            restaurant_id: RESTAURANT_ID,
            created_at: "2021-01-01T00:00:00.000Z",
          });
          return {
            data: null,
            error: { code: "23505", message: 'duplicate key value violates unique constraint "import_batches_content_sha256_idx"' },
          };
        },
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
  });

  // Round-28 audit, BLOCK 1 — the pre-check's underlying-file lookup
  // (reconcileLiveBatchesForFile) matches ACROSS every content_sha256
  // namespace on purpose, to detect siblings/races — but it used to be
  // handed straight to toAlreadyExistsResult with no check that the
  // candidate it found was confirmed under the SAME approval state as this
  // request. Approvals/rejections/overrides all participate in
  // content_sha256, so a live batch minted under a DIFFERENT approval state
  // is a DIFFERENT import (see confirmImportBatch's own digest-construction
  // comment) — resuming it would let a batch whose persisted rows carry a
  // high-confidence LWIN link survive into THIS confirm's response even
  // though this operator's own preview rejected it or never approved it.
  // Uses a REAL, populated fake batch table (not an empty one) — the hole
  // is specifically about a live sibling existing with disagreeing content,
  // never reachable against an empty table.
  describe("pre-check resume pointer requires an EXACT content_sha256 match (round-28 audit, BLOCK 1)", () => {
    it("does NOT resume a live sibling batch minted under a DIFFERENT approval state — a confirm sending `{}` cannot inherit a prior high-confidence LWIN stamp", async () => {
      const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
      const fileHex = createHash("sha256").update(file).digest("hex");
      // A live batch already exists for this exact underlying file,
      // confirmed earlier with approvedLwinRows = { "1": "LWIN001" } (a
      // real overrides-v3 digest — the approval-bearing namespace). Its
      // persisted row_number=1 was stamped with LWIN001 under THAT
      // approval state.
      const staleApprovalDigest = `overrides-v3:${"a".repeat(64)}:${fileHex}`;
      const rows: FakeBatchRow[] = [
        {
          id: "stale-approved-batch",
          status: "completed",
          session_id: null,
          chunk_index: null,
          content_sha256: staleApprovalDigest,
          restaurant_id: RESTAURANT_ID,
          created_at: "2026-08-01T00:00:00.000Z",
        },
      ];
      const supabase = {
        // create_import_batch and count_import_batch_rows are deliberately
        // absent — if this confirm ever reaches either (i.e. resumes the
        // stale batch, or creates a new one), makeRpc throws "unexpected
        // rpc" and fails this test outright.
        rpc: makeRpc({
          // The row still re-matches LWIN001 at high confidence on THIS
          // confirm's own from-scratch re-derivation — proving a real
          // matched candidate exists is what makes this exploit worth
          // testing: the veto (applyLwinApprovalVeto) would already
          // refuse to WRITE it if this confirm proceeded, but that
          // protection is moot if the pre-check hands back the OLD
          // batch's id as a resume pointer before ever reaching it.
          match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }], error: null }),
        }),
        from: fakeImportBatchesTable(rows),
      };

      // This operator's OWN preview showed zero linking matches (or
      // rejected/disagreed with LWIN001) — sent as the full-picture `{}`.
      const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
        approvedLwinRows: {},
      });

      // Never an alreadyExists pointer at the stale batch — that would let
      // the caller "resume" (apply) rows stamped under approvals this
      // operator never gave.
      expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
      if (!result.ok) {
        expect(result.error.message).not.toContain("stale-approved-batch");
      }
      // No new batch was created, and the stale batch was never touched —
      // reused, or otherwise — by this confirm attempt.
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: "stale-approved-batch", content_sha256: staleApprovalDigest });
    });

    it("STILL resumes normally when the digest EXACTLY matches — a genuine same-request retry (identical approvals) is unaffected", async () => {
      const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
      const fileHex = createHash("sha256").update(file).digest("hex");
      // The SAME v3 digest this exact request will independently mint
      // below (approvedLwinRows: { "1": "LWIN001" }, no overrides/
      // rejections) — computed via the same canonicalization the
      // production code uses, so this is a REAL byte-identical retry, not
      // a hand-picked placeholder.
      const combined = canonicalizeConfirmExtrasV3(null, null, canonicalizeApprovedLwinRows({ "1": "LWIN001" }));
      const matchingDigest = `overrides-v3:${createHash("sha256").update(combined).digest("hex")}:${fileHex}`;
      const rows: FakeBatchRow[] = [
        {
          id: "existing-batch",
          status: "completed",
          session_id: null,
          chunk_index: null,
          content_sha256: matchingDigest,
          restaurant_id: RESTAURANT_ID,
          created_at: "2026-08-01T00:00:00.000Z",
        },
      ];
      const supabase = {
        rpc: makeRpc({
          match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: "LWIN001", score: 0.9 }], error: null }),
          count_import_batch_rows: () => ({
            data: [{ total: 1, applied: 1, excluded: 0, pending: 0, eligible_not_applied: 0 }],
            error: null,
          }),
        }),
        from: fakeImportBatchesTable(rows),
      };

      const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
        approvedLwinRows: { "1": "LWIN001" },
      });

      expect(result).toMatchObject({ ok: true, alreadyExists: true, batchId: "existing-batch" });
    });
  });

  it("rejects an empty CSV without ever calling create_import_batch", async () => {
    const rpc = vi.fn();
    const supabase = { rpc, from: vi.fn() };
    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "empty.csv", csv(""));
    expect(result).toMatchObject({ ok: false, error: { code: "empty_file" } });
    expect(rpc).not.toHaveBeenCalled();
  });

  // Inline row-fix overrides — let an operator fix a rejected row inline
  // instead of "fix the errors above and re-upload".
  describe("rowOverrides", () => {
    it("applies an override before validation, flipping an error row to valid", async () => {
      let createArgs: { p_rows: Array<{ row_number: number; row_state: string; raw: Record<string, unknown> }> } | undefined;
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

      // Fractional quantity 0.9 is STRICTLY rejected by the validator —
      // the inline fix here overrides it to a whole number, never adds
      // partial-bottle logic.
      const result = await confirmImportBatch(
        supabase as never,
        RESTAURANT_ID,
        USER_ID,
        "cellar.csv",
        csv("Domaine A,Cuvee 1,2020,0.9,24.50\n"),
        { rowOverrides: { "1": { quantity: "6" } } },
      );

      expect(result).toMatchObject({ ok: true, alreadyExists: false, totalRows: 1 });
      expect(createArgs?.p_rows[0]).toMatchObject({ row_number: 1, row_state: "valid" });
      expect(createArgs?.p_rows[0]?.raw.quantity).toBe("6");
    });

    it("leaves a still-invalid override as an error row with the normal per-row reason, never a whole-batch rejection", async () => {
      let createArgs: {
        p_rows: Array<{ row_number: number; row_state: string; validation_errors: Array<{ field: string }> }>;
      } | undefined;
      const rows: FakeBatchRow[] = [];
      const supabase = {
        rpc: makeRpc({
          match_lwin_bulk: () => ({ data: [], error: null }),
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

      // The override itself is still fractional — server-side validation
      // stays the authority and rejects it exactly as it would any other
      // fractional quantity, never silently accepting a client's claim.
      const result = await confirmImportBatch(
        supabase as never,
        RESTAURANT_ID,
        USER_ID,
        "cellar.csv",
        csv("Domaine A,Cuvee 1,2020,0.9,24.50\n"),
        { rowOverrides: { "1": { quantity: "0.9" } } },
      );

      expect(result).toMatchObject({ ok: true, alreadyExists: false, totalRows: 1 });
      expect(createArgs?.p_rows[0]?.row_state).toBe("error");
      expect(createArgs?.p_rows[0]?.validation_errors.some((e) => e.field === "quantity")).toBe(true);
    });

    it("rejects an out-of-bounds row override index without calling create_import_batch", async () => {
      const rpc = makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
        create_import_batch: () => ({ data: { batchId: BATCH_ID }, error: null }),
      });
      const supabase = { rpc };

      const result = await confirmImportBatch(
        supabase as never,
        RESTAURANT_ID,
        USER_ID,
        "cellar.csv",
        csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
        { rowOverrides: { "2": { quantity: "6" } } },
      );

      expect(result).toMatchObject({ ok: false, error: { code: "invalid_row_override" } });
      expect(rpc).not.toHaveBeenCalledWith("create_import_batch", expect.anything());
    });

    it("folds overrides into content_sha256 so the same file + different overrides hash differently", async () => {
      const captured: string[] = [];
      const supabase = {
        rpc: makeRpc({
          match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
          create_import_batch: (args) => {
            captured.push((args as { p_content_sha256: string }).p_content_sha256);
            return { data: { batchId: BATCH_ID }, error: null };
          },
        }),
        // Sol round-2 audit finding 2's pre-check would otherwise resume
        // the FIRST (bare-hash) call's own batch on the second/third
        // (overrides-bearing) calls below — this test is specifically
        // about the DIGEST each call computes, so `rows` stays empty
        // throughout (create_import_batch here never records what it
        // "created", unlike the dedicated finding-2 describe block).
        from: fakeImportBatchesTable([]),
      };
      const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
      const bareHash = createHash("sha256").update(file).digest("hex");

      await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);
      await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
        rowOverrides: { "1": { quantity: "12" } },
      });
      await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
        rowOverrides: { "1": { quantity: "18" } },
      });

      // No overrides -> unchanged bare-file digest, so every batch
      // confirmed before this feature existed still resolves.
      expect(captured[0]).toBe(bareHash);
      // Overrides present -> different from the bare hash and from each
      // OTHER override set (same file, different overrides = distinct
      // batch).
      expect(captured[1]).not.toBe(bareHash);
      expect(captured[2]).not.toBe(bareHash);
      expect(captured[1]).not.toBe(captured[2]);
      expect(new Set(captured).size).toBe(3);
    });

    // Sol audit (2026-08-27) finding 2: an earlier version hashed
    // SHA256(fileBuffer || tag || overridesJson) — one hash over a
    // concatenation, which a crafted bare file's bytes could be made to
    // equal, colliding with a real overridden batch's digest. The fix
    // hashes the file and the canonical overrides JSON SEPARATELY and
    // joins them with a namespaced, colon-bearing prefix that no bare hex
    // digest can ever equal — this pins the resulting FORMAT, not just
    // digest inequality (already covered by the test above).
    it("formats an overrides-bearing digest so it can never equal ANY bare-file digest, by construction", async () => {
      const captured: string[] = [];
      const supabase = {
        rpc: makeRpc({
          match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
          create_import_batch: (args) => {
            captured.push((args as { p_content_sha256: string }).p_content_sha256);
            return { data: { batchId: BATCH_ID }, error: null };
          },
        }),
        from: fakeImportBatchesTable([]),
      };
      const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");

      await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
        rowOverrides: { "1": { quantity: "12" } },
      });

      const overridesDigest = captured[0];
      // A bare (no-overrides) digest is ALWAYS exactly 64 lowercase hex
      // characters — this format can never match that shape, so no bare
      // file's bytes, however crafted, can ever produce the same digest
      // as an overridden batch's.
      expect(overridesDigest).toMatch(/^overrides-v1:[0-9a-f]{64}:[0-9a-f]{64}$/);
      expect(/^[0-9a-f]{64}$/.test(overridesDigest)).toBe(false);
      // The trailing 64 hex chars are exactly the bare file's own digest
      // — a human/tool can still recover "which file" from the string.
      const fileHex = createHash("sha256").update(file).digest("hex");
      expect(overridesDigest.endsWith(`:${fileHex}`)).toBe(true);
    });

    it("hashes identically for the same overrides regardless of client-side key order (resume still works)", async () => {
      const captured: string[] = [];
      const supabase = {
        rpc: makeRpc({
          match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }, { idx: 1, lwin_id: null, score: null }], error: null }),
          create_import_batch: (args) => {
            captured.push((args as { p_content_sha256: string }).p_content_sha256);
            return { data: { batchId: BATCH_ID }, error: null };
          },
        }),
        // Both calls below share the same file + same overrides, so their
        // digests SHOULD be identical (that's what this test pins) — a
        // pre-check "resume" on the second call would never call
        // create_import_batch at all and this test wouldn't notice, so
        // `rows` stays empty to force both calls through the RPC path.
        from: fakeImportBatchesTable([]),
      };
      const file = csv("Domaine A,Cuvee 1,2020,6,24.50\nDomaine B,Cuvee 2,2019,3,18.00\n");

      await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
        rowOverrides: { "1": { quantity: "6", unit_cost: "25.00" }, "2": { name: "Cuvee 2 Fixed" } },
      });
      await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
        // Same override content, different key/field order both at the
        // row level and the field level.
        rowOverrides: { "2": { name: "Cuvee 2 Fixed" }, "1": { unit_cost: "25.00", quantity: "6" } },
      });

      expect(captured[0]).toBe(captured[1]);
    });
  });
});
