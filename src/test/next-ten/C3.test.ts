import { describe, expect, it } from "vitest";
import { createHistoryUndoRequest } from "@/domains/custody/bottle-history";
import { historyFixture } from "@/domains/custody/bottle-history.test-helper";
import { bottle, id, scope, TestStorage } from "@/domains/custody/fixtures.test-helper";
import { freezePhysicalRequest, retainPhysicalOutcome, confirmPhysicalRequest, readPhysicalJournal } from "@/domains/custody/physical-recovery";
import { canonicalServicePayload, previewServiceCommand } from "@/domains/custody/physical-command";
import { projectBottleHistoryEvent } from "@/adapters/pilot/bottle-history";

describe("C3 source acceptance: reloaded history to existing audited undo/recovery contract", () => {
  it("binds the safe RPC operation key to the existing canonical undo after reload", () => {
    const history = historyFixture(), event = history.events[0];
    const rpcRow = { id: event.eventId, operation_key: event.operationKey, owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
      bottle_id: bottle.bottleId, lot_id: event.lotId, custody_location_id: event.custodyLocationId, event_kind: event.kind,
      actor_ref: event.actorRef, before_state: event.before, after_state: event.after, occurred_at: event.occurredAt,
      recorded_at: event.recordedAt, reverses_event_id: null };
    const projected = projectBottleHistoryEvent(rpcRow, scope, bottle.bottleId);
    const reloaded = { ...history, events: [projected, history.events[1]] };
    const request = createHistoryUndoRequest(reloaded, projected.eventId, id(949), true, history.actorUserId, scope, bottle.bottleId);
    if (request.action !== "service" || request.command.kind !== "undo") throw new Error("fixture");
    expect(request.command.reversalOfOperationKey).toBe(event.operationKey);
    expect(projected.eventId).toBe(event.eventId);
    expect(() => projectBottleHistoryEvent({ ...rpcRow, canonical_payload: { cost: 999 } }, scope, bottle.bottleId)).toThrow();
  });
  it("binds one older event, full delta/current prestate and exact retry without modifying original history", () => {
    const history = historyFixture(), original = JSON.stringify(history), storage = new TestStorage();
    const request = createHistoryUndoRequest(history, history.events[0].eventId, id(950), true, history.actorUserId, scope, bottle.bottleId);
    expect(request.action).toBe("service"); if (request.action !== "service") throw new Error("fixture");
    expect(freezePhysicalRequest(storage, "service", request, null).ok).toBe(true);
    const uncertain = retainPhysicalOutcome(storage, "service", request, "uncertain"); expect(uncertain.ok).toBe(true);
    const retained = readPhysicalJournal(storage, history.actorUserId, scope, "service"); if (!retained.ok || !retained.journal) throw new Error("fixture");
    expect(freezePhysicalRequest(storage, "service", retained.journal.request, retained.journal)).toEqual(retained);
    const receipt = { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey,
      canonicalPayload: canonicalServicePayload(request.command), eventId: id(951), replayed: true, postState: previewServiceCommand(request.command, history.bottle, scope) };
    expect(confirmPhysicalRequest(storage, "service", request, receipt)).toMatchObject({ ok: true, journal: { status: "confirmed", receipt } });
    expect(JSON.stringify(history)).toBe(original);
    expect(confirmPhysicalRequest(storage, "service", request, { ...receipt, operationKey: id(999) }).ok).toBe(false);
  });
});
