import { z } from "zod";
import { BOTTLE_EVENT_KINDS } from "./bottle-event-kinds";
import { custodyId, custodyScopeSchema, sameScope } from "./contract";
import { createServiceCommand, physicalBottleSchema } from "./physical-command";
import { physicalRequestSchema, type PhysicalRequest } from "./physical-request";
import { stockObservationSchema } from "./stock-read";
import { createDisposalCommand } from "./write-off";

export const historyTimeSchema = z.string().datetime({ offset: true }).refine(value => (value.match(/\.(\d+)/)?.[1].length ?? 0) <= 6);
export const historyStateProjection = z.object({
  tenantId: custodyId, venueId: custodyId, bottleId: custodyId, lotId: custodyId, wineId: custodyId,
  capturedCapacityMl: z.number(), remainingMl: z.number(), stateVersion: z.number(), status: z.enum(["sealed", "open", "closed"]),
}).transform(value => physicalBottleSchema.parse(value));
export const bottleHistoryEventSchema = z.strictObject({
  eventId: custodyId, operationKey: custodyId, bottleId: custodyId, lotId: custodyId,
  custodyLocationId: custodyId, actorRef: custodyId,
  kind: z.enum(BOTTLE_EVENT_KINDS),
  occurredAt: historyTimeSchema, recordedAt: historyTimeSchema,
  before: physicalBottleSchema, after: physicalBottleSchema, reversesEventId: custodyId.nullable(),
});
export type BottleHistoryEvent = z.infer<typeof bottleHistoryEventSchema>;
/** PostgreSQL timestamps retain microseconds; Date.parse alone would lose ordering. */
export function compareHistoryCursor(a: { recordedAt: string; eventId: string }, b: { recordedAt: string; eventId: string }): number {
  const micros = (value: string) => BigInt(Math.floor(Date.parse(value) / 1000)) * BigInt(1_000_000)
    + BigInt((value.match(/\.(\d+)/)?.[1] ?? "").padEnd(6, "0"));
  const left = micros(a.recordedAt), right = micros(b.recordedAt);
  return left < right ? -1 : left > right ? 1 : a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0;
}
export const bottleHistorySchema = z.strictObject({
  version: z.literal(1), actorUserId: custodyId, scope: custodyScopeSchema,
  bottle: physicalBottleSchema, retired: z.boolean(), canService: z.boolean(),
  events: z.array(bottleHistoryEventSchema).max(10_000), observation: stockObservationSchema,
}).superRefine((history, ctx) => {
  const b = history.bottle;
  const seen = new Set<string>();
  const invalid = b.tenantId !== history.scope.tenantId || b.venueId !== history.scope.venueId || history.events.some((event, index) => {
    const duplicate = seen.has(event.eventId); seen.add(event.eventId);
    return duplicate || event.after.stateVersion > b.stateVersion || index > 0 && compareHistoryCursor(history.events[index - 1], event) >= 0
      || event.bottleId !== b.bottleId || event.lotId !== b.lotId
      || [event.before, event.after].some(state => state.bottleId !== b.bottleId || state.lotId !== b.lotId
        || state.tenantId !== b.tenantId || state.venueId !== b.venueId || state.wineId !== b.wineId || state.capturedCapacityMl !== b.capturedCapacityMl)
      || (event.kind === "undo") !== (event.reversesEventId !== null);
  });
  const reversed = history.events.flatMap(event => event.reversesEventId ? [event.reversesEventId] : []);
  if (invalid || new Set(reversed).size !== reversed.length || reversed.some(id => !history.events.some(event => event.eventId === id && (event.kind === "pour" || event.kind === "waste" || event.kind === "write_off")))) {
    ctx.addIssue({ code: "custom", message: "Invalid bottle history associations" });
  }
});
export type BottleHistory = z.infer<typeof bottleHistorySchema>;
/** A write-off, or a pour that emptied a sealed bottle in one step: a whole-bottle sale. Its undo is a write-off command. */
export function endedWholeBottle(event: Pick<BottleHistoryEvent, "kind" | "before">): boolean {
  return event.kind === "write_off" || event.kind === "pour" && event.before.status === "sealed";
}
/** The database refuses the undo of a pour or waste that a later count covers; the app stays conservative and hides it. */
export const LATER_COUNT_REASON = "A later count set this level.";
type UndoEligibility = { eligible: true; restoreMl: number; restoreStatus?: "sealed" | "open" } | { eligible: false; reason: string };
export function historyUndoEligibility(history: BottleHistory, event: BottleHistoryEvent): UndoEligibility {
  if (!history.canService) return { eligible: false, reason: "Service permission is not assigned." };
  if (endedWholeBottle(event)) return endedBottleEligibility(history, event);
  if (history.retired || history.bottle.status !== "open") return { eligible: false, reason: "Only the same open, active bottle can receive an undo." };
  if (event.kind !== "pour" && event.kind !== "waste") return { eligible: false, reason: "Only a recorded pour or waste can be undone." };
  if (!history.events.some(row => row.eventId === event.eventId && JSON.stringify(row) === JSON.stringify(event))) return { eligible: false, reason: "This event is not in the current history." };
  if (history.events.some(row => row.reversesEventId === event.eventId)) return { eligible: false, reason: "This event already has a reversal." };
  if (history.events.some(row => row.kind === "count" && row.after.stateVersion > event.after.stateVersion)) return { eligible: false, reason: LATER_COUNT_REASON };
  const restoreMl = event.before.remainingMl - event.after.remainingMl;
  if (event.before.status !== "open" || event.after.status !== "open" || restoreMl <= 0
    || event.after.stateVersion !== event.before.stateVersion + 1
    || restoreMl > history.bottle.capturedCapacityMl - history.bottle.remainingMl) return { eligible: false, reason: "The full original amount cannot be restored to this bottle." };
  return { eligible: true, restoreMl };
}
/** The bottle must still be as the write-off or sale left it: nothing recorded since. */
function endedBottleEligibility(history: BottleHistory, event: BottleHistoryEvent): UndoEligibility {
  if (!history.events.some(row => row.eventId === event.eventId && JSON.stringify(row) === JSON.stringify(event))) return { eligible: false, reason: "This event is not in the current history." };
  if (history.events.some(row => row.reversesEventId === event.eventId)) return { eligible: false, reason: "This event already has a reversal." };
  const { status, remainingMl } = event.before;
  if (history.retired || history.bottle.status !== "closed" || status === "closed" || remainingMl <= 0
    || event.after.stateVersion !== event.before.stateVersion + 1
    || JSON.stringify(event.after) !== JSON.stringify(history.bottle)) return { eligible: false, reason: "The bottle changed after this entry." };
  return { eligible: true, restoreMl: remainingMl, restoreStatus: status };
}
export function createHistoryUndoRequest(value: unknown, eventId: string, operationKey: string, confirmsSameBottlePresent: boolean,
  expectedActorUserId: string, expectedScope: BottleHistory["scope"], expectedBottleId: string): PhysicalRequest {
  const history = bottleHistorySchema.parse(value);
  if (history.actorUserId !== expectedActorUserId || !sameScope(history.scope, expectedScope) || history.bottle.bottleId !== expectedBottleId
    || !confirmsSameBottlePresent) throw new Error("history_review_mismatch");
  const event = history.events.find(row => row.eventId === eventId);
  if (!event) throw new Error("history_event_unavailable");
  const eligibility = historyUndoEligibility(history, event);
  if (!eligibility.eligible) throw new Error("history_undo_ineligible");
  if (eligibility.restoreStatus) {
    const undo = createDisposalCommand(history.bottle, history.scope, { kind: "undo", operationKey, reversalOfOperationKey: event.operationKey,
      restoreMl: eligibility.restoreMl, restoreStatus: eligibility.restoreStatus, confirmsSameBottlePresent: true });
    return physicalRequestSchema.parse({ version: 1, action: "write_off", actorUserId: history.actorUserId, scope: history.scope, operationKey, command: undo });
  }
  const command = createServiceCommand(history.bottle, history.scope, { kind: "undo", operationKey,
    reversalOfOperationKey: event.operationKey, restoreMl: eligibility.restoreMl, confirmsSameBottlePresent: true });
  return physicalRequestSchema.parse({ version: 1, action: "service", actorUserId: history.actorUserId,
    scope: history.scope, operationKey, command });
}
