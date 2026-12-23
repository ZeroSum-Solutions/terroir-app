import { describe, expect, it } from "vitest";
import { safeErrorCode, safeErrorName } from "@/lib/observability/failure-report";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { historyEvent, historyFixture } from "@/domains/custody/bottle-history.test-helper";
import type { BottleHistoryEvent } from "@/domains/custody/bottle-history";
import type { ReceivingDb } from "./receiving-catalog";
import { BottleHistoryUnavailable, projectBottleHistoryEvent, readBottleHistory } from "./bottle-history";
const raw = (event = historyEvent()) => ({ id: event.eventId, operation_key: event.operationKey, owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
  bottle_id: event.bottleId, lot_id: event.lotId, custody_location_id: event.custodyLocationId, event_kind: event.kind, actor_ref: event.actorRef,
  before_state: event.before, after_state: event.after, occurred_at: event.occurredAt, recorded_at: event.recordedAt, reverses_event_id: event.reversesEventId });
function fixture(pages: unknown[], opts: { bottle?: unknown; grants?: unknown[]; error?: unknown; rpcErrorAt?: number } = {}) {
  const calls: [string, string, ...unknown[]][] = []; let page = 0;
  const b = historyFixture().bottle;
  const current = opts.bottle === undefined ? { id: b.bottleId, owner_tenant_id: b.tenantId, venue_id: b.venueId, lot_id: b.lotId, wine_id: b.wineId,
    captured_capacity_ml: b.capturedCapacityMl, remaining_ml: b.remainingMl, state_version: b.stateVersion, status: b.status, retired: false } : opts.bottle;
  const grant = { actor_id: scope.actorId, tenant_id: scope.tenantId, tenant_kind: "business", scope_kind: "venue", venue_id: scope.venueId, can_service: true, revoked_at: null };
  const client = { from(table: string) {
    if (!["physical_bottles", "scope_grants"].includes(table)) throw new Error("Unexpected private/event table read");
    const result = { data: table === "physical_bottles" ? current : opts.grants ?? [grant], error: opts.error ?? null };
    const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "is", "or", "limit", "maybeSingle"]) query[method] = (...args: unknown[]) => { calls.push([table, method, ...args]); return query; };
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve); return query;
  }, rpc(name: string, args: unknown) {
    calls.push([name, "rpc", args]); const index = page++;
    return Promise.resolve({ data: index < pages.length ? pages[index] : [], error: opts.rpcErrorAt === index ? { code: "42501", message: "revoked/private" } : null });
  } } as unknown as ReceivingDb;
  return { calls, client };
}
const args = { p_actor_id: scope.actorId, p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_bottle_id: bottle.bottleId,
  p_after_recorded_at: null, p_after_event_id: null, p_limit: 1000 };
const manyEvents = (count: number): BottleHistoryEvent[] => Array.from({ length: count }, (_, index) => historyEvent(1, {
  eventId: id(1000 + index), operationKey: id(30000 + index), kind: "count" }));

