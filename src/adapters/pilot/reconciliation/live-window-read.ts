import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { countRows, type CountedRead, type ReadQuery } from "./live-window-complete-read";
import {
  EVENT_COLUMNS,
  LOT_PROJECTION,
  readHistoricalLots,
  readScopedPages,
  readSessionReconciliations,
  refuseRead,
} from "./live-window-read-pages";
import {
  catalogRowSchema,
  eventRowSchema,
  movementRowSchema,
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

const MOVEMENTS = "stock_movements";
const MOVEMENT_COLUMNS = "id,owner_tenant_id,venue_id,receipt_id,kind,occurred_at,reverses_movement_id";
const DELIVERY_KINDS = ["receive", "reverse"] as const;

/** Phase 2: the venue rows that every comparison shares. Stock events and sales are read by date instead. */
export async function fetchVenueRecords(
  client: ReceivingDb,
  scope: CustodyScope,
): Promise<Pick<RawLiveWindowData, "lots" | "movements" | "catalog">> {
  // A delivery is saved with its lot in one step, so the lots of every movement read are there after it.
  const movements = await readScopedPages(
    client, MOVEMENTS, MOVEMENT_COLUMNS, "id", movementRowSchema, scope,
    { narrow: (query) => query.in("kind", DELIVERY_KINDS) },
  );
  const [lots, catalog] = await Promise.all([
    readHistoricalLots(client, scope),
    readScopedPages(
      client, "pilot_v1_approved_catalog",
      "approval_id,business_id,venue_id,package_id,wine_id,producer_name,wine_name,vintage_year,volume_ml",
      "approval_id", catalogRowSchema, scope, { ownerColumn: "business_id" },
    ),
  ]);
  return { lots, movements, catalog };
}

/**
 * Refuses the read when a delivery arrived or was taken back since the movements were read. That
 * changes the stock without a stock event, so the stock read later would not fit the movements.
 */
export async function assertSameDeliveries(client: ReceivingDb, scope: CustodyScope, known: number): Promise<void> {
  const now = await countRows({
    client, table: MOVEMENTS, columns: "id", refuse: refuseRead,
    narrow: (query) => query.eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId).in("kind", DELIVERY_KINDS),
  });
  if (now !== known) throw refuseRead("changed");
}

const eventsBetween = (from: string, through: string) => (query: ReadQuery) =>
  query.in("event_kind", WINDOW_EVENT_KINDS).gte("occurred_at", from).lte("occurred_at", through);

/** Every stock event from one count cutoff to another, both included. */
export function fetchEventsBetween(
  client: ReceivingDb, scope: CustodyScope, from: string, through: string, maxRows?: number,
): Promise<PhysicalEventRow[]> {
  return readScopedPages(client, "physical_stock_events", EVENT_COLUMNS, "id", eventRowSchema, scope, {
    narrow: eventsBetween(from, through), maxRows,
  });
}

/** The question how many events `fetchEventsBetween` would read now. */
export const countEventsBetween = (client: ReceivingDb, scope: CustodyScope, from: string, through: string): CountedRead => ({
  client, table: "physical_stock_events", columns: "id", refuse: refuseRead,
  narrow: (query) => eventsBetween(from, through)(query.eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId)),
});
