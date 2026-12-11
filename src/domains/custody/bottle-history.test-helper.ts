import { bottle, id, scope } from "./fixtures.test-helper";
import { bottleHistorySchema, type BottleHistory, type BottleHistoryEvent } from "./bottle-history";
export function historyEvent(ordinal = 1, overrides: Partial<BottleHistoryEvent> = {}): BottleHistoryEvent {
  return { eventId: id(100 + ordinal), operationKey: id(200 + ordinal), bottleId: bottle.bottleId, lotId: bottle.lotId,
    custodyLocationId: id(30), actorRef: scope.actorId, kind: "pour", occurredAt: `2026-10-14T12:00:00.${String(ordinal).padStart(6, "0")}Z`,
    recordedAt: `2026-10-14T12:00:00.${String(ordinal).padStart(6, "0")}Z`,
    before: { ...bottle, remainingMl: 750, stateVersion: 1 }, after: { ...bottle, remainingMl: 625, stateVersion: 2 }, reversesEventId: null, ...overrides };
}
export function historyFixture(overrides: Partial<BottleHistory> = {}): BottleHistory {
  return bottleHistorySchema.parse({ version: 1, actorUserId: id(90), scope, bottle: { ...bottle, remainingMl: 400, stateVersion: 4 }, retired: false, canService: true,
    events: [historyEvent(), historyEvent(2, { kind: "waste", before: { ...bottle, remainingMl: 625, stateVersion: 2 }, after: { ...bottle, remainingMl: 400, stateVersion: 3 } })],
    observation: { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" }, ...overrides });
}
