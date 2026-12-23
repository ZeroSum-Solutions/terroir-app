import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "./fixtures.test-helper";
import { historyEvent, historyFixture } from "./bottle-history.test-helper";
import { bottleHistorySchema, compareHistoryCursor, createHistoryUndoRequest, historyUndoEligibility } from "./bottle-history";

describe("exact bottle immutable history and existing undo eligibility", () => {
  it("allows an older nonlatest pour and binds its full delta, operation and fresh current prestate", () => {
    const history = historyFixture(); const original = structuredClone(history);
    expect(historyUndoEligibility(history, history.events[0])).toEqual({ eligible: true, restoreMl: 125 });
    const request = createHistoryUndoRequest(history, history.events[0].eventId, id(500), true, history.actorUserId, scope, bottle.bottleId);
    expect(request.command).toMatchObject({ kind: "undo", reversalOfOperationKey: history.events[0].operationKey,
      restoreMl: 125, expectedVersion: 4, expectedRemainingMl: 400, confirmsSameBottlePresent: true });
    expect(history).toEqual(original);
  });
  it("requires explicit same-bottle confirmation and exact authenticated user/scope/bottle binding", () => {
    const h = historyFixture(); const event = h.events[0].eventId;
    for (const [confirmed, actorUserId, selectedScope, bottleId] of [[false, h.actorUserId, scope, bottle.bottleId], [true, id(91), scope, bottle.bottleId],
      [true, h.actorUserId, { ...scope, venueId: id(99) }, bottle.bottleId], [true, h.actorUserId, scope, id(99)]] as const) {
      expect(() => createHistoryUndoRequest(h, event, id(500), confirmed, actorUserId, selectedScope, bottleId)).toThrow();
    }
    expect(() => createHistoryUndoRequest(h, event, h.events[0].operationKey, true, h.actorUserId, scope, bottle.bottleId)).toThrow();
  });
  it("denies capability loss, retired/closed bottle, capacity overflow and already reversed events", () => {
    const base = historyFixture();
    for (const history of [historyFixture({ canService: false }), historyFixture({ retired: true }),
      historyFixture({ bottle: { ...bottle, status: "closed", remainingMl: 0 } }), historyFixture({ bottle: { ...bottle, remainingMl: 700 } })]) {
      expect(historyUndoEligibility(history, history.events[0]).eligible).toBe(false);
    }
    const reversal = historyEvent(3, { kind: "undo", reversesEventId: base.events[0].eventId,
      before: { ...bottle, remainingMl: 400, stateVersion: 4 }, after: { ...bottle, remainingMl: 525, stateVersion: 5 } });
    const reversed = historyFixture({ events: [...base.events, reversal], bottle: reversal.after });
    expect(historyUndoEligibility(reversed, reversed.events[0])).toEqual({ eligible: false, reason: "This event already has a reversal." });
    for (const kind of ["open", "close", "count", "move"] as const) {
      const event = historyEvent(1, { kind }); const h = historyFixture({ events: [event] });
      expect(historyUndoEligibility(h, event).eligible).toBe(false);
    }
  });
  it("rejects wrong bottle/state associations, duplicate/reordered events and broken reversal references", () => {
    const h = historyFixture();
    expect(() => bottleHistorySchema.parse({ ...h, events: [...h.events, h.events[0]] })).toThrow();
    expect(() => bottleHistorySchema.parse({ ...h, events: [...h.events].reverse() })).toThrow();
    expect(() => bottleHistorySchema.parse({ ...h, events: [{ ...h.events[0], bottleId: id(99) }] })).toThrow();
    expect(() => bottleHistorySchema.parse({ ...h, events: [{ ...h.events[0], before: { ...h.events[0].before, venueId: id(99) } }] })).toThrow();
    expect(() => bottleHistorySchema.parse({ ...h, events: [historyEvent(1, { kind: "undo", reversesEventId: id(99) })] })).toThrow();
  });
  it("undoes a write-off or a whole-bottle sale while it is the bottle's last entry", () => {
    const start = { ...bottle, status: "sealed" as const, remainingMl: 750, stateVersion: 0 };
    for (const [kind, before] of [["write_off", start], ["pour", start], ["write_off", { ...bottle, remainingMl: 300, stateVersion: 4 }]] as const) {
      const ended = { ...bottle, status: "closed" as const, remainingMl: 0, stateVersion: before.stateVersion + 1 };
      const event = historyEvent(1, { kind, before, after: ended }); const h = historyFixture({ bottle: ended, events: [event] });
      expect(historyUndoEligibility(h, event)).toEqual({ eligible: true, restoreMl: before.remainingMl, restoreStatus: before.status });
      const request = createHistoryUndoRequest(h, event.eventId, id(500), true, h.actorUserId, scope, bottle.bottleId);
      expect(request).toMatchObject({ action: "write_off", command: { kind: "undo", reversalOfOperationKey: event.operationKey, restoreMl: before.remainingMl,
        restoreStatus: before.status, expectedStatus: "closed", confirmsSameBottlePresent: true } });
      expect(() => createHistoryUndoRequest(h, event.eventId, id(500), false, h.actorUserId, scope, bottle.bottleId)).toThrow();
      const restored = { ...before, stateVersion: before.stateVersion + 2 };
      const reversal = historyEvent(2, { kind: "undo", before: ended, after: restored, reversesEventId: event.eventId });
      const undone = historyFixture({ bottle: restored, events: [event, reversal] });
      expect(historyUndoEligibility(undone, event)).toEqual({ eligible: false, reason: "This event already has a reversal." });
      for (const change of [{ canService: false }, { retired: true }, { bottle: { ...ended, stateVersion: ended.stateVersion + 1 } }]) {
        expect(historyUndoEligibility(historyFixture({ bottle: ended, events: [event], ...change }), event).eligible).toBe(false);
      }
    }
  });
  it("does not undo a pour or waste once a later count set the bottle's level, but undoes one recorded after it", () => {
    const [pour, waste] = historyFixture().events;
    const at = (remainingMl: number, stateVersion: number) => ({ ...bottle, remainingMl, stateVersion });
    const count = historyEvent(3, { kind: "count", before: at(400, 3), after: at(400, 4) });
    const later = historyEvent(4, { before: at(400, 4), after: at(300, 5) });
    const h = historyFixture({ bottle: at(300, 5), events: [pour, waste, count, later] });
    for (const event of [pour, waste]) {
      expect(historyUndoEligibility(h, event)).toEqual({ eligible: false, reason: "A later count set this bottle's level." });
      expect(() => createHistoryUndoRequest(h, event.eventId, id(500), true, h.actorUserId, scope, bottle.bottleId)).toThrow("history_undo_ineligible");
    }
    expect(historyUndoEligibility(h, later)).toEqual({ eligible: true, restoreMl: 100 });
  });
  it("orders tied timestamps by exact event ID and preserves PostgreSQL microseconds", () => {
    const a = { recordedAt: "2026-10-14T12:00:00.000001Z", eventId: id(99) };
    const b = { recordedAt: "2026-10-14T12:00:00.000002Z", eventId: id(1) };
    expect(Date.parse(a.recordedAt)).toBe(Date.parse(b.recordedAt)); expect(compareHistoryCursor(a, b)).toBe(-1);
    expect(compareHistoryCursor({ ...a, eventId: id(1) }, { ...a, eventId: id(2) })).toBe(-1);
  });
});
