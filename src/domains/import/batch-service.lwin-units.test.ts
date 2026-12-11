// LWIN canonicalizers and vetoes, applyImportBatchChunk,
// findSiblingWithAppliedRows and resolveImportBatchRow.
// Split out of batch-service.test.ts. Shared fixtures live in
// batch-service.helpers.ts.

import { describe, expect, it, vi } from "vitest";
import {
  applyImportBatchChunk,
  applyLwinApprovalVeto,
  applyLwinRejections,
  canonicalizeApprovedLwinRows,
  canonicalizeConfirmExtras,
  canonicalizeConfirmExtrasV3,
  canonicalizeRejectedLwinRows,
  canonicalizeRowOverrides,
  findSiblingWithAppliedRows,
  resolveImportBatchRow,
} from "./batch-service";
import { makeRpc } from "./batch-service.fakes";
import { RESTAURANT_ID, USER_ID, BATCH_ID, matchedRow } from "./batch-service.helpers";

describe("applyLwinRejections", () => {
  it("returns the SAME array reference for an empty rejection set", () => {
    const rows = [matchedRow()];
    expect(applyLwinRejections(rows, new Set())).toBe(rows);
  });

  it("nulls every LWIN field and sets resolution to pending for a rejected matched row, without mutating the input", () => {
    const rows = [matchedRow()];
    const result = applyLwinRejections(rows, new Set([1]));
    expect(result[0]).toMatchObject({
      lwinStatus: "unmatched",
      lwinId: null,
      lwinScore: null,
      lwinDisplayName: null,
      resolution: "pending",
    });
    expect(rows[0].lwinStatus).toBe("matched");
  });

  it("leaves an already-unmatched row untouched — rejecting a non-match is a no-op", () => {
    const alreadyUnmatched = matchedRow({
      lwinStatus: "unmatched",
      lwinId: null,
      lwinScore: null,
      lwinDisplayName: null,
      resolution: "pending",
    });
    const result = applyLwinRejections([alreadyUnmatched], new Set([1]));
    expect(result[0]).toEqual(alreadyUnmatched);
  });

  it("leaves a row outside the rejected set untouched", () => {
    const rows = [matchedRow({ rowNumber: 1 }), matchedRow({ rowNumber: 2, lwinId: "LWIN002" })];
    const result = applyLwinRejections(rows, new Set([2]));
    expect(result[0].lwinStatus).toBe("matched");
    expect(result[1].lwinStatus).toBe("unmatched");
  });

  it("a rejected row that was also missing cost still needs resolution — costStatus is untouched", () => {
    const rows = [matchedRow({ costStatus: "missing", resolution: "pending" })];
    const result = applyLwinRejections(rows, new Set([1]));
    expect(result[0]).toMatchObject({ costStatus: "missing", resolution: "pending", lwinStatus: "unmatched" });
  });
});

describe("canonicalizeRejectedLwinRows", () => {
  it("returns null for undefined", () => {
    expect(canonicalizeRejectedLwinRows(undefined)).toBeNull();
  });

  it("returns null for an empty array", () => {
    expect(canonicalizeRejectedLwinRows([])).toBeNull();
  });

  it("sorts numerically and dedupes, regardless of input order", () => {
    const a = canonicalizeRejectedLwinRows(["10", "2", "2"]);
    const b = canonicalizeRejectedLwinRows(["2", "10"]);
    expect(a).toBe(b);
    expect(a).toBe(JSON.stringify([2, 10]));
  });
});

describe("canonicalizeConfirmExtras", () => {
  it("folds both extras into one deterministic blob, with a fixed key order", () => {
    const overridesJson = canonicalizeRowOverrides({ "1": { quantity: "6" } });
    const rejectedJson = canonicalizeRejectedLwinRows(["2"]);
    expect(canonicalizeConfirmExtras(overridesJson, rejectedJson)).toBe(
      JSON.stringify({ overrides: [[1, [["quantity", "6"]]]], rejectedLwinRows: [2] }),
    );
  });

  it("represents a missing extra as null, not an absent key", () => {
    const rejectedJson = canonicalizeRejectedLwinRows(["3"]);
    expect(canonicalizeConfirmExtras(null, rejectedJson)).toBe(
      JSON.stringify({ overrides: null, rejectedLwinRows: [3] }),
    );
  });
});

