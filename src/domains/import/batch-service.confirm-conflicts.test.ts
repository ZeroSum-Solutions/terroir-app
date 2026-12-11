// confirmImportBatch — file idempotency, survivor election, fail-closed
// POST-check and self-revert retry.
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { confirmImportBatch } from "./batch-service";
import { fakeImportBatchesTable, makeRpc, type FakeBatchRow } from "./batch-service.fakes";
import { RESTAURANT_ID, USER_ID, csv } from "./batch-service.helpers";

// Sol round-2 audit (2026-08-27) finding 2: overrides (or their absence) namespace
// a confirm's content_sha256, so the DB's (restaurant_id, content_sha256)
// unique index can't catch "same file, different — or no — fixes" as a
// duplicate. confirmImportBatch now checks proactively, before ever
// calling create_import_batch, for a live batch on the same underlying
// file regardless of override format.
describe("confirmImportBatch — underlying-file idempotency across override formats (Sol audit finding 2)", () => {
  function fileIdentitySupabase() {
    const rows: FakeBatchRow[] = [];
    let nextId = 1;
    const createCalls: unknown[] = [];
    const supabase = {
      rpc: vi.fn((name: string, args: unknown) => {
        if (name === "match_lwin_bulk") return Promise.resolve({ data: [], error: null });
        if (name === "create_import_batch") {
          createCalls.push(args);
          const typedArgs = args as { p_session_id: string | null; p_chunk_index: number | null; p_content_sha256: string };
          const seq = nextId;
          nextId += 1;
          const id = `batch-${seq}`;
          rows.push({
            id,
            status: "created",
            session_id: typedArgs.p_session_id,
            chunk_index: typedArgs.p_chunk_index,
            content_sha256: typedArgs.p_content_sha256,
            restaurant_id: RESTAURANT_ID,
            // Strictly increasing with insertion order — later confirms
            // in a test always get a LATER created_at, matching real DB
            // behavior. Round-5 audit finding 8: this file's own survivor
            // rule is timestamp-INDEPENDENT (the round-4 SEER-YIELDS fix,
            // pinned in the dedicated describe block below) — created_at
            // here is just a realistic, deterministic value for the fake
            // rows, not a "who's older wins" mechanism this test relies on.
            created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
          });
          return Promise.resolve({ data: { batchId: id }, error: null });
        }
        if (name === "count_import_batch_rows") {
          return Promise.resolve({
            data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
            error: null,
          });
        }
        throw new Error(`unexpected rpc ${name}`);
      }),
      from: fakeImportBatchesTable(rows),
    };
    return { supabase, createCalls };
  }

  it("resumes the existing batch — no second create_import_batch call — when the same file is re-confirmed with DIFFERENT overrides", async () => {
    const { supabase, createCalls } = fileIdentitySupabase();
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");

    const first = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "12" } },
    });
    expect(first).toMatchObject({ ok: true, alreadyExists: false });

    const second = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "18" } },
    });

    expect(second).toMatchObject({
      ok: true,
      alreadyExists: true,
      batchId: (first as { batchId: string }).batchId,
    });
    expect(createCalls).toHaveLength(1);
  });

  it("resumes an existing overridden batch when the same file is later confirmed with NO overrides", async () => {
    const { supabase, createCalls } = fileIdentitySupabase();
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");

    const first = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "12" } },
    });
    expect(first).toMatchObject({ ok: true, alreadyExists: false });

    const second = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file);

    expect(second).toMatchObject({
      ok: true,
      alreadyExists: true,
      batchId: (first as { batchId: string }).batchId,
    });
    expect(createCalls).toHaveLength(1);
  });

  it("still creates a new batch for a genuinely different file", async () => {
    const { supabase, createCalls } = fileIdentitySupabase();
    const fileA = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileB = csv("Domaine B,Cuvee 2,2019,3,18.00\n");

    const first = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar-a.csv", fileA);
    const second = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar-b.csv", fileB);

    expect(first).toMatchObject({ ok: true, alreadyExists: false });
    expect(second).toMatchObject({ ok: true, alreadyExists: false });
    expect(createCalls).toHaveLength(2);
  });
});

