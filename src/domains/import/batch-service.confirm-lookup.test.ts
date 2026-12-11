// confirmImportBatch — lookup failure, saturation and session-chunk paths.
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalizeRowOverrides, confirmImportBatch } from "./batch-service";
import { fakeImportBatchesTable, makeRpc, type FakeBatchRow } from "./batch-service.fakes";
import { RESTAURANT_ID, USER_ID, BATCH_ID, csv } from "./batch-service.helpers";

// Sol round-3 audit (2026-08-27) finding 4: findLiveBatchByUnderlyingFile
// used to be `.maybeSingle()`, which THROWS (not "no match") when more
// than one row satisfies the filter — the old code discarded that error
// and silently fell through to creating a THIRD live variant. It's now a
// deterministic ordered LIST read: a lookup error fails the confirm
// closed (never proceeds to create), and two-or-more live variants are a
// non-retryable conflict (round-10 audit: never auto-resolved against the
// oldest one, and never reverts anything — see the "reconciliation is
// non-destructive" describe above).
describe("confirmImportBatch — underlying-file lookup failure semantics (Sol round-3 audit finding 4)", () => {
  it("fails CLOSED with a retryable error when the underlying-file lookup itself errors — never creates a batch", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const createCalls: unknown[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: (args) => {
          createCalls.push(args);
          return { data: { batchId: BATCH_ID }, error: null };
        },
      }),
      from: fakeImportBatchesTable([], { injectError: { code: "XX000", message: "connection reset by peer" } }),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_check_failed" } });
    expect(createCalls).toHaveLength(0);
  });

  it("returns a non-retryable multiple_live_batches conflict, never creating a third, when TWO already exist for the same underlying file", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "variant-newer",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v1:${"b".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2025-06-01T00:00:00.000Z",
      },
      {
        id: "variant-older",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2024-01-01T00:00:00.000Z",
      },
    ];
    const createCalls: unknown[] = [];
    const supabase = {
      // create_import_batch and revert_import_batch are deliberately
      // absent — a conflict must never reach either.
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "12" } },
    });

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
    expect(createCalls).toHaveLength(0);
  });

  // Sol audit round 3, WARN 6: the conflict test above only ever exercised
  // an overrides-v1 sibling — findLiveBatchesByUnderlyingFile's own `.or()`
  // LIKE pattern and isWellFormedDigestForFile's regex are both meant to
  // recognize ANY namespace version, not just "1" (see OVERRIDES_DIGEST_STEM's
  // own comment), but nothing here actually proved a v2/v3 sibling is
  // still found as a live conflict — a regression that hardcoded "1"
  // again would silently create a genuine duplicate batch instead of
  // reporting multiple_live_batches, and nothing here would catch it.
  it("also recognizes a v2 (rejections-bearing) sibling for the SAME underlying file as a live conflict", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "variant-v2",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v2:${"e".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2025-06-01T00:00:00.000Z",
      },
      {
        id: "variant-bare",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2024-01-01T00:00:00.000Z",
      },
    ];
    const createCalls: unknown[] = [];
    const supabase = {
      rpc: makeRpc({ match_lwin_bulk: () => ({ data: [], error: null }) }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "12" } },
    });

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
    expect(createCalls).toHaveLength(0);
  });

  // WARN (Sol audit round 3, WARN 6, extended round 5): the same gap for
  // v3 (approved-match-bearing, BLOCK 2) and v4 (approved-match-bearing but
  // empty, BLOCK 1 round 5) — production readers already generalize over
  // ANY version digit (isWellFormedDigestForFile / findLiveBatchesByUnderlyingFile's
  // own `.or() ... .like.` pattern), but nothing exercised v3/v4 sibling
  // recognition specifically until now.
  it("also recognizes a v3 (approved-match-bearing, BLOCK 2) sibling for the SAME underlying file as a live conflict", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "variant-v3",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v3:${"f".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2025-06-01T00:00:00.000Z",
      },
      {
        id: "variant-bare",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2024-01-01T00:00:00.000Z",
      },
    ];
    const createCalls: unknown[] = [];
    const supabase = {
      rpc: makeRpc({ match_lwin_bulk: () => ({ data: [], error: null }) }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "12" } },
    });

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
    expect(createCalls).toHaveLength(0);
  });

  it("also recognizes a v4 (approved-match-bearing but empty, BLOCK 1 round 5) sibling for the SAME underlying file as a live conflict", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "variant-v4",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v4:${"1".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2025-06-01T00:00:00.000Z",
      },
      {
        id: "variant-bare",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2024-01-01T00:00:00.000Z",
      },
    ];
    const createCalls: unknown[] = [];
    const supabase = {
      rpc: makeRpc({ match_lwin_bulk: () => ({ data: [], error: null }) }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "12" } },
    });

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
    expect(createCalls).toHaveLength(0);
  });

  // Sol round-3 audit finding 6: the LIKE pattern can also match a
  // malformed, multi-colon content_sha256 that merely CONTAINS the file's
  // digest as a trailing substring — never a real bare-file or
  // overrides-v1 digest. Candidates are re-checked against the exact
  // format before being treated as a match.
  it("never treats a malformed multi-colon content_sha256 as a match, even though it satisfies the LIKE pattern", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "malformed-batch",
        status: "created",
        session_id: null,
        chunk_index: null,
        // Three colon-separated segments, not two — satisfies
        // `content_sha256.like.overrides-v1:%:<fileHex>` (the `%` matches
        // "extra:garbage") but is not a real digest this codebase ever
        // writes.
        content_sha256: `overrides-v1:extra:garbage:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2024-01-01T00:00:00.000Z",
      },
    ];
    const createCalls: unknown[] = [];
    const rowsAfterCreate: FakeBatchRow[] = [...rows];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: (args) => {
          createCalls.push(args);
          rowsAfterCreate.push({
            id: BATCH_ID,
            status: "created",
            session_id: null,
            chunk_index: null,
            content_sha256: fileHex,
            restaurant_id: RESTAURANT_ID,
            created_at: "2026-08-27T00:00:00.000Z",
          });
          return { data: { batchId: BATCH_ID }, error: null };
        },
        count_import_batch_rows: () => ({
          data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
          error: null,
        }),
      }),
      from: fakeImportBatchesTable(rowsAfterCreate),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    // The malformed row is never treated as a rival — a fresh batch is
    // created normally.
    expect(result).toMatchObject({ ok: true, alreadyExists: false, batchId: BATCH_ID });
    expect(createCalls).toHaveLength(1);
  });

  // Round-4 audit finding 4: the old `.limit(2)` read the two OLDEST rows
  // matching the LIKE pattern BEFORE the exact-format re-check ran — so
  // two malformed candidates that merely sort before a genuine match
  // could fill both slots and evict it entirely. Raised to limit(20).
  it("finds a genuine match even when TWO malformed candidates sort before it (finding 4: limit raised from 2 to 20)", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "malformed-1",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v1:extra:garbage1:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2020-01-01T00:00:00.000Z",
      },
      {
        id: "malformed-2",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v1:extra:garbage2:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2021-01-01T00:00:00.000Z",
      },
      {
        id: "genuine-batch",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2022-01-01T00:00:00.000Z",
      },
    ];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        count_import_batch_rows: () => ({
          data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
          error: null,
        }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    // The pre-check (which runs before create_import_batch is ever
    // called) must find "genuine-batch" despite the two older malformed
    // rows sorting before it — create_import_batch is deliberately absent
    // from the RPC handlers above so this test fails loudly if it's ever
    // reached.
    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: true, alreadyExists: true, batchId: "genuine-batch" });
  });
});

// Round-5 audit finding 6: limit(20) is heuristic, not a proof — if the
// lookup returns EXACTLY the limit and every one of those candidates fails
// the exact-format re-check, a genuine well-formed match could be sitting
// beyond row 20, shadowed by contamination. Fail CLOSED in that saturation
// case rather than silently reporting "no live batch" and proceeding to
// create a genuine duplicate.
describe("confirmImportBatch — fails closed on lookup saturation (round-5 audit finding 6)", () => {
  it("fails closed with a retryable error, never creates, when the lookup returns exactly 20 rows and NONE are well-formed", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = Array.from({ length: 20 }, (_, i) => ({
      id: `malformed-${i}`,
      status: "created",
      session_id: null,
      chunk_index: null,
      // Malformed: an extra colon-separated segment, never a shape this
      // product actually writes — none of these 20 pass isWellFormedDigestForFile.
      content_sha256: `overrides-v1:extra:garbage${i}:${fileHex}`,
      restaurant_id: RESTAURANT_ID,
      created_at: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString(),
    }));
    const createCalls: unknown[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: (args) => {
          createCalls.push(args);
          return { data: { batchId: "should-not-be-created" }, error: null };
        },
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_check_failed" } });
    expect(createCalls).toHaveLength(0);
  });

  it("does NOT fail closed when fewer than 20 rows come back, even if none are well-formed — genuinely no live batch", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = Array.from({ length: 5 }, (_, i) => ({
      id: `malformed-${i}`,
      status: "created",
      session_id: null,
      chunk_index: null,
      content_sha256: `overrides-v1:extra:garbage${i}:${fileHex}`,
      restaurant_id: RESTAURANT_ID,
      created_at: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString(),
    }));
    const rowsAfterCreate: FakeBatchRow[] = [...rows];
    const createCalls: unknown[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: (args) => {
          createCalls.push(args);
          rowsAfterCreate.push({
            id: BATCH_ID,
            status: "created",
            session_id: null,
            chunk_index: null,
            content_sha256: fileHex,
            restaurant_id: RESTAURANT_ID,
            created_at: "2026-08-27T00:00:00.000Z",
          });
          return { data: { batchId: BATCH_ID }, error: null };
        },
        count_import_batch_rows: () => ({
          data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
          error: null,
        }),
      }),
      from: fakeImportBatchesTable(rowsAfterCreate),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: true, alreadyExists: false, batchId: BATCH_ID });
    expect(createCalls).toHaveLength(1);
  });
});

// Sol round-3 audit (2026-08-27) finding 3: a sibling chunk of the SAME
// session carrying identical underlying-file bytes is a legitimate
// duplicate segment (e.g. a duplicated export range) — it must never be
// mistaken for the OTHER chunk that happens to share those bytes.
//
// Two distinct real-world cases, both pinned below:
//   (a) the sibling chunk carries its OWN row-fix overrides, so its
//       content_sha256 is a genuinely DIFFERENT string from the other
//       chunk's (0103's unique index is an EXACT string match — it does
//       not collide). Before this fix, findLiveBatchByUnderlyingFile's
//       cross-format check (finding 2) would still wrongly short-circuit
//       this as "already exists" pointing at the OTHER chunk, even though
//       the DB itself would have allowed a genuinely distinct insert —
//       excluding the whole session from that check lets it actually
//       create its own batch.
//   (b) the sibling chunk has NO overrides of its own, so its digest is
//       BYTE-IDENTICAL to the other chunk's — 0103's (restaurant_id,
//       content_sha256) unique index has no session/chunk_index
//       dimension at all, so the DB itself genuinely 23505s this insert;
//       there is no TS-layer way around that (migrations are locked).
//       What the TS layer CAN and must guarantee is that the resulting
//       already-exists result carries the OTHER chunk's real chunkIndex
//       (not the target's) so the client (session-step.tsx) can detect
//       the mismatch and hard-stop instead of silently marking this slot
//       "confirmed".
describe("confirmImportBatch — sibling chunk within the same session (Sol round-3 audit finding 3)", () => {
  it("(a) creates its own batch for a sibling chunk sharing underlying bytes but carrying its OWN row-fix overrides (a genuinely different content_sha256 string)", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const SESSION_ID = "session-siblings";
    // Chunk 1 of this session already confirmed with these exact bytes,
    // no overrides — its digest is the bare file hash.
    const rows: FakeBatchRow[] = [
      {
        id: "chunk-1-batch",
        status: "created",
        session_id: SESSION_ID,
        chunk_index: 1,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2024-01-01T00:00:00.000Z",
      },
    ];
    const createCalls: unknown[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
        create_import_batch: (args) => {
          createCalls.push(args);
          rows.push({
            id: "chunk-2-batch",
            status: "created",
            session_id: SESSION_ID,
            chunk_index: 2,
            content_sha256: (args as { p_content_sha256: string }).p_content_sha256,
            restaurant_id: RESTAURANT_ID,
            created_at: "2024-01-01T00:00:01.000Z",
          });
          return { data: { batchId: "chunk-2-batch" }, error: null };
        },
        count_import_batch_rows: () => ({
          data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
          error: null,
        }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    // Chunk 2 of the SAME session, same underlying bytes as chunk 1, but
    // this confirm carries its own (no-op-content, still non-empty)
    // row-fix override — its content_sha256 is the overrides-v1 format,
    // a different STRING from chunk 1's bare digest.
    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.part2.csv", file, {
      sessionId: SESSION_ID,
      chunkIndex: 2,
      chunkTotal: 2,
      rowOverrides: { "1": { quantity: "6" } },
    });

    expect(result).toMatchObject({ ok: true, alreadyExists: false, batchId: "chunk-2-batch" });
    expect(createCalls).toHaveLength(1);
  });

  it("(b) surfaces the OTHER chunk's real chunkIndex (never the target's) when a byte-identical sibling genuinely 23505s at the DB's own unique index", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const SESSION_ID = "session-siblings";
    const rows: FakeBatchRow[] = [
      {
        id: "chunk-1-batch",
        status: "created",
        session_id: SESSION_ID,
        chunk_index: 1,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2024-01-01T00:00:00.000Z",
      },
    ];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
        // Chunk 2 carries no overrides, so its digest is the exact same
        // bare fileHex chunk 1 already holds — the real DB unique index
        // (restaurant_id, content_sha256) genuinely rejects this insert,
        // exactly as it would in production.
        create_import_batch: () => ({
          data: null,
          error: { code: "23505", message: 'duplicate key value violates unique constraint "import_batches_content_sha256_idx"' },
        }),
        count_import_batch_rows: () => ({
          data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
          error: null,
        }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.part2.csv", file, {
      sessionId: SESSION_ID,
      chunkIndex: 2,
      chunkTotal: 2,
    });

    // alreadyExists is technically true, but chunkIndex (1) does NOT
    // match the confirm target (2) — session-step.tsx's own finding-3 fix
    // requires BOTH sessionId and chunkIndex to match before treating
    // this as "this chunk is done" (see session-step.conflict.test.tsx).
    expect(result).toMatchObject({ ok: true, alreadyExists: true, batchId: "chunk-1-batch", sessionId: SESSION_ID, chunkIndex: 1 });
  });
});

// Sol audit (2026-08-27) finding 1: the (session_id, chunk_index)
// conflict fallback used to resume whatever batch already held that
// chunk slot without ever checking its stored content_sha256 — so a
// retry that also carries EDITED overrides (a different effective
// content) would silently confirm the OLD batch with the OLD values.
describe("confirmImportBatch — session-chunk conflict path (Sol audit finding 1)", () => {
  const SESSION_ID = "session-conflict";

  /** Simulates create_import_batch raising 23505 on the (session_id,
   * chunk_index) unique index. The chunk slot already holds a batch with
   * `storedContentSha256` — the finding-2 proactive pre-check (in
   * confirmImportBatch, run before this RPC) EXCLUDES a match sitting in
   * this exact (session, chunkIndex) slot by construction, so it always
   * defers to this 23505 exception path for THIS specific scenario,
   * exactly as before finding 2 was added. findDuplicateBatch's own
   * byHash lookup then genuinely misses (this confirm's digest is new
   * whenever the overrides changed), falling through to its
   * (session_id, chunk_index) fallback, which finds this same row. */
  function conflictSupabase(storedContentSha256: string) {
    const rows: FakeBatchRow[] = [
      {
        id: BATCH_ID,
        status: "created",
        session_id: SESSION_ID,
        chunk_index: 1,
        content_sha256: storedContentSha256,
        restaurant_id: RESTAURANT_ID,
        created_at: "2026-08-27T00:00:00.000Z",
      },
    ];
    return {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [{ idx: 0, lwin_id: null, score: null }], error: null }),
        create_import_batch: () => ({
          data: null,
          error: { code: "23505", message: 'duplicate key value violates unique constraint "import_batches_session_chunk_idx"' },
        }),
        count_import_batch_rows: () => ({
          data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
          error: null,
        }),
      }),
      from: fakeImportBatchesTable(rows),
    };
  }

  it("returns a typed chunk_content_mismatch error — never a silent resume — when the same (session, chunkIndex) already holds DIFFERENT content", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,0.9,24.50\n");
    // Whatever this chunk slot was confirmed with before — deliberately
    // NOT this confirm's own digest, simulating a retry with edited
    // overrides (a real content change).
    const staleContentSha256 = "f".repeat(64);
    const supabase = conflictSupabase(staleContentSha256);

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.part1.csv", file, {
      sessionId: SESSION_ID,
      chunkIndex: 1,
      rowOverrides: { "1": { quantity: "6" } },
    });

    expect(result).toMatchObject({ ok: false, error: { code: "chunk_content_mismatch" } });
  });

  it("still resumes normally when the same (session, chunkIndex) holds the SAME content (an idempotent retry, not an edit)", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,0.9,24.50\n");
    const rowOverrides = { "1": { quantity: "6" } };
    const canonicalJson = canonicalizeRowOverrides(rowOverrides);
    if (canonicalJson === null) throw new Error("expected a non-null canonical overrides JSON");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const overridesHex = createHash("sha256").update(canonicalJson).digest("hex");
    // Mirrors batch-service.ts's own digest format exactly — the same
    // digest confirmImportBatch computes internally for this file + these
    // exact overrides.
    const expectedContentSha256 = `overrides-v1:${overridesHex}:${fileHex}`;
    const supabase = conflictSupabase(expectedContentSha256);

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.part1.csv", file, {
      sessionId: SESSION_ID,
      chunkIndex: 1,
      rowOverrides,
    });

    expect(result).toMatchObject({ ok: true, alreadyExists: true, batchId: BATCH_ID, status: "created", sessionId: SESSION_ID });
  });
});