// BLOCK 2 (Sol audit round 3, finding 2) — canonicalizeApprovedLwinRows.
describe("canonicalizeApprovedLwinRows", () => {
  it("returns null for undefined", () => {
    expect(canonicalizeApprovedLwinRows(undefined)).toBeNull();
  });

  it("returns null for an empty object", () => {
    expect(canonicalizeApprovedLwinRows({})).toBeNull();
  });

  it("sorts by row number regardless of input key order", () => {
    const a = canonicalizeApprovedLwinRows({ "10": "LWIN010", "2": "LWIN002" });
    const b = canonicalizeApprovedLwinRows({ "2": "LWIN002", "10": "LWIN010" });
    expect(a).toBe(b);
    expect(a).toBe(JSON.stringify([[2, "LWIN002"], [10, "LWIN010"]]));
  });

  it("drops a malformed row key (non-positive-integer) rather than throwing", () => {
    expect(canonicalizeApprovedLwinRows({ "0": "LWIN000", "-1": "LWIN-1", "1": "LWIN001" })).toBe(
      JSON.stringify([[1, "LWIN001"]]),
    );
  });

  it("drops an empty-string lwin_id value", () => {
    expect(canonicalizeApprovedLwinRows({ "1": "" })).toBeNull();
  });

  it("last-write-wins for a duplicate numeric row key (e.g. '1' and '01' both present)", () => {
    // Object literals can't actually carry both "1" and "01" as distinct
    // keys pointing at the SAME numeric row number in normal JS — this
    // pins the documented behavior via Object.fromEntries, which preserves
    // insertion order the same way a parsed JSON object would.
    const input = Object.fromEntries([["1", "LWIN-FIRST"], ["01", "LWIN-SECOND"]]);
    expect(canonicalizeApprovedLwinRows(input)).toBe(JSON.stringify([[1, "LWIN-SECOND"]]));
  });
});

// BLOCK 2 — canonicalizeConfirmExtrasV3, the 3-key (overrides,
// rejectedLwinRows, approvedLwinRows) sibling of canonicalizeConfirmExtras.
describe("canonicalizeConfirmExtrasV3", () => {
  it("folds all three extras into one deterministic blob, with a fixed key order", () => {
    const overridesJson = canonicalizeRowOverrides({ "1": { quantity: "6" } });
    const rejectedJson = canonicalizeRejectedLwinRows(["2"]);
    const approvedJson = canonicalizeApprovedLwinRows({ "3": "LWIN003" });
    expect(canonicalizeConfirmExtrasV3(overridesJson, rejectedJson, approvedJson)).toBe(
      JSON.stringify({
        overrides: [[1, [["quantity", "6"]]]],
        rejectedLwinRows: [2],
        approvedLwinRows: [[3, "LWIN003"]],
      }),
    );
  });

  it("represents a missing extra as null, not an absent key", () => {
    const approvedJson = canonicalizeApprovedLwinRows({ "1": "LWIN001" });
    expect(canonicalizeConfirmExtrasV3(null, null, approvedJson)).toBe(
      JSON.stringify({ overrides: null, rejectedLwinRows: null, approvedLwinRows: [[1, "LWIN001"]] }),
    );
  });
});