describe("narrow authenticated bottle history read", () => {
  it("validates only safe projected facts and exact scope/bottle", () => {
    expect(projectBottleHistoryEvent(raw(), scope, bottle.bottleId).operationKey).toBe(historyEvent().operationKey);
    for (const value of [{ ...raw(), venue_id: id(99) }, { ...raw(), owner_tenant_id: id(99) }, { ...raw(), operation_key: "bad" }])
      expect(() => projectBottleHistoryEvent(value, scope, bottle.bottleId)).toThrow();
    expect(() => projectBottleHistoryEvent(raw(), scope, id(99))).toThrow();
  });
  it("refuses unexpected private data even if an RPC contract regresses", () => {
    for (const value of [{ ...raw(), canonical_payload: { cost: 999 } }, { ...raw(), source_ref: "private" },
      { ...raw(), before_state: { ...raw().before_state, private_cost: 999 } }, { ...raw(), after_state: { ...raw().after_state, media_url: "private" } }])
      expect(() => projectBottleHistoryEvent(value, scope, bottle.bottleId)).toThrow();
  });
  it("uses the caller-authenticated exact-bottle RPC and fresh service grant without any private table or writer call", async () => {
    const f = fixture([historyFixture().events.map(raw)]); const result = await readBottleHistory(f.client, id(90), scope, bottle.bottleId);
    expect(result.events).toHaveLength(2); expect(result.canService).toBe(true);
    expect(f.calls).toContainEqual(["pilot_read_bottle_history", "rpc", args]);
    expect(f.calls).toContainEqual(["physical_bottles", "eq", "id", bottle.bottleId]);
    expect(f.calls).toContainEqual(["scope_grants", "eq", "actor_id", scope.actorId]);
    expect(f.calls.every(call => !["insert", "update", "delete", "upsert"].includes(call[1]))).toBe(true);
    expect(f.calls.filter(call => call[1] === "rpc").every(call => call[0] === "pilot_read_bottle_history")).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/canonical_payload|source_ref|cost|media_url/);
  });
  it("completes equal-timestamp pages with the full microsecond timestamp and exact event ID", async () => {
    const events = manyEvents(1001), f = fixture([events.slice(0, 1000).map(raw), [raw(events[1000])]]);
    expect((await readBottleHistory(f.client, id(90), scope, bottle.bottleId)).events).toHaveLength(1001);
    expect(f.calls).toContainEqual(["pilot_read_bottle_history", "rpc", { ...args,
      p_after_recorded_at: "2026-10-14T12:00:00.000001Z", p_after_event_id: events[999].eventId }]);
    await expect(readBottleHistory(fixture([events.slice(0, 1000).map(raw), [raw(events[999])]]).client, id(90), scope, bottle.bottleId)).rejects.toThrow();
  });
  it("orders different microseconds within one millisecond without Date precision loss", async () => {
    const first = historyEvent(1, { eventId: id(999) }), second = historyEvent(2, { eventId: id(1) });
    expect((await readBottleHistory(fixture([[raw(first), raw(second)]]).client, id(90), scope, bottle.bottleId)).events.map(e => e.eventId)).toEqual([id(999), id(1)]);
    await expect(readBottleHistory(fixture([[raw(second), raw(first)]]).client, id(90), scope, bottle.bottleId)).rejects.toThrow();
  });
  it("fails the whole read on revocation or malformed second page instead of returning a partial timeline", async () => {
    const events = manyEvents(1000).map(raw);
    await expect(readBottleHistory(fixture([events, []], { rpcErrorAt: 1 }).client, id(90), scope, bottle.bottleId)).rejects.toThrow();
    for (const second of [null, {}, [{ ...raw(), bottle_id: id(99) }]])
      await expect(readBottleHistory(fixture([events, second]).client, id(90), scope, bottle.bottleId)).rejects.toThrow();
  });
  it("refuses oversized pages and whole histories instead of truncating", async () => {
    const events = manyEvents(10001).map(raw);
    await expect(readBottleHistory(fixture([events.slice(0, 1001)]).client, id(90), scope, bottle.bottleId)).rejects.toThrow();
    const pages = Array.from({ length: 10 }, (_, index) => events.slice(index * 1000, (index + 1) * 1000));
    await expect(readBottleHistory(fixture([...pages, [events[10000]]]).client, id(90), scope, bottle.bottleId)).rejects.toThrow();
    expect((await readBottleHistory(fixture([...pages, []]).client, id(90), scope, bottle.bottleId)).events).toHaveLength(10000);
  });
  it("keeps reading past short non-final pages from a lower hosted row cap", async () => {
    const events = manyEvents(30).map(raw);
    const read = await readBottleHistory(fixture([events.slice(0, 10), events.slice(10, 20), events.slice(20), []]).client, id(90), scope, bottle.bottleId);
    expect(read.events).toHaveLength(30);
  });
  it("retains empty and closed/retired history while absent service authority remains read-only", async () => {
    const empty = await readBottleHistory(fixture([[]], { grants: [] }).client, id(90), scope, bottle.bottleId);
    expect(empty.canService).toBe(false); expect(empty.events).toEqual([]);
    const b = historyFixture().bottle, current = { id: b.bottleId, owner_tenant_id: b.tenantId, venue_id: b.venueId, lot_id: b.lotId, wine_id: b.wineId,
      captured_capacity_ml: b.capturedCapacityMl, remaining_ml: 0, state_version: 5, status: "closed", retired: true };
    const closed = await readBottleHistory(fixture([historyFixture().events.map(raw)], { bottle: current, grants: [] }).client, id(90), scope, bottle.bottleId);
    expect(closed.retired).toBe(true); expect(closed.events).toHaveLength(2); expect(closed.bottle.status).toBe("closed");
  });
  it("never substitutes empty history for hidden, foreign, failed or malformed reads", async () => {
    for (const f of [fixture([], { bottle: null }), fixture([], { error: { message: "denied" } }), fixture([null]),
      fixture([[]], { grants: [{ actor_id: "bad" }] }), fixture([[{ ...raw(), before_state: { ...raw().before_state, venueId: id(99) } }]])])
      await expect(readBottleHistory(f.client, id(90), scope, bottle.bottleId)).rejects.toThrow();
  });
  it("reloads through a new read rather than reusing stale event or service authority", async () => {
    const first = await readBottleHistory(fixture([[raw()]]).client, id(90), scope, bottle.bottleId);
    const reloaded = await readBottleHistory(fixture([historyFixture().events.map(raw)], { grants: [] }).client, id(90), scope, bottle.bottleId);
    expect(first.events).toHaveLength(1); expect(reloaded.events).toHaveLength(2); expect(reloaded.canService).toBe(false);
  });
});

