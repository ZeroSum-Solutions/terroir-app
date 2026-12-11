// confirmImportBatch and reconcileLiveBatchesForFile — non-destructive
// reconciliation and resume pointers.
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { confirmImportBatch } from "./batch-service";
import { fakeImportBatchesTable, makeRpc, type FakeBatchRow } from "./batch-service.fakes";
import { RESTAURANT_ID, USER_ID, csv } from "./batch-service.helpers";

// Round-10 audit (BLOCK 1's architectural fix): reconciliation used to
// resolve a multi-candidate race by REVERTING every rival it didn't pick as
// the resume target — round 8 made that fail-closed, but round 9 found the
// fail-closed version was STILL a TOCTOU (a rival could acquire the apply
// lock and create genuinely-applied rows in the gap between reconciliation's
// own applied/unapplied snapshot and its revert call, and the revert then
// deleted those newly-created rows). The fix removes the authority
// entirely: reconcileLiveBatchesForFile now NEVER calls revertImportBatch,
// under any circumstance. Two or more live candidates is always a
// non-retryable multiple_live_batches conflict that touches nothing.
//
// FINDING 6 (round-15 audit, stale since round-11's own HONESTY-CORRECTED
// comment on findSiblingWithAppliedRows, batch-service.ts:1190-1214): the
// "at most one applied batch per underlying file" invariant is NOT
// enforced anywhere — findSiblingWithAppliedRows only NARROWS the
// cross-batch apply race (catches the sequential case; two applies racing
// simultaneously can both pass its guard and both persist inventory). This
// is the accepted, documented residual (docs/runbooks/csv-import.md's own
// "cross-batch apply race" paragraph) — no enforcement point for that
// invariant currently exists.
// (batch-service.test.ts's own "findSiblingWithAppliedRows" describe,
// below).
describe("confirmImportBatch — reconciliation is non-destructive (round-10 audit, BLOCK 1)", () => {
  it("returns a non-retryable multiple_live_batches conflict and calls revertImportBatch for NEITHER candidate when both are unapplied", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "rival-older",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2020-01-01T00:00:00.000Z",
      },
      {
        id: "orphan-newer",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v1:${"c".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2021-01-01T00:00:00.000Z",
      },
    ];
    const supabase = {
      // create_import_batch and revert_import_batch are deliberately
      // absent — a conflict must never reach either; calling one throws
      // "unexpected rpc" and fails this test.
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
  });

  it("returns a non-retryable multiple_live_batches conflict and reverts NEITHER candidate even when one of the two already has applied rows", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        // Would have been the "orphan" under the old oldest-first logic —
        // now just an ordinary conflict participant, never touched.
        id: "orphan-older",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2020-01-01T00:00:00.000Z",
      },
      {
        // Has genuinely applied rows — under the OLD design this would have
        // been targeted as the resume pointer and the sibling reverted.
        // Under the new design, having applied rows grants this candidate
        // NO special authority over its sibling — it's still just a
        // conflict participant.
        id: "survivor-newer",
        status: "applying",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v1:${"d".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2021-01-01T00:00:00.000Z",
      },
    ];
    const supabase = {
      // create_import_batch and revert_import_batch are deliberately
      // absent — see the sibling test's own comment above.
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
  });

  // The exact shape round-8 finding 2 named as the most dangerous case: TWO
  // candidates each with genuinely applied rows — a duplicate that has
  // ALREADY landed. Reconciliation still touches nothing; resolving it is
  // an operator, not an automatic, action.
  it("returns a non-retryable multiple_live_batches conflict and reverts NOTHING when two candidates both already have applied rows", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "applied-one",
        status: "applying",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2020-01-01T00:00:00.000Z",
      },
      {
        id: "applied-two",
        status: "applying",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v1:${"f".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2021-01-01T00:00:00.000Z",
      },
    ];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
  });

  // Three or more live candidates — the case BLOCK 3(c) names explicitly
  // ("for three or more applied candidates, 'revert one' is insufficient —
  // all but one must be reverted"). Pins that the conflict message names
  // the count and that, again, nothing is ever reverted from this path.
  it("names the count and reverts NOTHING when THREE live candidates exist for the same underlying file", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [
      {
        id: "orphan-a",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: fileHex,
        restaurant_id: RESTAURANT_ID,
        created_at: "2019-01-01T00:00:00.000Z",
      },
      {
        id: "applied-target",
        status: "applying",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v1:${"1".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2020-01-01T00:00:00.000Z",
      },
      {
        id: "orphan-b",
        status: "created",
        session_id: null,
        chunk_index: null,
        content_sha256: `overrides-v1:${"2".repeat(64)}:${fileHex}`,
        restaurant_id: RESTAURANT_ID,
        created_at: "2021-01-01T00:00:00.000Z",
      },
    ];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
      }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
    if (!result.ok) {
      expect(result.error.message).toMatch(/3 live import batches/);
    }
  });
});