// BLOCK 2 — applyLwinApprovalVeto: the fail-safe against match_lwin's
// non-deterministic tie-break (0078_match_lwin_trgm_fastpath.sql). Confirm
// re-derives every row's match from scratch; this pins that a DISAGREEING
// re-match is stamped exactly like a rejection (never persisted), while an
// AGREEING one is left untouched.
//
// BLOCK 1 (round 5 fix) — `hasFullPicture` (3rd argument) now gates
// everything: false reproduces the exact PRE-fix behavior (a row with no
// approval entry is left untouched, unconditionally); true makes "no
// approval entry" fail CLOSED instead, for any row that would actually be
// stamped (matched, score >= LWIN_APPLY_MIN_SCORE) — see this function's
// own comment (batch-service.ts) for the full reasoning.
describe("applyLwinApprovalVeto", () => {
  it("returns the SAME array reference when hasFullPicture is false, regardless of the approval map", () => {
    const rows = [matchedRow()];
    expect(applyLwinApprovalVeto(rows, new Map(), false)).toBe(rows);
    expect(applyLwinApprovalVeto(rows, new Map([[1, "LWIN999"]]), false)).toBe(rows);
  });

  it("leaves a row untouched when the approved id AGREES with the re-derived match (hasFullPicture true)", () => {
    const rows = [matchedRow({ lwinId: "LWIN001" })];
    const result = applyLwinApprovalVeto(rows, new Map([[1, "LWIN001"]]), true);
    expect(result[0]).toEqual(rows[0]);
  });

  it("vetoes (nulls the LWIN link, pending resolution) when the approved id DISAGREES with the re-derived match — a non-deterministic tie resolved differently", () => {
    const rows = [matchedRow({ lwinId: "LWIN999" })];
    const result = applyLwinApprovalVeto(rows, new Map([[1, "LWIN001"]]), true);
    expect(result[0]).toMatchObject({
      lwinStatus: "unmatched",
      lwinId: null,
      lwinScore: null,
      lwinDisplayName: null,
      resolution: "pending",
    });
    // Never mutates the input.
    expect(rows[0].lwinId).toBe("LWIN999");
  });

  // RED before this round's fix (the old 2-argument signature had no way
  // to fail closed here at all): a row absent from the approval map, in
  // full-picture mode, is now vetoed exactly like a disagreeing one — this
  // is the exact re-score exploit BLOCK 1 closes: a row that was unmatched
  // or below-threshold at PREVIEW (so it was never in the operator's
  // approved set to begin with) but re-scores >= LWIN_APPLY_MIN_SCORE by
  // the time confirm re-derives it must not be silently stamped.
  it("vetoes a row with NO approval entry when hasFullPicture is true — the row was never shown to the operator as linking", () => {
    const rows = [matchedRow({ rowNumber: 1, lwinId: "LWIN001" }), matchedRow({ rowNumber: 2, lwinId: "LWIN002" })];
    const result = applyLwinApprovalVeto(rows, new Map([[1, "LWIN001"]]), true);
    // Row 1: present and agreeing -> kept.
    expect(result[0]).toEqual(rows[0]);
    // Row 2: absent from the approval map -> vetoed, even though it's a
    // perfectly real, scoring-fine match.
    expect(result[1]).toMatchObject({
      lwinStatus: "unmatched",
      lwinId: null,
      lwinScore: null,
      lwinDisplayName: null,
      resolution: "pending",
    });
    expect(rows[1].lwinStatus).toBe("matched");
  });

  it("leaves a row with NO approval entry untouched when hasFullPicture is false — an older/bare-API client with no visibility data sent at all", () => {
    const rows = [matchedRow({ rowNumber: 1, lwinId: "LWIN001" }), matchedRow({ rowNumber: 2, lwinId: "LWIN002" })];
    const result = applyLwinApprovalVeto(rows, new Map([[1, "LWIN001"]]), false);
    expect(result[0]).toEqual(rows[0]);
    expect(result[1]).toEqual(rows[1]);
  });

  it("never vetoes a below-apply-threshold matched row even in full-picture mode — 0108 never stamps it regardless, and vetoing here would wrongly flip its resolution from 'auto' to 'pending' (BLOCK 3's own contract)", () => {
    const rows = [matchedRow({ rowNumber: 1, lwinId: "LWIN001", lwinScore: 0.31, resolution: "auto" })];
    const result = applyLwinApprovalVeto(rows, new Map(), true);
    expect(result[0]).toEqual(rows[0]);
  });

  it("is a no-op on an already-unmatched row (e.g. one a rejection already nulled out) — never double-processed", () => {
    const alreadyUnmatched = matchedRow({
      lwinStatus: "unmatched",
      lwinId: null,
      lwinScore: null,
      lwinDisplayName: null,
      resolution: "pending",
    });
    const result = applyLwinApprovalVeto([alreadyUnmatched], new Map([[1, "LWIN001"]]), true);
    expect(result[0]).toEqual(alreadyUnmatched);
  });
});

