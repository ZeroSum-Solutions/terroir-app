// @vitest-environment node
//
// Live regression suite for migrations 0127, 0128 and 0129.
//
// 0127 - match_lwin gains `order by score desc, lc.lwin_id asc`. Before it, two
//        catalogue rows tying on score had no defined winner, so preview and
//        confirm (which re-runs the match from scratch) could select different
//        LWIN ids for the same import row.
// 0128 - apply_import_batch_chunk takes a transaction-scoped advisory lock keyed
//        by (restaurant, underlying file) and re-checks for an applied sibling
//        INSIDE that lock, raising P0004. Before it, the only sibling check was
//        the route's, in a separate transaction, which a direct RPC call skipped
//        entirely (the RPC is granted to `authenticated`).
// 0129 - a trigger refuses a batch digest that cannot be normalised to a file
//        identity (P0005), a repointed digest (P0005), and rows attached to a
//        batch with no normalisable digest (P0007).
//
// Every behaviour here is a property of database functions, triggers and
// transactions, so it needs real Postgres.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over RUN_PILOT_FRESH_LIVE_TESTS=1,
// FRESH_CANDIDATE_* and its verification marker. Live variables handed over any
// other way fail the file at load; with none the suite is skipped, and a skip is
// not a pass.
//
// The subject is an ordinary signed-in client of the shared fixture (actor a1, the
// owner of its signup restaurant), the same caller a direct RPC attack would use.
// Batches and batch rows are written through that client: the member policies of
// 0076 allow it, and the 0129 trigger fires for every role, so a refused digest is
// refused for this caller exactly as for any other. The two catalogue rows of the
// 0127 tie are global reference data and go in through the owner session of the
// legacy live helper (src/test/fixtures/legacy-live.ts), with keys 999999301 and
// 999999398. Everything the batches create (rows, wines, inventory) belongs to the
// signup restaurant, which the fixture's own cleanup deletes; afterAll first
// reverts every batch so no inventory row still holds a wine (inventory_items.wine_id
// is ON DELETE RESTRICT) and checks by count that none is left.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { liveRunRequested } from "@/test/fixtures/pilot-fresh-env";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { openLegacyLive, type LegacyLive, type LegacySignedIn } from "@/test/fixtures/legacy-live";

const runLive = liveRunRequested();

type RpcError = { code?: string; message: string } | null;

/** A distinct 64-hex file digest per call, so tests never collide on the barrier. */
let digestCounter = 0;
function fileDigest(): string {
  digestCounter += 1;
  return digestCounter.toString(16).padStart(64, "0");
}

/** The sha256-shaped first component of an overrides-vN digest. Content is
 *  irrelevant to the barrier: only the TRAILING 64 hex identify the file. */
const OVERRIDES_COMPONENT = "a".repeat(64);