// FINDING 4 (round-15 audit): the RAW read hitting LIVE_BATCH_LOOKUP_LIMIT
// (20) is the only honest truncation signal — reconcileLiveBatchesForFile
// used to test `candidates.length === LIVE_BATCH_LOOKUP_LIMIT` (the
// POST-filter count) instead, which undercounts whenever a malformed row is
// mixed into the raw read.
describe("reconcileLiveBatchesForFile — truncation signal comes from the raw read, not the filtered count (round-15 audit finding 4)", () => {
  it('states "at least 19" (not a bare "19") when the RAW read hits the cap even though only 19 of the 20 rows are well-formed', async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    // 19 genuinely well-formed live candidates for this file...
    const wellFormedRows: FakeBatchRow[] = Array.from({ length: 19 }, (_, i) => ({
      id: `live-${i}`,
      status: "created",
      session_id: null,
      chunk_index: null,
      content_sha256: i === 0 ? fileHex : `overrides-v1:${i.toString(16).padStart(64, "0")}:${fileHex}`,
      restaurant_id: RESTAURANT_ID,
      created_at: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString(),
    }));
    // ...plus ONE malformed row (extra colon segment — never a shape this
    // product writes) that satisfies the LIKE pattern but not the
    // exact-format re-check, filling the 20th raw slot. matches.length ends
    // up 19 (not 20), but the RAW read still hit the cap — a genuine 20th
    // live candidate could be sitting just past row 20, unseen.
    const malformedRow: FakeBatchRow = {
      id: "malformed-0",
      status: "created",
      session_id: null,
      chunk_index: null,
      content_sha256: `overrides-v1:extra:garbage:${fileHex}`,
      restaurant_id: RESTAURANT_ID,
      created_at: new Date(Date.UTC(2020, 0, 1, 0, 0, 19)).toISOString(),
    };
    const rows = [...wellFormedRows, malformedRow];
    expect(rows).toHaveLength(20); // exactly LIVE_BATCH_LOOKUP_LIMIT

    const supabase = {
      rpc: makeRpc({ match_lwin_bulk: () => ({ data: [], error: null }) }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
    if (!result.ok) {
      // The old (buggy) check compared candidates.length (19) against the
      // cap (20) and reported a bare, false-precision "19" here instead.
      expect(result.error.message).toMatch(/at least 19 live import batches/);
    }
  });

  it('states an exact "18" (no "at least") when the raw read is BELOW the cap, even with a malformed row mixed in', async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const wellFormedRows: FakeBatchRow[] = Array.from({ length: 18 }, (_, i) => ({
      id: `live-${i}`,
      status: "created",
      session_id: null,
      chunk_index: null,
      content_sha256: i === 0 ? fileHex : `overrides-v1:${i.toString(16).padStart(64, "0")}:${fileHex}`,
      restaurant_id: RESTAURANT_ID,
      created_at: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString(),
    }));
    const malformedRow: FakeBatchRow = {
      id: "malformed-0",
      status: "created",
      session_id: null,
      chunk_index: null,
      content_sha256: `overrides-v1:extra:garbage:${fileHex}`,
      restaurant_id: RESTAURANT_ID,
      created_at: new Date(Date.UTC(2020, 0, 1, 0, 0, 18)).toISOString(),
    };
    const rows = [...wellFormedRows, malformedRow];
    expect(rows).toHaveLength(19); // below LIVE_BATCH_LOOKUP_LIMIT

    const supabase = {
      rpc: makeRpc({ match_lwin_bulk: () => ({ data: [], error: null }) }),
      from: fakeImportBatchesTable(rows),
    };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "multiple_live_batches" } });
    if (!result.ok) {
      // Below the cap — states an exact count, even though one row was
      // malformed and dropped by the format filter. The raw read itself
      // never hit LIVE_BATCH_LOOKUP_LIMIT, so there is no reason to believe
      // a 19th+ candidate exists beyond this read.
      expect(result.error.message).toMatch(/^This file has 18 live import batches/);
      expect(result.error.message).not.toMatch(/at least/);
    }
  });
});