// Round-4 audit finding 1: the previous version of this describe block
// pinned a (created_at, id) total order as the survivor-election rule —
// that rule is WRONG (created_at is transaction-START time, not commit
// order; see batch-service.ts's own comment on confirmImportBatch for the
// interleaving that produces two survivors under it). The fix is the
// unconditional SEER-YIELDS rule: any confirm whose post-create check
// observes ANY rival live batch reverts ITSELF, full stop — never a
// timestamp comparison. These tests deliberately give the SURVIVING
// batch in each scenario the shape the OLD (created_at, id) rule would
// have called "the loser," to pin that timestamps no longer play any
// role at all.
describe("confirmImportBatch — decide-after-write TOCTOU close: SEER-YIELDS survivor election (round-4 audit finding 1)", () => {
  function raceSupabase(options: { rivalAlsoRevertsOnOurRevert?: boolean } = {}) {
    const file = csv("Domaine A,Cuvee 1,2020,6,24.50\n");
    const fileHex = createHash("sha256").update(file).digest("hex");
    const rows: FakeBatchRow[] = [];
    const revertedBatchIds: string[] = [];
    const supabase = {
      rpc: vi.fn((name: string, args: unknown) => {
        if (name === "match_lwin_bulk") return Promise.resolve({ data: [], error: null });
        if (name === "create_import_batch") {
          // Simulates the race: by the time OUR insert lands, a RIVAL
          // confirm for the same underlying file (a different
          // content_sha256 FORMAT — bare vs overrides-v1 — so the DB's
          // exact-match unique index never caught it) has ALSO committed.
          // Our own pre-check (which ran before this RPC call) never saw
          // it — both rows only exist from this instant on. The rival is
          // deliberately given a LATER created_at and our own batch an
          // EARLIER one — the old (created_at, id) rule would have called
          // OUR batch the survivor; the new rule ignores this entirely.
          rows.push({
            id: "rival-batch",
            status: "created",
            session_id: null,
            chunk_index: null,
            content_sha256: fileHex,
            restaurant_id: RESTAURANT_ID,
            created_at: "2099-01-01T00:00:00.000Z",
          });
          rows.push({
            id: "own-batch",
            status: "created",
            session_id: null,
            chunk_index: null,
            content_sha256: `overrides-v1:${"a".repeat(64)}:${fileHex}`,
            restaurant_id: RESTAURANT_ID,
            created_at: "2000-01-01T00:00:00.000Z",
          });
          return Promise.resolve({ data: { batchId: "own-batch" }, error: null });
        }
        if (name === "count_import_batch_rows") {
          return Promise.resolve({
            data: [{ total: 1, applied: 0, excluded: 0, pending: 0, eligible_not_applied: 1 }],
            error: null,
          });
        }
        if (name === "revert_import_batch") {
          const targetId = (args as { p_batch_id: string }).p_batch_id;
          revertedBatchIds.push(targetId);
          const row = rows.find((r) => r.id === targetId);
          if (row) row.status = "reverted";
          if (targetId === "own-batch" && options.rivalAlsoRevertsOnOurRevert) {
            // Simulates the residual interleaving: the rival's OWN
            // post-check also saw us (still live at the time) and
            // self-reverted itself too, concurrently, completing before
            // our own re-read of its status runs.
            const rival = rows.find((r) => r.id === "rival-batch");
            if (rival) rival.status = "reverted";
          }
          return Promise.resolve({ data: 0, error: null });
        }
        throw new Error(`unexpected rpc ${name}`);
      }),
      from: fakeImportBatchesTable(rows),
    };
    return { supabase, file, revertedBatchIds };
  }

  // Round-5 audit finding 2(a): this used to re-read the rival's CURRENT
  // status after self-reverting and, if it was still live, return an
  // already-exists result pointing straight at it. That is itself racy —
  // the rival may be mid its OWN self-revert on a different connection,
  // and even a fresh read can't prove it won't revert a moment later,
  // before the client acts on the pointer. The fix never hands back
  // already-exists from this path at all: both scenarios below (rival
  // still live vs. rival ALSO reverted) now produce the IDENTICAL
  // outcome — a retryable duplicate_race_retry — which is the whole
  // point: the caller no longer needs to reason about which one happened.
  it("self-reverts unconditionally on seeing a live rival — even though OUR batch has the earlier created_at, which the old rule would have called the winner — and asks for a retry, never an already-exists pointer", async () => {
    const { supabase, file, revertedBatchIds } = raceSupabase();

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "12" } },
    });

    expect(revertedBatchIds).toEqual(["own-batch"]);
    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_race_retry" } });
  });

  it("produces the SAME retryable duplicate_race_retry outcome when the rival ALSO self-reverted concurrently — this path no longer distinguishes the two cases", async () => {
    const { supabase, file, revertedBatchIds } = raceSupabase({ rivalAlsoRevertsOnOurRevert: true });

    const result = await confirmImportBatch(supabase as never, RESTAURANT_ID, USER_ID, "cellar.csv", file, {
      rowOverrides: { "1": { quantity: "12" } },
    });

    expect(revertedBatchIds).toEqual(["own-batch"]);
    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_race_retry" } });
  });

  it("never self-reverts, and survives normally, when the post-check sees no rival at all", async () => {
    const rows: FakeBatchRow[] = [];
    const supabase = {
      rpc: makeRpc({
        match_lwin_bulk: () => ({ data: [], error: null }),
        create_import_batch: (args) => {
          rows.push({
            id: "solo-batch",
            status: "created",
            session_id: null,
            chunk_index: null,
            content_sha256: (args as { p_content_sha256: string }).p_content_sha256,
            restaurant_id: RESTAURANT_ID,
            created_at: "2026-08-27T00:00:00.000Z",
          });
          return { data: { batchId: "solo-batch" }, error: null };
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

    expect(result).toMatchObject({ ok: true, alreadyExists: false, batchId: "solo-batch" });
  });
});

// Round-5 audit finding 1: the POST-create check is not failure-atomic — a
// lookup ERROR there (as opposed to "no rival found") used to fall straight
// through to a bare error return, leaving the just-created batch live and
// UNVERIFIED. The fix: a failed post-check is treated exactly like seeing a
// rival — self-revert, then always ask for a retry — via the same
// selfRevertAndRetry helper the postCheck.match branch uses.
describe("confirmImportBatch — POST-check lookup failure is fail-closed, not fail-open (round-5 audit finding 1)", () => {
  /** PRE-check (1st list read) finds nothing live — proceeds to create.
   * POST-check (2nd list read, after create_import_batch) then FAILS —
   * simulating a lookup error rather than "no rival". `revertOutcome`
   * controls what revert_import_batch does when selfRevertAndRetry calls
   * it in response. */
  function postCheckErrorSupabase(revertOutcome: "succeeds" | "returns-error" | "throws") {
    let listCallCount = 0;
    const revertedBatchIds: string[] = [];
    const rows: FakeBatchRow[] = [];
    const rpc = vi.fn((name: string, args: unknown) => {
      if (name === "match_lwin_bulk") return Promise.resolve({ data: [], error: null });
      if (name === "create_import_batch") {
        rows.push({
          id: "own-batch",
          status: "created",
          session_id: null,
          chunk_index: null,
          content_sha256: (args as { p_content_sha256: string }).p_content_sha256,
          restaurant_id: RESTAURANT_ID,
          created_at: "2026-01-01T00:00:00.000Z",
        });
        return Promise.resolve({ data: { batchId: "own-batch" }, error: null });
      }
      if (name === "revert_import_batch") {
        const targetId = (args as { p_batch_id: string }).p_batch_id;
        revertedBatchIds.push(targetId);
        if (revertOutcome === "throws") {
          return Promise.reject(new Error("network error mid-revert"));
        }
        if (revertOutcome === "returns-error") {
          // An unrecognized PostgREST error code — revertImportBatch
          // re-throws this verbatim rather than returning { ok: false }.
          return Promise.resolve({ data: null, error: { code: "XX000", message: "connection reset by peer" } });
        }
        const row = rows.find((r) => r.id === targetId);
        if (row) row.status = "reverted";
        return Promise.resolve({ data: 0, error: null });
      }
      throw new Error(`unexpected rpc ${name}`);
    });
    const from = vi.fn((table: string) => {
      if (table !== "import_batches") throw new Error(`unexpected table ${table}`);
      listCallCount += 1;
      const thisCall = listCallCount;
      const builder = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        then: (resolve: (value: { data: unknown; error: unknown }) => void) => {
          if (thisCall === 1) {
            resolve({ data: [], error: null }); // PRE-check: nothing live yet.
          } else {
            resolve({ data: null, error: { code: "XX000", message: "connection reset by peer" } }); // POST-check fails.
          }
        },
      };
      return builder;
    });
    return { rpc, from, revertedBatchIds };
  }

  it("self-reverts the just-created batch and returns a retryable error when the POST-check lookup itself errors", async () => {
    const { rpc, from, revertedBatchIds } = postCheckErrorSupabase("succeeds");
    const supabase = { rpc, from };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
    );

    expect(revertedBatchIds).toEqual(["own-batch"]);
    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_race_retry" } });
  });

  // Round-6 audit finding 1: selfRevertAndRetry now retries the revert
  // call once before giving up, so BOTH mock outcomes here fail TWICE
  // (revertedBatchIds carries two entries) before this function returns —
  // and, per the finding's corrected invariant (HONESTY-CORRECTED round-13
  // audit, BLOCK 3: a revert-failure orphan is reachable by any member of
  // this restaurant via Recent imports, never an "inert" leftover — see
  // selfRevertAndRetry's own comment for why it's still not, by itself, a
  // duplicate-data hazard), the result is now the SAME retryable
  // duplicate_race_retry a successful revert produces, never the old,
  // distinct duplicate_check_failed code.
  it("retries the self-revert once, then returns the ordinary duplicate_race_retry (never duplicate_check_failed) when BOTH attempts return an error", async () => {
    const { rpc, from, revertedBatchIds } = postCheckErrorSupabase("returns-error");
    const supabase = { rpc, from };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
    );

    expect(revertedBatchIds).toEqual(["own-batch", "own-batch"]);
    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_race_retry" } });
  });

  it("retries the self-revert once, then returns duplicate_race_retry, never an uncaught throw, when BOTH self-revert attempts throw", async () => {
    const { rpc, from, revertedBatchIds } = postCheckErrorSupabase("throws");
    const supabase = { rpc, from };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
    );

    expect(revertedBatchIds).toEqual(["own-batch", "own-batch"]);
    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_race_retry" } });
  });
});

