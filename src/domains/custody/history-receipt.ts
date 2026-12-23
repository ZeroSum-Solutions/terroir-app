import type { BottleHistory } from "./bottle-history";
import { canonicalServicePayload } from "./physical-command";
import { matchesPhysicalReceipt, type PhysicalRequest } from "./physical-request";
import { canonicalDisposalPayload } from "./write-off";

export type HistoryFinding = { state: "recorded"; receipt: unknown } | { state: "absent" } | { state: "different" };
/** Looks for one bottle entry by its key in that bottle's whole history. `different`: the key is there with another result. */
export function findInHistory(history: BottleHistory, request: PhysicalRequest): HistoryFinding {
  if (request.action !== "service" && request.action !== "write_off" || history.bottle.bottleId !== request.command.bottleId) return { state: "different" };
  const event = history.events.find(row => row.operationKey === request.operationKey);
  if (!event) return { state: "absent" };
  const receipt = { version: 1, ...request.scope, operationKey: request.operationKey, eventId: event.eventId, replayed: true, postState: event.after,
    ...(request.action === "service" ? { kind: "physical_service", canonicalPayload: canonicalServicePayload(request.command) } : { kind: "bottle_disposal", canonicalPayload: canonicalDisposalPayload(request.command) }) };
  return matchesPhysicalReceipt(request, receipt) ? { state: "recorded", receipt } : { state: "different" };
}
