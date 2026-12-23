import { z } from "zod";
import { custodyId, custodyScopeSchema, type CustodyScope } from "@/domains/custody/contract";
import { bottleHistoryEventSchema, bottleHistorySchema, compareHistoryCursor, historyStateProjection, historyTimeSchema, type BottleHistoryEvent } from "@/domains/custody/bottle-history";
import { parsePhysicalBottle } from "@/domains/custody/physical-command";
import type { ReceivingDb } from "./receiving-catalog";

/** A bottle's history that cannot be read in full. `cause` keeps the database or parsing error, when there was one. */
export class BottleHistoryUnavailable extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BottleHistoryUnavailable";
  }
}
/** Only a real cause is attached, so an error without one does not carry an empty `cause`. */
const because = (cause: unknown) => cause ? { cause } : undefined;
const stateKeys = new Set(["tenantId", "venueId", "bottleId", "lotId", "wineId", "capturedCapacityMl", "remainingMl", "stateVersion", "status"]);
const safeState = z.record(z.string(), z.unknown()).refine(value => Object.keys(value).every(key => stateKeys.has(key))).pipe(historyStateProjection);
const rowSchema = z.object({ id: custodyId, operation_key: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, bottle_id: custodyId,
  lot_id: custodyId, custody_location_id: custodyId, event_kind: bottleHistoryEventSchema.shape.kind, actor_ref: custodyId,
  before_state: safeState, after_state: safeState, occurred_at: historyTimeSchema, recorded_at: historyTimeSchema,
  reverses_event_id: custodyId.nullable() }).strict();
export function projectBottleHistoryEvent(value: unknown, scope: CustodyScope, bottleId: string): BottleHistoryEvent {
  const row = rowSchema.parse(value);
  if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId || row.bottle_id !== bottleId) throw new BottleHistoryUnavailable("history_scope_mismatch");
  return bottleHistoryEventSchema.parse({ eventId: row.id, operationKey: row.operation_key, bottleId, lotId: row.lot_id,
    custodyLocationId: row.custody_location_id, actorRef: row.actor_ref, kind: row.event_kind,
    before: row.before_state, after: row.after_state, occurredAt: row.occurred_at, recordedAt: row.recorded_at, reversesEventId: row.reverses_event_id });
}
async function servicePermission(client: ReceivingDb, scope: CustodyScope): Promise<boolean> {
  const { data, error } = await client.from("scope_grants").select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_service,revoked_at")
    .eq("actor_id", scope.actorId).eq("tenant_id", scope.tenantId).eq("tenant_kind", "business").eq("can_service", true).is("revoked_at", null)
    .or(`scope_kind.eq.business_all,and(scope_kind.eq.venue,venue_id.eq.${scope.venueId})`).limit(1);
  const parsed = z.array(z.object({ actor_id: custodyId, tenant_id: custodyId, tenant_kind: z.literal("business"),
    scope_kind: z.enum(["business_all", "venue"]), venue_id: custodyId.nullable(), can_service: z.literal(true), revoked_at: z.null() })).max(1).safeParse(data);
  if (error || !parsed.success) throw new BottleHistoryUnavailable("history_permission_unavailable", because(error ?? parsed.error));
  return parsed.data.some(grant => grant.actor_id === scope.actorId && grant.tenant_id === scope.tenantId
    && (grant.scope_kind === "business_all" && grant.venue_id === null || grant.scope_kind === "venue" && grant.venue_id === scope.venueId));
}
export async function readBottleHistory(client: ReceivingDb, actorUserId: string, rawScope: CustodyScope, rawBottleId: string, now: () => Date = () => new Date()) {
  const scope = custodyScopeSchema.parse(rawScope), bottleId = custodyId.parse(rawBottleId), startedAt = now().toISOString();
  const { data, error } = await client.from("physical_bottles").select("id,owner_tenant_id,venue_id,lot_id,wine_id,captured_capacity_ml,remaining_ml,state_version,status,retired")
    .eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId).eq("id", bottleId).maybeSingle();
  const parsed = z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, lot_id: custodyId, wine_id: custodyId,
    captured_capacity_ml: z.number(), remaining_ml: z.number(), state_version: z.number(), status: z.enum(["sealed", "open", "closed"]), retired: z.boolean() }).safeParse(data);
  if (error || !parsed.success || parsed.data.id !== bottleId || parsed.data.owner_tenant_id !== scope.tenantId || parsed.data.venue_id !== scope.venueId) throw new BottleHistoryUnavailable("history_bottle_unavailable", because(error ?? (data === null ? null : parsed.error)));
  const row = parsed.data;
  const bottle = parsePhysicalBottle({ tenantId: row.owner_tenant_id, venueId: row.venue_id, bottleId: row.id, lotId: row.lot_id,
    wineId: row.wine_id, capturedCapacityMl: row.captured_capacity_ml, remainingMl: row.remaining_ml, stateVersion: row.state_version, status: row.status });
  const events: BottleHistoryEvent[] = [];
  let cursor: BottleHistoryEvent | undefined;
  for (;;) {
    // Caller-authenticated RPC checks fresh view authority and projects private
    // operation metadata inside SQL; stock_operations remains unreadable here.
    const { data: page, error: pageError } = await client.rpc("pilot_read_bottle_history", {
      p_actor_id: scope.actorId, p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_bottle_id: bottleId,
      p_after_recorded_at: cursor?.recordedAt ?? null, p_after_event_id: cursor?.eventId ?? null, p_limit: 1000,
    });
    if (pageError || !Array.isArray(page) || page.length > 1000 || events.length + page.length > 10_000) throw new BottleHistoryUnavailable("history_read_unavailable", because(pageError));
    const projected = page.map(value => projectBottleHistoryEvent(value, scope, bottleId));
    for (const event of projected) {
      if (cursor && compareHistoryCursor(cursor, event) >= 0) throw new BottleHistoryUnavailable("history_cursor_invalid");
      events.push(event); cursor = event;
    }
    // A hosted row cap below p_limit yields short non-final pages; only an empty page proves the end.
    if (page.length === 0) break;
  }
  const canService = await servicePermission(client, scope);
  return bottleHistorySchema.parse({ version: 1, actorUserId, scope, bottle, retired: row.retired, canService,
    events, observation: { startedAt, completedAt: now().toISOString(), consistency: "multiquery" } });
}