describe("applyImportBatchChunk", () => {
  it("calls the chunk RPC and recomputes batch status via count_import_batch_rows (C03: replaces the old uncapped .select())", async () => {
    const statusUpdates: string[] = [];
    const supabase = {
      rpc: makeRpc({
        apply_import_batch_chunk: () => ({
          data: [{ row_id: "r1", row_number: 1, outcome: "applied", inventory_item_id: "inv1", error_message: null }],
          error: null,
        }),
        count_import_batch_rows: () => ({
          data: [{ total: 1, applied: 1, excluded: 0, pending: 0, eligible_not_applied: 0 }],
          error: null,
        }),
      }),
      from: vi.fn((table: string) => {
        if (table === "import_batches") {
          return {
            update: (patch: { status: string }) => {
              statusUpdates.push(patch.status);
              return { eq: () => ({ neq: async () => ({ error: null }) }) };
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      }),
    };

    const result = await applyImportBatchChunk(supabase as never, BATCH_ID);
    expect(supabase.rpc).toHaveBeenCalledWith("apply_import_batch_chunk", expect.objectContaining({ p_batch_id: BATCH_ID }));
    expect(supabase.rpc).toHaveBeenCalledWith("count_import_batch_rows", { p_batch_id: BATCH_ID });
    expect(result.processed).toEqual([
      { rowId: "r1", rowNumber: 1, outcome: "applied", inventoryItemId: "inv1", errorMessage: null },
    ]);
    expect(result.status).toBe("completed");
    expect(statusUpdates).toEqual(["completed"]);
  });
});

// Round-10 audit BLOCK 1's replacement enforcement point: reconciliation no
// longer has any destructive authority (see the "reconciliation is
// non-destructive" describe above), so the real "at most one applied batch
// per underlying file" invariant is enforced HERE instead — a pure READ,
// run immediately before a chunk is allowed to apply (the apply route).
describe("findSiblingWithAppliedRows", () => {
  function fakeSiblingAppliedTable(
    returnRows: { id: string; content_sha256: string | null }[],
    opts: { injectError?: { code: string; message: string } } = {},
  ) {
    const calls: { method: string; args: unknown[] }[] = [];
    const builder = {
      select: (...args: unknown[]) => {
        calls.push({ method: "select", args });
        return builder;
      },
      eq: (...args: unknown[]) => {
        calls.push({ method: "eq", args });
        return builder;
      },
      neq: (...args: unknown[]) => {
        calls.push({ method: "neq", args });
        return builder;
      },
      or: (...args: unknown[]) => {
        calls.push({ method: "or", args });
        return builder;
      },
      limit: (...args: unknown[]) => {
        calls.push({ method: "limit", args });
        return builder;
      },
      then: (resolve: (value: { data: unknown; error: unknown }) => void) => {
        if (opts.injectError) {
          resolve({ data: null, error: opts.injectError });
          return;
        }
        resolve({ data: returnRows, error: null });
      },
    };
    const from = vi.fn((table: string) => {
      if (table !== "import_batches") throw new Error(`unexpected table ${table}`);
      return builder;
    });
    return { from, calls };
  }

  it("returns conflictBatchId: null without ever querying the database when contentSha256 doesn't parse to a well-formed file digest", async () => {
    const { from, calls } = fakeSiblingAppliedTable([]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, null);
    expect(result).toEqual({ ok: true, conflictBatchId: null });
    expect(calls).toHaveLength(0);
  });

  it("returns conflictBatchId: null when no sibling has an applied row", async () => {
    const { from } = fakeSiblingAppliedTable([]);
    const fileHex = "a".repeat(64);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(result).toEqual({ ok: true, conflictBatchId: null });
  });

  it("returns the sibling's id when a bare-digest sibling has an applied row", async () => {
    const fileHex = "a".repeat(64);
    const { from } = fakeSiblingAppliedTable([{ id: "sibling-1", content_sha256: fileHex }]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(result).toEqual({ ok: true, conflictBatchId: "sibling-1" });
  });

  it("returns the sibling's id when a namespaced overrides-digest sibling for the SAME underlying file has an applied row", async () => {
    const fileHex = "a".repeat(64);
    const { from } = fakeSiblingAppliedTable([
      { id: "sibling-overridden", content_sha256: `overrides-v1:${"b".repeat(64)}:${fileHex}` },
    ]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(result).toEqual({ ok: true, conflictBatchId: "sibling-overridden" });
  });

  // Sol audit round 3, WARN 6: the sibling-reader test above only ever
  // exercised a v1 (overrides-only) namespaced digest — an isWellFormedDigestForFile
  // regression that stopped recognizing v2 (rejections-bearing) or v3
  // (approved-match-bearing, BLOCK 2) digests as this same underlying file
  // would silently defeat the apply-time sibling-conflict guard for
  // exactly the confirms these two features add, with nothing here to
  // catch it. Pinned for both namespaces this codebase actually writes.
  it("returns the sibling's id when a v2 (rejections-bearing) namespaced sibling for the SAME underlying file has an applied row", async () => {
    const fileHex = "a".repeat(64);
    const { from } = fakeSiblingAppliedTable([
      { id: "sibling-rejected", content_sha256: `overrides-v2:${"c".repeat(64)}:${fileHex}` },
    ]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(result).toEqual({ ok: true, conflictBatchId: "sibling-rejected" });
  });

  it("returns the sibling's id when a v3 (approved-match-bearing, BLOCK 2) namespaced sibling for the SAME underlying file has an applied row", async () => {
    const fileHex = "a".repeat(64);
    const { from } = fakeSiblingAppliedTable([
      { id: "sibling-approved", content_sha256: `overrides-v3:${"d".repeat(64)}:${fileHex}` },
    ]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(result).toEqual({ ok: true, conflictBatchId: "sibling-approved" });
  });

  // WARN (BLOCK 1, round 5 fix): the v4 (approved-match-bearing but empty)
  // counterpart to the v3 test above — same generalize-correctly guarantee,
  // now pinned for the new tier too.
  it("returns the sibling's id when a v4 (approved-match-bearing but empty, BLOCK 1 round 5) namespaced sibling for the SAME underlying file has an applied row", async () => {
    const fileHex = "a".repeat(64);
    const { from } = fakeSiblingAppliedTable([
      { id: "sibling-approved-empty", content_sha256: `overrides-v4:${"2".repeat(64)}:${fileHex}` },
    ]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(result).toEqual({ ok: true, conflictBatchId: "sibling-approved-empty" });
  });

  // Mirrors isWellFormedDigestForFile's own malformed-content_sha256 test —
  // a value that merely satisfies the LIKE pattern as a substring is never
  // treated as a real match.
  it("never treats a malformed multi-colon content_sha256 as a match, even though it satisfies the LIKE pattern", async () => {
    const fileHex = "a".repeat(64);
    const { from } = fakeSiblingAppliedTable([
      { id: "malformed-sibling", content_sha256: `overrides-v1:extra:garbage:${fileHex}` },
    ]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(result).toEqual({ ok: true, conflictBatchId: null });
  });

  // Sol audit round 3, WARN 6: the tests above all pass a BARE fileHex as
  // findSiblingWithAppliedRows' own contentSha256 parameter — none ever
  // exercised extractFileDigestHex's NAMESPACED-parsing branch (the one a
  // real caller hits whenever THIS confirm itself carries overrides/
  // rejections/an approved-match set, so its own just-computed
  // content_sha256 is v1/v2/v3-namespaced, not bare). A regression that
  // stopped extracting the trailing file digest from a v2/v3 value would
  // make this whole check silently no-op (fileDigestHex ends up null,
  // "conflictBatchId: null" — see the early-return test above) for every
  // confirm that isn't a bare re-upload, with nothing here to catch it.
  it("still finds a bare-digest sibling when THIS confirm's own contentSha256 is itself v2-namespaced (extractFileDigestHex's namespaced-parsing branch)", async () => {
    const fileHex = "a".repeat(64);
    const namespacedContentSha256 = `overrides-v2:${"c".repeat(64)}:${fileHex}`;
    const { from } = fakeSiblingAppliedTable([{ id: "sibling-1", content_sha256: fileHex }]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, namespacedContentSha256);
    expect(result).toEqual({ ok: true, conflictBatchId: "sibling-1" });
  });

  // WARN (BLOCK 1, round 5 fix): the v3 and v4 counterparts to the
  // v2-namespaced test above — nothing previously exercised
  // extractFileDigestHex's namespaced-parsing branch for either of these
  // two tiers specifically.
  it("still finds a bare-digest sibling when THIS confirm's own contentSha256 is itself v3-namespaced", async () => {
    const fileHex = "a".repeat(64);
    const namespacedContentSha256 = `overrides-v3:${"d".repeat(64)}:${fileHex}`;
    const { from } = fakeSiblingAppliedTable([{ id: "sibling-1", content_sha256: fileHex }]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, namespacedContentSha256);
    expect(result).toEqual({ ok: true, conflictBatchId: "sibling-1" });
  });

  it("still finds a bare-digest sibling when THIS confirm's own contentSha256 is itself v4-namespaced", async () => {
    const fileHex = "a".repeat(64);
    const namespacedContentSha256 = `overrides-v4:${"3".repeat(64)}:${fileHex}`;
    const { from } = fakeSiblingAppliedTable([{ id: "sibling-1", content_sha256: fileHex }]);
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, namespacedContentSha256);
    expect(result).toEqual({ ok: true, conflictBatchId: "sibling-1" });
  });

  it("excludes this batch's own id from the lookup", async () => {
    const fileHex = "a".repeat(64);
    const { from, calls } = fakeSiblingAppliedTable([]);
    await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(calls).toContainEqual({ method: "neq", args: ["id", BATCH_ID] });
  });

  it("fails closed with a retryable error when the lookup itself errors", async () => {
    const fileHex = "a".repeat(64);
    const { from } = fakeSiblingAppliedTable([], { injectError: { code: "XX000", message: "connection reset by peer" } });
    const result = await findSiblingWithAppliedRows({ from } as never, RESTAURANT_ID, BATCH_ID, fileHex);
    expect(result).toMatchObject({ ok: false, error: { code: "duplicate_check_failed" } });
  });
});

describe("resolveImportBatchRow", () => {
  function supabaseWithRow(row: { resolution: string; cost_status: string }) {
    const updates: unknown[] = [];
    return {
      updates,
      from: vi.fn((table: string) => {
        if (table === "import_batch_rows") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: "row-1", batch_id: BATCH_ID, ...row },
                    error: null,
                  }),
                }),
              }),
            }),
            update: (patch: unknown) => {
              updates.push(patch);
              return { eq: () => ({ eq: async () => ({ error: null }) }) };
            },
          };
        }
        if (table === "import_batches") {
          return { update: () => ({ eq: () => ({ neq: async () => ({ error: null }) }) }) };
        }
        throw new Error(`unexpected table ${table}`);
      }),
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
  }

  it("requires a non-negative manual unit cost to include a missing-cost row", async () => {
    const supabase = supabaseWithRow({ resolution: "pending", cost_status: "missing" });
    const result = await resolveImportBatchRow(supabase as never, RESTAURANT_ID, USER_ID, "row-1", "include");
    expect(result).toMatchObject({ ok: false, error: { code: "manual_cost_required" } });
    expect(supabase.updates).toHaveLength(0);
  });

  it("includes a missing-cost row once a manual cost is supplied", async () => {
    const supabase = supabaseWithRow({ resolution: "pending", cost_status: "missing" });
    const result = await resolveImportBatchRow(supabase as never, RESTAURANT_ID, USER_ID, "row-1", "include", 19.99);
    expect(result).toEqual({ ok: true });
    expect(supabase.updates[0]).toMatchObject({ resolution: "include", manual_unit_cost: 19.99 });
  });

  it("excludes a row without requiring a manual cost", async () => {
    const supabase = supabaseWithRow({ resolution: "pending", cost_status: "missing" });
    const result = await resolveImportBatchRow(supabase as never, RESTAURANT_ID, USER_ID, "row-1", "exclude");
    expect(result).toEqual({ ok: true });
    expect(supabase.updates[0]).toMatchObject({ resolution: "exclude" });
  });

  it("refuses to resolve a row that isn't pending", async () => {
    const supabase = supabaseWithRow({ resolution: "auto", cost_status: "present" });
    const result = await resolveImportBatchRow(supabase as never, RESTAURANT_ID, USER_ID, "row-1", "exclude");
    expect(result).toMatchObject({ ok: false, error: { code: "not_pending" } });
  });
});
