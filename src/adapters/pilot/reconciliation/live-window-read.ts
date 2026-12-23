import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import {
  EVENT_COLUMNS,
  LOT_PROJECTION,
  readHistoricalLots,
  readReferencedEvents,
  readScopedPages,
  readSessionReconciliations,
} from "./live-window-read-pages";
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
  type PhysicalEventRow,
  type RawLiveWindowData,
} from "./live-window-schemas";

const WINDOW_EVENT_KINDS = ["count", "sealed_count", "open", "close", "pour", "waste", "write_off", "undo", "move"] as const;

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

/** Phase 2: the venue rows that every comparison shares. POS rows are read only with POS access. */
export async function fetchVenueRecords(
  client: ReceivingDb,
  scope: CustodyScope,
  includePos: boolean,
): Promise<Omit<RawLiveWindowData, "events" | "writeOffs" | "comps">> {
  const [lots, movements, catalog, observations, links] = await Promise.all([
    readHistoricalLots(client, scope),
    readScopedPages(
      client, "stock_movements",
      "id,owner_tenant_id,venue_id,receipt_id,kind,occurred_at,reverses_movement_id",
      "id", movementRowSchema, scope, { inFilter: { column: "kind", values: ["receive", "reverse"] } },
    ),
    readScopedPages(
      client, "pilot_v1_approved_catalog",
      "approval_id,business_id,venue_id,package_id,wine_id,producer_name,wine_name,vintage_year,volume_ml",
      "approval_id", catalogRowSchema, scope, { ownerColumn: "business_id" },
    ),
    includePos
      ? readScopedPages(
        client, "pilot_pos_observations",
        "id,owner_tenant_id,venue_id,package_id,source_system,source_event_id,source_revision,quantity_ml,financial_status,occurred_at,recorded_at,source_ref,provenance",
        "id", observationRowSchema, scope,
      )
      : Promise.resolve([]),
    includePos
      ? readScopedPages(
        client, "pilot_pos_links",
        "id,owner_tenant_id,venue_id,observation_id,physical_event_id,linked_at",
        "id", linkRowSchema, scope,
      )
      : Promise.resolve([]),
  ]);
  return { lots, movements, catalog, observations, links };
}

/** Every stock event from one count cutoff to another, both included. */
export function fetchEventsBetween(
  client: ReceivingDb, scope: CustodyScope, from: string, through: string,
): Promise<PhysicalEventRow[]> {
  return readScopedPages(client, "physical_stock_events", EVENT_COLUMNS, "id", eventRowSchema, scope, {
    inFilter: { column: "event_kind", values: WINDOW_EVENT_KINDS },
    gteFilter: { column: "occurred_at", value: from },
    lteFilter: { column: "occurred_at", value: through },
  });
}

/** Originals outside the read span that a row inside it reverses, is linked to or gives away. */
export async function fetchReferencedOriginals(
  client: ReceivingDb,
  scope: CustodyScope,
  raw: Pick<RawLiveWindowData, "events" | "observations" | "links" | "comps">,
  from: string,
  through: string,
): Promise<PhysicalEventRow[]> {
  const seen = new Set(raw.events.map((e) => e.id));
  const start = Date.parse(from);
  const end = Date.parse(through);
  const inSpan = new Set(raw.observations
    .filter((o) => {
      const t = Date.parse(o.occurred_at);
      return !Number.isNaN(t) && t >= start && t <= end;
    })
    .map((o) => o.id));
  const missing = new Set<string>();
  for (const ev of raw.events) {
    if (ev.event_kind === "undo" && ev.reverses_event_id && !seen.has(ev.reverses_event_id)) missing.add(ev.reverses_event_id);
  }
  for (const link of raw.links) {
    if (inSpan.has(link.observation_id) && !seen.has(link.physical_event_id)) missing.add(link.physical_event_id);
  }
  for (const comp of raw.comps) if (!seen.has(comp.pour_event_id)) missing.add(comp.pour_event_id);
  return readReferencedEvents(client, scope, [...missing].sort());
}
