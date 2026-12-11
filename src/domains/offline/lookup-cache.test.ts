import { describe, expect, it } from "vitest";

import { id, scope, stockRow, TestStorage } from "@/domains/custody/fixtures.test-helper";
import {
  createOfflineLookupProjection, offlineLookupKey, OFFLINE_LOOKUP_MAX_AGE_MS,
  purgeOfflineLookupOnSessionBoundary, readOfflineLookup, storeOfflineLookup,
} from "./lookup-cache";

const now = 1_700_000_000_000;
const session = { ...scope, sessionId: id(20) };
const projection = () => createOfflineLookupProjection({
  session, issuedAtMs: now, asOfMs: now - 1000, expiresAtMs: now + 60 * 60 * 1000,
  rows: [{ ...stockRow, cost: { costMinor: "4500" }, capabilities: ["owner"], actors: [{ id: id(99) }] }],
});

describe("cost-free scoped offline lookup", () => {
  it("stores and reads only the allowlisted dated lookup projection", () => {
    const storage = new TestStorage();
    expect(storeOfflineLookup(storage, projection(), session, now)).toEqual({ ok: true });
    expect(readOfflineLookup(storage, session, now + 100)).toEqual({ status: "available", scope,
      asOfMs: now - 1000, expiresAtMs: now + 60 * 60 * 1000, rows: [stockRow] });
    expect(storage.getItem(offlineLookupKey(scope))).not.toMatch(/cost|capabilities|actors/);
  });

  it("denies expiry exactly at the boundary and a lease beyond 12 hours", () => {
    const maximum = createOfflineLookupProjection({ session, issuedAtMs: now, asOfMs: now,
      expiresAtMs: now + OFFLINE_LOOKUP_MAX_AGE_MS, rows: [stockRow] });
    const storage = new TestStorage();
    storeOfflineLookup(storage, maximum, session, now);
    expect(readOfflineLookup(storage, session, maximum.expiresAtMs - 1).status).toBe("available");
    expect(readOfflineLookup(storage, session, maximum.expiresAtMs)).toEqual({ status: "denied", reason: "expired" });
    expect(() => createOfflineLookupProjection({ ...maximum, rows: [stockRow], expiresAtMs: maximum.expiresAtMs + 1 })).toThrow();
  });

  it("also bounds snapshot age rather than refreshing an ancient projection with a new lease", () => {
    expect(() => createOfflineLookupProjection({ session, issuedAtMs: now, asOfMs: now - OFFLINE_LOOKUP_MAX_AGE_MS,
      expiresAtMs: now + 1, rows: [stockRow] })).toThrow();
    expect(() => createOfflineLookupProjection({ session, issuedAtMs: now, asOfMs: now + 1,
      expiresAtMs: now + 100, rows: [stockRow] })).toThrow();
  });

  it.each(["actorId", "tenantId", "venueId", "sessionId"] as const)("denies reuse by another %s", (field) => {
    const storage = new TestStorage();
    storeOfflineLookup(storage, projection(), session, now);
    const other = { ...session, [field]: id(99) };
    if (field !== "sessionId") {
      const otherScope = { actorId: other.actorId, tenantId: other.tenantId, venueId: other.venueId };
      storage.setItem(offlineLookupKey(otherScope), storage.getItem(offlineLookupKey(scope))!);
    }
    expect(readOfflineLookup(storage, other, now + 1)).toEqual({ status: "denied", reason: "session_mismatch" });
  });

  it("requires a current session and does not recover identity/capabilities from a cache", () => {
    const storage = new TestStorage();
    storeOfflineLookup(storage, projection(), session, now);
    expect(readOfflineLookup(storage, null, now + 1)).toEqual({ status: "denied", reason: "session_mismatch" });
    const contaminated = { ...projection(), capabilities: ["can_receive"] };
    expect(storeOfflineLookup(storage, contaminated, session, now + 1)).toEqual({ ok: false, reason: "invalid_projection" });
  });

  it("denies clock rollback against persisted last-read time, including a new write", () => {
    const storage = new TestStorage();
    storeOfflineLookup(storage, projection(), session, now);
    expect(readOfflineLookup(storage, session, now + 200).status).toBe("available");
    expect(readOfflineLookup(storage, session, now + 100)).toEqual({ status: "denied", reason: "clock_rollback" });
    expect(storeOfflineLookup(storage, projection(), session, now + 100)).toEqual({ ok: false, reason: "clock_rollback" });
  });

  it("rejects hidden fields and wrong-venue nested stock in stored projections", () => {
    const storage = new TestStorage();
    storeOfflineLookup(storage, projection(), session, now);
    const original = JSON.parse(storage.getItem(offlineLookupKey(scope))!);
    storage.setItem(offlineLookupKey(scope), JSON.stringify({ ...original, projection: {
      ...original.projection, rows: [{ ...stockRow, sourceJson: { cost: "private" } }],
    } }));
    expect(readOfflineLookup(storage, session, now + 1)).toEqual({ status: "denied", reason: "invalid_projection" });
    expect(() => createOfflineLookupProjection({ session, issuedAtMs: now, asOfMs: now, expiresAtMs: now + 100,
      rows: [{ ...stockRow, venueId: id(99) }] })).toThrow("scope_mismatch");
  });

  it("denies missing/throwing storage and failed write/readback", () => {
    const storage = new TestStorage();
    expect(readOfflineLookup(null, session, now)).toEqual({ status: "denied", reason: "storage_failure" });
    expect(storeOfflineLookup(null, projection(), session, now)).toEqual({ ok: false, reason: "storage_failure" });
    storage.writeMode = "drop";
    expect(storeOfflineLookup(storage, projection(), session, now)).toEqual({ ok: false, reason: "storage_failure" });
    storage.writeMode = "normal";
    storeOfflineLookup(storage, projection(), session, now);
    storage.writeMode = "drop";
    expect(readOfflineLookup(storage, session, now + 1)).toEqual({ status: "denied", reason: "storage_failure" });
    storage.readFails = true;
    expect(readOfflineLookup(storage, session, now)).toEqual({ status: "denied", reason: "storage_failure" });
  });

  it("purges only lookup records across actors on session boundaries; purge failures deny completion", () => {
    const storage = new TestStorage();
    storeOfflineLookup(storage, projection(), session, now);
    storage.setItem("unrelated", "keep");
    expect(purgeOfflineLookupOnSessionBoundary(storage)).toBe(true);
    expect(storage.getItem(offlineLookupKey(scope))).toBeNull();
    expect(storage.getItem("unrelated")).toBe("keep");
    storeOfflineLookup(storage, projection(), session, now);
    storage.removeFails = true;
    expect(purgeOfflineLookupOnSessionBoundary(storage)).toBe(false);
    expect(readOfflineLookup(storage, { ...session, sessionId: id(99) }, now + 1))
      .toEqual({ status: "denied", reason: "session_mismatch" });
  });
});