// Round-5 audit finding 2(b): every already-exists result funnels through
// toAlreadyExistsResult, which now re-reads the target's CURRENT status
// immediately before returning it — closing the gap where a batch found
// live by an earlier lookup (the PRE-check's own read, or the 23505
// fallback's) has since been reverted (e.g. by its own concurrent
// SEER-YIELDS self-revert) by the time this confirm is about to point the
// caller at it.
describe("confirmImportBatch — resume pointer re-verifies liveness before returning (round-5 audit finding 2(b))", () => {
  it("returns duplicate_race_retry instead of already-exists when the PRE-check's match has been reverted by the time of the final re-read", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    // Round-6 audit finding 2: toAlreadyExistsResult now runs countBatchRows
    // BEFORE the status re-read (reordered so the status read is the FINAL
    // await before returning) — count_import_batch_rows must now be
    // reachable in this scenario too, not just the status query.
    const rpc = makeRpc({
      match_lwin_bulk: () => ({ data: [], error: null }),
      count_import_batch_rows: () => ({
        data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
        error: null,
      }),
    });
    const from = vi.fn((table: string) => {
      if (table !== "import_batches") throw new Error(`unexpected table ${table}`);
      const builder = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        // readBatchLiveState's terminal call — reports the SAME batch as
        // now reverted, simulating a revert that landed in the window
        // between the PRE-check's own list read and this re-verification.
        maybeSingle: async () => ({
          data: { id: "existing-batch", status: "reverted", session_id: null, chunk_index: null },
          error: null,
        }),
        // The PRE-check's own ordered LIST read — reports the batch as
        // still LIVE at the moment IT ran.
        then: (resolve: (value: { data: unknown; error: unknown }) => void) => {
          resolve({
            data: [
              {
                id: "existing-batch",
                status: "created",
                session_id: null,
                chunk_index: null,
                content_sha256: fileHex,
                created_at: "2026-01-01T00:00:00.000Z",
              },
            ],
            error: null,
          });
        },
      };
      return builder;
    });
    const supabase = { rpc, from };

    // create_import_batch is deliberately absent from the RPC handlers —
    // the PRE-check finds a match, so it must never be reached.
    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_race_retry" } });
  });

  // Round-6 audit finding 2: pins the reordering itself — the count RPC
  // call succeeds (the revert has NOT landed yet when count runs), and the
  // revert is only observed on the status re-read that immediately
  // follows it, with no other await in between. Before the fix, the status
  // read ran FIRST and the count ran after, so a revert landing in that
  // later window went undetected; this test fails against that ordering
  // (count would never even be called, since the old code returned early
  // on the status check before ever reaching count) and passes against the
  // reordered one.
  it("refuses a resume pointer when the batch reverts in the window between the count read and the (now-final) status read", async () => {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const callOrder: string[] = [];
    const rpc = vi.fn((name: string, _args: unknown) => {
      if (name === "match_lwin_bulk") return Promise.resolve({ data: [], error: null });
      if (name === "count_import_batch_rows") {
        callOrder.push("count");
        return Promise.resolve({
          data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
          error: null,
        });
      }
      throw new Error(`unexpected rpc ${name}`);
    });
    const from = vi.fn((table: string) => {
      if (table !== "import_batches") throw new Error(`unexpected table ${table}`);
      const builder = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: async () => {
          callOrder.push("status");
          // Reverted BY THE TIME this (now-final) read runs — simulating a
          // revert that landed after count but before this call.
          return { data: { id: "existing-batch", status: "reverted", session_id: null, chunk_index: null }, error: null };
        },
        then: (resolve: (value: { data: unknown; error: unknown }) => void) => {
          resolve({
            data: [
              {
                id: "existing-batch",
                status: "created",
                session_id: null,
                chunk_index: null,
                content_sha256: fileHex,
                created_at: "2026-01-01T00:00:00.000Z",
              },
            ],
            error: null,
          });
        },
      };
      return builder;
    });
    const supabase = { rpc, from };

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    // count ran BEFORE status — the reordered sequence this finding
    // requires — and the (now-last) status read is what actually catches
    // the revert.
    expect(callOrder).toEqual(["count", "status"]);
    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_race_retry" } });
  });
});
