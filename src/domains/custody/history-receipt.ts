import type { BottleHistory, BottleHistoryEvent } from "./bottle-history";
import { sameScope } from "./contract";
import { canonicalServicePayload, sameBottle, type PhysicalBottle } from "./physical-command";
import { matchesPhysicalReceipt, type PhysicalRequest } from "./physical-request";
import { canonicalDisposalPayload } from "./write-off";

export type HistoryFinding = { state: "recorded"; receipt: unknown } | { state: "absent" } | { state: "different" };
type BottleRequest = Extract<PhysicalRequest, { action: "service" | "write_off" }>;

/**
 * Whether the history's own row is what this request asks for: who recorded it, what kind of entry, the bottle right before it
 * and, for an undo, the entry it undoes. The bottle after it is checked by the receipt.
 * The history doesn't hold a write-off's reason or note, or how an opened bottle is kept, so a difference in only those can't be
 * seen here. That needs a change to the database's read.
 */
function sameEntry(history: BottleHistory, event: BottleHistoryEvent, request: BottleRequest): boolean {
  const { command } = request, kind = command.kind === "sell_bottle" ? "pour" : command.kind;
  const before: PhysicalBottle = { tenantId: command.tenantId, venueId: command.venueId, bottleId: command.bottleId, lotId: command.lotId, wineId: command.wineId,
    capturedCapacityMl: command.capturedCapacityMl, remainingMl: command.expectedRemainingMl, stateVersion: command.expectedVersion, status: command.expectedStatus };
  const undone = event.reversesEventId ? history.events.find(row => row.eventId === event.reversesEventId)?.operationKey ?? null : null;
  return event.kind === kind && event.actorRef === request.scope.actorId && sameBottle(event.before, before)
    && undone === (command.kind === "undo" ? command.reversalOfOperationKey : null);
}

/** Looks for one bottle entry by its key in that bottle's whole history. `different`: the key is there, but it isn't this entry. */
export function findInHistory(history: BottleHistory, request: PhysicalRequest): HistoryFinding {
  if (request.action !== "service" && request.action !== "write_off" || history.bottle.bottleId !== request.command.bottleId
    || history.actorUserId !== request.actorUserId || !sameScope(history.scope, request.scope)) return { state: "different" };
  const event = history.events.find(row => row.operationKey === request.operationKey);
  if (!event) return { state: "absent" };
  if (!sameEntry(history, event, request)) return { state: "different" };
  const receipt = { version: 1, ...request.scope, operationKey: request.operationKey, eventId: event.eventId, replayed: true, postState: event.after,
    ...(request.action === "service" ? { kind: "physical_service", canonicalPayload: canonicalServicePayload(request.command) } : { kind: "bottle_disposal", canonicalPayload: canonicalDisposalPayload(request.command) }) };
  return matchesPhysicalReceipt(request, receipt) ? { state: "recorded", receipt } : { state: "different" };
}
