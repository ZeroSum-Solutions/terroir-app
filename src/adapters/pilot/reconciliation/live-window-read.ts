import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import {
  EVENT_COLUMNS,
  LOT_PROJECTION,
  readHistoricalLots,
  readReferencedEvents,
  readScopedPages,
  readSessionReconciliations,
  type ScopedPageOptions,
} from "./live-window-read-pages";
import { readWindowLosses } from "./live-window-losses";
import {
  catalogRowSchema,
  eventRowSchema,
  linkRowSchema,
  movementRowSchema,
  observationRowSchema,
  ReconciliationReadError,
  sessionRowSchema,
  type CountReconciliationRow,
  type CountSessionRow,
  type RawLiveWindowData,
} from "./live-window-schemas";

const COUNT_EVENT_KINDS = ["count", "sealed_count"] as const;
export const WINDOW_EVENT_KINDS = ["count", "sealed_count", "open", "close", "pour", "waste", "write_off", "undo"] as const;

export type WindowReadBounds = {
  openingAt?: string;
  cutoff: string;
  closingOperationId: string;
};

/** Phase 1: read venue count sessions and committed reconciliations to bound subsequent reads. */
export async function fetchCommittedSessions(
  client: ReceivingDb,
  scope: CustodyScope,
): Promise<{ sessions: CountSessionRow[]; reconciliations: CountReconciliationRow[] }> {
  const sessions = await readScopedPages(
    client, "pilot_count_sessions", "id,owner_tenant_id,venue_id,operation_id,cutoff",
    "id", sessionRowSchema, scope,
  );
  const reconciliations = await readSessionReconciliations(client, sessions.map((s) => s.id));
  return { sessions, reconciliations };
}

/** Lightweight existence probe used only when a venue has no count sessions at all. */
export async function hasAnyVenueReconciliationRows(
  client: ReceivingDb,
  scope: CustodyScope,
  includePos: boolean,
): Promise<boolean> {
  const probes = [
    client.from("stock_lots").select(LOT_PROJECTION)
      .eq("owner_tenant_id", scope.tenantId)
      .eq("disposition.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.venue_id", scope.venueId)
      .eq("disposition.line.receipt.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.receipt.venue_id", scope.venueId)
      .range(0, 0),
    client.from("physical_stock_events").select("id")
      .eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId).range(0, 0),
    ...(includePos
      ? [client.from("pilot_pos_observations").select("id")
        .eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId).range(0, 0)]
      : []),
  ];
  const results = await Promise.all(probes);
  for (const res of results) {
    if (res.error || !Array.isArray(res.data)) throw new ReconciliationReadError("reconciliation_read_unavailable");
    if (res.data.length > 0) return true;
  }
  return false;
}

/** Phase 2: reads window-bounded, scope-verified reconciliation rows using the caller's session client. */
export async function fetchWindowReconciliationData(
  client: ReceivingDb,
  scope: CustodyScope,
  bounds: WindowReadBounds,
  includePos: boolean,
  sessions: CountSessionRow[],
  reconciliations: CountReconciliationRow[],
): Promise<RawLiveWindowData> {
  const fullWindow = Boolean(bounds.openingAt && includePos);
  const eventOptions: ScopedPageOptions = bounds.openingAt
    ? {
      inFilter: { column: "event_kind", values: WINDOW_EVENT_KINDS },
      gteFilter: { column: "occurred_at", value: bounds.openingAt },
      lteFilter: { column: "occurred_at", value: bounds.cutoff },
    }
    : {
      eqFilter: { operation_id: bounds.closingOperationId },
      inFilter: { column: "event_kind", values: COUNT_EVENT_KINDS },
      lteFilter: { column: "occurred_at", value: bounds.cutoff },
    };

  const [events, lots, movements, catalog, observations, links, losses] = await Promise.all([
    readScopedPages(client, "physical_stock_events", EVENT_COLUMNS, "id", eventRowSchema, scope, eventOptions),
    readHistoricalLots(client, scope),
    fullWindow
      ? readScopedPages(
        client, "stock_movements",
        "id,owner_tenant_id,venue_id,receipt_id,kind,occurred_at,reverses_movement_id",
        "id", movementRowSchema, scope, { inFilter: { column: "kind", values: ["receive", "reverse"] } },
      )
      : Promise.resolve([]),
    readScopedPages(
      client, "pilot_v1_approved_catalog",
      "approval_id,business_id,venue_id,package_id,wine_id,producer_name,wine_name,vintage_year,volume_ml",
      "approval_id", catalogRowSchema, scope, { ownerColumn: "business_id" },
    ),
    fullWindow
      ? readScopedPages(
        client, "pilot_pos_observations",
        "id,owner_tenant_id,venue_id,package_id,source_system,source_event_id,source_revision,quantity_ml,financial_status,occurred_at,recorded_at,source_ref,provenance",
        "id", observationRowSchema, scope,
      )
      : Promise.resolve([]),
    fullWindow
      ? readScopedPages(
        client, "pilot_pos_links",
        "id,owner_tenant_id,venue_id,observation_id,physical_event_id,linked_at",
        "id", linkRowSchema, scope,
      )
      : Promise.resolve([]),
    bounds.openingAt && includePos
      ? readWindowLosses(client, scope, { openingAt: bounds.openingAt, cutoff: bounds.cutoff })
      : Promise.resolve({ writeOffs: [], comps: [] }),
  ]);

  if (bounds.openingAt) {
    const seenEventIds = new Set(events.map((e) => e.id));
    const openingMs = Date.parse(bounds.openingAt);
    const cutoffMs = Date.parse(bounds.cutoff);
    const inWindowObsIds = new Set(
      observations
        .filter((o) => {
          const t = Date.parse(o.occurred_at);
          return !Number.isNaN(t) && t >= openingMs && t <= cutoffMs;
        })
        .map((o) => o.id),
    );
    const missing = new Set<string>();
    for (const ev of events) {
      if (ev.event_kind === "undo" && ev.reverses_event_id && !seenEventIds.has(ev.reverses_event_id)) {
        missing.add(ev.reverses_event_id);
      }
    }
    for (const link of links) {
      if (inWindowObsIds.has(link.observation_id) && !seenEventIds.has(link.physical_event_id)) {
        missing.add(link.physical_event_id);
      }
    }
    for (const comp of losses.comps) {
      if (!seenEventIds.has(comp.pour_event_id)) missing.add(comp.pour_event_id);
    }
    if (missing.size > 0) {
      const extras = await readReferencedEvents(client, scope, [...missing].sort());
      for (const extra of extras) {
        if (!seenEventIds.has(extra.id)) {
          seenEventIds.add(extra.id);
          events.push(extra);
        }
      }
    }
  }

  return { sessions, reconciliations, events, lots, movements, ...losses, observations, links, catalog };
}