describe("a bottle history that cannot be read", () => {
  it("names itself and keeps the database error that caused it", async () => {
    const down = { code: "57014", message: "canceling statement" };
    const failures: [ReceivingDb, string, unknown][] = [
      [fixture([], { error: down }).client, "history_bottle_unavailable", down],
      [fixture([[]], { rpcErrorAt: 0 }).client, "history_read_unavailable", { code: "42501", message: "revoked/private" }],
    ];
    for (const [client, message, cause] of failures) {
      const error = await readBottleHistory(client, id(1), scope, bottle.bottleId).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BottleHistoryUnavailable);
      expect(error).toMatchObject({ name: "BottleHistoryUnavailable", message, cause });
      expect(safeErrorName(error)).toBe("BottleHistoryUnavailable");
    }
  });

  it("keeps the reading fault as the cause when a row has the wrong shape, and has no cause when nothing else failed", async () => {
    const misread = await readBottleHistory(fixture([], { bottle: { id: "not a bottle" } }).client, id(1), scope, bottle.bottleId).catch((caught: unknown) => caught);
    expect(misread).toMatchObject({ name: "BottleHistoryUnavailable", cause: { name: "ZodError" } });
    const foreign = await readBottleHistory(fixture([[{ ...raw(), venue_id: id(99) }]]).client, id(1), scope, bottle.bottleId).catch((caught: unknown) => caught);
    expect(foreign).toMatchObject({ name: "BottleHistoryUnavailable", message: "history_scope_mismatch" });
    expect(foreign).not.toHaveProperty("cause");
    const missing = await readBottleHistory(fixture([], { bottle: null }).client, id(1), scope, bottle.bottleId).catch((caught: unknown) => caught);
    expect(missing).toMatchObject({ name: "BottleHistoryUnavailable", message: "history_bottle_unavailable" });
    expect(missing).not.toHaveProperty("cause");
    expect(safeErrorCode(missing)).toBeNull();
  });
});