describe.skipIf(!runLive).sequential("import hardening 0127/0128/0129 (live)", { timeout: 60_000 }, () => {
  let live: LegacyLive | undefined;
  let user: LegacySignedIn;
  let userId: string;
  const batches: string[] = [];

  beforeAll(async () => {
    live = await openLegacyLive(createPilotFreshFixture);
    user = await live.signIn("a1");
    userId = live.fixture.record().authUserIds.a1;
  }, 60_000);

  afterAll(async () => {
    try {
      if (live && user) {
        for (const batchId of batches) {
          const { error } = await user.client.rpc("revert_import_batch", { p_batch_id: batchId });
          // P0001: already reverted by the test itself.
          if (error && error.code !== "P0001") throw new Error(`revert of ${batchId} failed: ${error.message}`);
        }
        const { count, error } = await user.client
          .from("inventory_items")
          .select("id", { count: "exact", head: true })
          .eq("restaurant_id", user.restaurantId);
        if (error || count !== 0) throw new Error(`inventory left after the reverts: ${error?.message ?? count}`);
      }
    } finally {
      await live?.cleanup();
    }
  }, 60_000);

  /**
   * Creates a batch with `rowCount` apply-eligible rows and the given digest,
   * through the signed-in client.
   */
  async function makeBatch(contentSha256: string, rowCount = 1): Promise<string> {
    const { data: batch, error: batchError } = await user.client
      .from("import_batches")
      .insert({
        restaurant_id: user.restaurantId,
        created_by: userId,
        filename: "hardening.csv",
        total_rows: rowCount,
        content_sha256: contentSha256,
      })
      .select("id")
      .single();
    if (batchError || !batch) throw new Error(`failed to insert batch: ${batchError?.message ?? "no row"}`);
    const batchId = (batch as { id: string }).id;
    batches.push(batchId);

    const rows = Array.from({ length: rowCount }, (_, i) => ({
      batch_id: batchId,
      restaurant_id: user.restaurantId,
      row_number: i + 1,
      raw: {
        producer: `Hardening Producer ${batchId.slice(0, 8)}`,
        name: `Hardening Wine ${i + 1}`,
        vintage: "2019",
        quantity: "2",
        unit_cost: "25.00",
      },
      row_state: "valid",
      resolution: "auto",
      cost_status: "present",
    }));
    const { error: rowsError } = await user.client.from("import_batch_rows").insert(rows);
    if (rowsError) throw new Error(`failed to insert batch rows: ${rowsError.message}`);

    return batchId;
  }

  async function appliedRowCount(batchId: string): Promise<number> {
    const { count, error } = await user.client
      .from("import_batch_rows")
      .select("id", { count: "exact", head: true })
      .eq("batch_id", batchId)
      .eq("apply_status", "applied");
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  /** Calls the RPC the way a caller bypassing the route would: directly. */
  async function directApply(batchId: string, limit = 50): Promise<{ data: unknown; error: RpcError }> {
    return user.client.rpc("apply_import_batch_chunk", { p_batch_id: batchId, p_limit: limit });
  }

  /** Applies a batch that must apply, and fails loudly when it does not. */
  async function apply(batchId: string): Promise<void> {
    const { error } = await directApply(batchId);
    expect(error).toBeNull();
  }

  // 0128: the barrier
  describe("0128: a sibling batch for the same underlying file cannot apply", () => {
    it("refuses a DIRECT RPC call - the path the route guard never covered", async () => {
      const digest = fileDigest();
      const batchA = await makeBatch(digest);
      const batchB = await makeBatch(`overrides-v4:${OVERRIDES_COMPONENT}:${digest}`);

      await apply(batchA);
      expect(await appliedRowCount(batchA)).toBe(1);

      // Straight at the RPC: no route, no pre-flight guard. Before 0128 this
      // applied happily and produced a second set of inventory for one file.
      const { error } = await directApply(batchB);

      expect(error?.code).toBe("P0004");
      expect(error?.message).toMatch(/already has applied rows/i);
      expect(await appliedRowCount(batchB)).toBe(0);
    });

    it("normalises every digest namespace to the same underlying file", async () => {
      // Each of these is a DIFFERENT content_sha256 but the SAME file. The
      // barrier must see through all of them, including a version number no
      // code has written yet: the readers generalise over [0-9]+, so a future
      // overrides-v9 must not silently escape enforcement.
      const namespaces = ["overrides-v1", "overrides-v2", "overrides-v3", "overrides-v4", "overrides-v9"];

      for (const namespace of namespaces) {
        const digest = fileDigest();
        const applied = await makeBatch(digest);
        await apply(applied);

        const sibling = await makeBatch(`${namespace}:${OVERRIDES_COMPONENT}:${digest}`);
        const { error } = await directApply(sibling);

        expect(error?.code, `${namespace} escaped the barrier`).toBe("P0004");
      }
    });

    it("does not block a DIFFERENT file in the same tenant", async () => {
      // Named for exactly what it exercises. The cross-tenant case is covered
      // by the lock key and the barrier predicate both including restaurant_id,
      // but this suite has one tenant and does not demonstrate it.
      const applied = await makeBatch(fileDigest());
      await apply(applied);

      // Different file entirely: must apply normally.
      const unrelated = await makeBatch(fileDigest());
      const { error } = await directApply(unrelated);
      expect(error).toBeNull();
      expect(await appliedRowCount(unrelated)).toBe(1);
    });

    it("REFUSES to create a new batch with a null or malformed digest", async () => {
      // 0128 skips rows whose digest cannot be normalised to a file identity,
      // on the understanding that such rows are historic pre-0103 leftovers.
      // An audit showed that was false: create_import_batch takes an
      // unvalidated `p_content_sha256 default null` and is granted to
      // `authenticated`, which also holds direct insert/update on the table,
      // so a caller could MANUFACTURE two unlockable batches for one file and
      // walk straight past the barrier. 0129 makes that state uncreatable.
      const rejected: Array<string | null> = [
        null,
        "not-a-digest",
        "overrides-v1:tooshort:alsoshort",
        "ABCDEF0123456789".repeat(4), // uppercase: outside the ^[0-9a-f]{64}$ grammar
      ];

      for (const digest of rejected) {
        const { error } = await user.client
          .from("import_batches")
          .insert({
            restaurant_id: user.restaurantId,
            created_by: userId,
            filename: "hardening.csv",
            total_rows: 1,
            content_sha256: digest,
          })
          .select("id")
          .single();

        // P0005 from the guard trigger, which is table machinery, not a policy:
        // it fires for this member as for every other role.
        expect(error?.code, `digest ${String(digest)} was accepted`).toBe("P0005");
      }
    });

    it("REFUSES to attach new rows to a batch with no normalisable digest", async () => {
      // The second half of the bypass. A grandfathered parent stays unlockable
      // forever, so attaching fresh rows to one and applying it would walk past
      // the barrier without ever inserting or updating a PARENT. There is no way
      // to create such a parent any more, so this reaches for the same guard
      // from the other side: a batch id that does not resolve to a normalisable
      // digest at all.
      const { error } = await user.client.from("import_batch_rows").insert({
        batch_id: "00000000-0000-0000-0000-000000000000",
        restaurant_id: user.restaurantId,
        row_number: 1,
        raw: { producer: "Orphan", name: "Orphan Wine" },
      });

      expect(error?.code).toBe("P0007");
    });

    it("REFUSES to repoint an existing batch at another file's digest", async () => {
      // The constraint alone still permits rewriting one VALID digest into a
      // DIFFERENT valid one, which defeats the lock just as effectively: point
      // batch A at file B's identity and the two stop contending.
      const batchId = await makeBatch(fileDigest());

      const { error } = await user.client
        .from("import_batches")
        .update({ content_sha256: fileDigest() })
        .eq("id", batchId);

      expect(error?.code).toBe("P0005");
    });

    it("lets repeated chunk calls drain ONE batch without self-conflict", async () => {
      // Each chunk call is its own RPC and therefore its own TRANSACTION: each
      // call takes the lock, does its work, and releases it at commit. What must
      // hold is that the sibling check excludes the batch itself, so draining
      // never refuses itself partway through. A chunk of two over five rows
      // forces at least three calls.
      const batchId = await makeBatch(fileDigest(), 5);

      let calls = 0;
      let eligible = -1;
      for (let i = 0; i < 10; i++) {
        const { error } = await directApply(batchId, 2);
        expect(error).toBeNull();
        calls += 1;
        const { data, error: countError } = await user.client.rpc("count_import_batch_rows", { p_batch_id: batchId });
        expect(countError).toBeNull();
        eligible = ((data ?? []) as Array<{ eligible_not_applied: number }>)[0]?.eligible_not_applied ?? -1;
        if (eligible === 0) break;
      }

      expect(eligible).toBe(0);
      expect(calls).toBeGreaterThanOrEqual(3);
      expect(await appliedRowCount(batchId)).toBe(5);
    });

    it("lets a sibling apply once the first batch is reverted", async () => {
      const digest = fileDigest();
      const batchA = await makeBatch(digest);
      const batchB = await makeBatch(`overrides-v2:${OVERRIDES_COMPONENT}:${digest}`);

      await apply(batchA);
      expect((await directApply(batchB)).error?.code).toBe("P0004");

      // Reverting A releases the file: revert marks A's rows non-applied, so
      // the barrier's `apply_status = 'applied'` predicate no longer matches.
      const reverted = await user.client.rpc("revert_import_batch", { p_batch_id: batchA });
      expect(reverted.error).toBeNull();
      expect(reverted.data).toBe(1);

      const { error } = await directApply(batchB);
      expect(error).toBeNull();
      expect(await appliedRowCount(batchB)).toBe(1);
    });

    it("produces exactly one winner when two siblings apply concurrently", async () => {
      // Both calls go out together in independent transactions, so they CAN
      // contend for the advisory lock. The loser either waits and then sees the
      // winner's committed rows, or finds them already there: either way it
      // must refuse. What must NEVER happen is both succeeding.
      //
      // HONEST LIMIT: this proves the barrier as a WHOLE, not the advisory lock
      // in isolation. Nothing here forces both transactions to sit inside the
      // check simultaneously, so a build with the lock removed but the
      // under-lock `exists` retained can still pass whenever one call commits
      // before the other reaches the check. Isolating it needs two transactions
      // held open across the check, which this REST-client harness cannot express.
      const digest = fileDigest();
      const batchA = await makeBatch(digest);
      const batchB = await makeBatch(`overrides-v3:${OVERRIDES_COMPONENT}:${digest}`);

      const [resultA, resultB] = await Promise.all([directApply(batchA), directApply(batchB)]);

      const errors = [resultA.error, resultB.error].filter(Boolean);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.code).toBe("P0004");

      const totalApplied = (await appliedRowCount(batchA)) + (await appliedRowCount(batchB));
      expect(totalApplied).toBe(1);
    });
  });

  // 0127: deterministic tie-break
  describe("0127: match_lwin breaks exact score ties deterministically", () => {
    const producer = "Chateau Determinism";
    const displayName = "Chateau Determinism Grand Vin";
    // Inserted high-then-low so insertion order is the OPPOSITE of the required
    // answer: a test that passed merely because Postgres happened to return
    // insertion order would still fail here.
    const higherId = "999999398";
    const lowerId = "999999301";

    beforeAll(() => {
      live?.insert("lwin_catalog", "lwin_id", [
        { lwin_id: higherId, display_name: displayName, producer },
        { lwin_id: lowerId, display_name: displayName, producer },
      ]);
    });

    it("always returns the lowest lwin_id among equally-scoring rows", async () => {
      // Identical producer AND display_name means identical similarity on both
      // terms, so the two rows score EXACTLY equal: the tie 0078 left open.
      for (let i = 0; i < 8; i++) {
        const { data, error } = await user.client.rpc("match_lwin", { p_producer: producer, p_name: displayName });
        expect(error).toBeNull();
        const rows = (data ?? []) as Array<{ lwin_id: string }>;
        expect(rows[0]?.lwin_id).toBe(lowerId);
      }
    });

    it("gives match_lwin_bulk the same winner, since it delegates to match_lwin", async () => {
      // The import path reaches the catalogue through _bulk, never match_lwin
      // directly, so the fix is only worth anything if it is inherited here.
      const { data, error } = await user.client.rpc("match_lwin_bulk", {
        p_queries: [{ idx: 0, producer, name: displayName }],
      });
      expect(error).toBeNull();
      const rows = (data ?? []) as Array<{ lwin_id: string | null }>;
      expect(rows[0]?.lwin_id).toBe(lowerId);
    });
  });
});
