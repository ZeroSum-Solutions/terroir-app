import { describe, expect, it } from "vitest";

import { canonicalCountPayload, createCountCommand } from "./count-command";
import { confirmCountDraft, countDraftKey, freezeCountDraft, readCountDraft, retainCountOutcome } from "./count-draft";
import { bottle, id, scope, TestStorage } from "./fixtures.test-helper";

const command = (targetRemainingMl = 390) => createCountCommand(id(30), scope, [
  { bottleId: bottle.bottleId, expectedVersion: 3, targetRemainingMl, note: "Measured" },
], [bottle]);
const receipt = () => ({ version: 1, kind: "physical_count", ...scope,
  operationKey: id(30), canonicalPayload: canonicalCountPayload(command()), replayed: false,
  entries: [{ entryOrdinal: 0, eventId: id(31), postState: { ...bottle, remainingMl: 390, stateVersion: 4 } }],
});

describe("frozen exact-scope count drafts", () => {
  it("freezes before submission and retains the exact operation across reload", () => {
    const storage = new TestStorage();
    expect(freezeCountDraft(storage, command(), 1000).ok).toBe(true);
    expect(readCountDraft(storage, scope, id(30))).toMatchObject({ ok: true,
      draft: { command: command(), canonicalPayload: canonicalCountPayload(command()), status: "prepared" } });
    expect(freezeCountDraft(storage, command(), 2000)).toEqual(readCountDraft(storage, scope, id(30)));
  });

  it.each(["uncertain", "stale", "conflict"] as const)("retains %s without time-based disposal", (status) => {
    const storage = new TestStorage();
    freezeCountDraft(storage, command(), 1000);
    expect(retainCountOutcome(storage, command(), status, 1_900_000_000_000)).toMatchObject({ ok: true, draft: { status } });
    expect(readCountDraft(storage, scope, id(30))).toMatchObject({ ok: true, draft: { status } });
    expect(storage.length).toBe(1);
  });

  it("never replaces a frozen payload under the same operation key", () => {
    const storage = new TestStorage();
    freezeCountDraft(storage, command(), 1000);
    const retained = storage.getItem(countDraftKey(scope, id(30)));
    expect(freezeCountDraft(storage, command(380), 2000)).toEqual({ ok: false, reason: "collision" });
    expect(retainCountOutcome(storage, command(380), "uncertain", 2000)).toEqual({ ok: false, reason: "collision" });
    expect(storage.getItem(countDraftKey(scope, id(30)))).toBe(retained);
  });

  it("requires a receipt for confirmation and preserves definitive failure over a later uncertain response", () => {
    const storage = new TestStorage();
    freezeCountDraft(storage, command(), 1000);
    expect(retainCountOutcome(storage, command(), "confirmed" as "uncertain", 2000))
      .toEqual({ ok: false, reason: "corrupt" });
    retainCountOutcome(storage, command(), "stale", 2000);
    expect(retainCountOutcome(storage, command(), "uncertain", 2500)).toMatchObject({ ok: true, draft: { status: "stale" } });
  });

  it.each(["actorId", "tenantId", "venueId"] as const)("denies a cached draft copied to another %s", (field) => {
    const storage = new TestStorage();
    freezeCountDraft(storage, command(), 1000);
    const other = { ...scope, [field]: id(99) };
    expect(readCountDraft(storage, other, id(30))).toEqual({ ok: false, reason: "missing" });
    storage.setItem(countDraftKey(other, id(30)), storage.getItem(countDraftKey(scope, id(30)))!);
    expect(readCountDraft(storage, other, id(30))).toEqual({ ok: false, reason: "context_mismatch" });
  });

  it("preserves uncertain data after a mismatched receipt and requires exact confirmation", () => {
    const storage = new TestStorage();
    freezeCountDraft(storage, command(), 1000);
    retainCountOutcome(storage, command(), "uncertain", 1500);
    expect(confirmCountDraft(storage, command(), { ...receipt(), tenantId: id(99) }, 2000))
      .toEqual({ ok: false, reason: "corrupt" });
    expect(readCountDraft(storage, scope, id(30))).toMatchObject({ ok: true, draft: { status: "uncertain" } });
    expect(confirmCountDraft(storage, command(), receipt(), 2000)).toMatchObject({ ok: true, draft: { status: "confirmed" } });
    expect(retainCountOutcome(storage, command(), "uncertain", 2500)).toMatchObject({ ok: true, draft: { status: "confirmed" } });
    expect(storage.length).toBe(1);
  });

  it("rejects malformed JSON and changed canonical evidence", () => {
    const storage = new TestStorage();
    storage.setItem(countDraftKey(scope, id(30)), "{");
    expect(readCountDraft(storage, scope, id(30))).toEqual({ ok: false, reason: "corrupt" });
    storage.values.clear();
    freezeCountDraft(storage, command(), 1000);
    const value = JSON.parse(storage.getItem(countDraftKey(scope, id(30)))!);
    storage.setItem(countDraftKey(scope, id(30)), JSON.stringify({ ...value, canonicalPayload: "{}" }));
    expect(readCountDraft(storage, scope, id(30))).toEqual({ ok: false, reason: "corrupt" });
  });

  it("denies unavailable storage, failed writes and unverified readback", () => {
    const storage = new TestStorage();
    expect(freezeCountDraft(null, command(), 1000)).toEqual({ ok: false, reason: "unavailable" });
    storage.writeMode = "throw";
    expect(freezeCountDraft(storage, command(), 1000)).toEqual({ ok: false, reason: "unavailable" });
    storage.writeMode = "drop";
    expect(freezeCountDraft(storage, command(), 1000)).toEqual({ ok: false, reason: "readback" });
    storage.readFails = true;
    expect(readCountDraft(storage, scope, id(30))).toEqual({ ok: false, reason: "unavailable" });
  });

  it("does not discard the uncertain attempt when confirmation readback fails", () => {
    const storage = new TestStorage();
    freezeCountDraft(storage, command(), 1000);
    retainCountOutcome(storage, command(), "uncertain", 1500);
    storage.writeMode = "drop";
    expect(confirmCountDraft(storage, command(), receipt(), 2000)).toEqual({ ok: false, reason: "readback" });
    expect(readCountDraft(storage, scope, id(30))).toMatchObject({ ok: true, draft: { status: "uncertain" } });
  });
});