// Round-6 audit finding 1: selfRevertAndRetry retries a failed revert ONCE
// immediately, and — because a reachable-but-unapplied orphan (HONESTY-
// CORRECTED round-13 audit, BLOCK 3: any member of this restaurant can open
// and apply it from Recent imports — it is not "lingering" out of reach)
// still can never cause duplicate APPLIED data, thanks to
// findSiblingWithAppliedRows' own apply-time guard rather than any claim
// about unreachability (see the proof on selfRevertAndRetry's own
// comment) — converges on the SAME retryable duplicate_race_retry outcome
// whether the revert eventually succeeds or not.
describe("confirmImportBatch — self-revert retry-once (round-6 audit finding 1)", () => {
  /** Revert fails on the FIRST call, succeeds on the SECOND — models a
   * transient failure (dropped connection, momentary lock conflict) that
   * the one built-in retry is meant to paper over. */
  function retrySucceedsSupabase() {
    const rows: FakeBatchRow[] = [];
    const revertedBatchIds: string[] = [];
    let revertCallCount = 0;
    let listCallCount = 0;
    const rpc = vi.fn((name: string, args: unknown) => {
      if (name === "match_lwin_bulk") return Promise.resolve({ data: [], error: null });
      if (name === "create_import_batch") {
        rows.push({
          id: "own-batch",
          status: "created",
          session_id: null,
          chunk_index: null,
          content_sha256: (args as { p_content_sha256: string }).p_content_sha256,
          restaurant_id: RESTAURANT_ID,
          created_at: "2026-01-01T00:00:00.000Z",
        });
        return Promise.resolve({ data: { batchId: "own-batch" }, error: null });
      }
      if (name === "revert_import_batch") {
        revertCallCount += 1;
        const targetId = (args as { p_batch_id: string }).p_batch_id;
        revertedBatchIds.push(targetId);
        if (revertCallCount === 1) {
          // First attempt: an unrecognized PostgREST error — revertImportBatch
          // re-throws this verbatim rather than returning { ok: false }.
          return Promise.resolve({ data: null, error: { code: "XX000", message: "connection reset by peer" } });
        }
        const row = rows.find((r) => r.id === targetId);
        if (row) row.status = "reverted";
        return Promise.resolve({ data: 0, error: null });
      }
      throw new Error(`unexpected rpc ${name}`);
    });
    const from = vi.fn((table: string) => {
      if (table !== "import_batches") throw new Error(`unexpected table ${table}`);
      listCallCount += 1;
      const thisCall = listCallCount;
      const builder = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        then: (resolve: (value: { data: unknown; error: unknown }) => void) => {
          if (thisCall === 1) {
            resolve({ data: [], error: null }); // PRE-check: nothing live yet.
          } else {
            resolve({ data: null, error: { code: "XX000", message: "connection reset by peer" } }); // POST-check fails, triggering selfRevertAndRetry.
          }
        },
      };
      return builder;
    });
    return { rpc, from, revertedBatchIds };
  }

  it("succeeds on the retried second attempt and reports the ordinary duplicate_race_retry outcome", async () => {
    const { rpc, from, revertedBatchIds } = retrySucceedsSupabase();
    const supabase = { rpc, from };

    const result = await confirmImportBatch(
      supabase as never,
      RESTAURANT_ID,
      USER_ID,
      "cellar.csv",
      csv("Domaine A,Cuvee 1,2020,6,24.50\n"),
    );

    // Exactly two revert attempts — the one built-in retry, no more.
    expect(revertedBatchIds).toEqual(["own-batch", "own-batch"]);
    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_race_retry" } });
  });

});
