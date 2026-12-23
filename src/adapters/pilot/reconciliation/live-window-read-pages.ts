import type { z } from "zod";

import type { CustodyScope } from "@/domains/custody/contract";
import { chunked } from "../pos-window-read";
import type { ReceivingDb } from "../receiving-catalog";
import { inTurns, readComplete, type ReadQuery, type ReadRefusal } from "./live-window-complete-read";
import {
  eventRowSchema,
  lotRowSchema,
  ReconciliationReadError,
  reconciliationRowSchema,
  type CountReconciliationRow,
  type LotHistoryRow,
  type PhysicalEventRow,
  type ReconciliationReadErrorCode,
} from "./live-window-schemas";

export const MAX_ROWS_PER_TABLE = 10_000;
/**
 * The most rows of one kind between two neighbouring counts. A venue that counts once a month has
 * far more sales between them than one calculation takes. They are read, and each wine then
 * stands or falls by its own.
 */
export const MAX_ROWS_PER_STRETCH = 30_000;

export const EVENT_COLUMNS = "id,operation_id,owner_tenant_id,venue_id,bottle_id,lot_id,custody_location_id,"
  + "event_kind,before_state,after_state,occurred_at,reverses_event_id,movement_id";

export const LOT_PROJECTION = "id,owner_tenant_id,package_id,package_volume_ml,origin_disposition_id,"
  + "disposition:receipt_line_dispositions!stock_lots_origin_disposition_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,receipt_line_id,"
  + "line:receipt_lines!receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,venue_id,received_package_id,received_packages,identity_snapshot,receipt_id,"
  + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner(id,owner_tenant_id,venue_id,received_at)))";

const REFUSALS: Record<ReadRefusal, ReconciliationReadErrorCode> = {
  unavailable: "reconciliation_read_unavailable",
  too_many: "reconciliation_limit_exceeded",
  cursor: "reconciliation_cursor_invalid",
  changed: "reconciliation_records_changed",
};
export const refuseRead = (reason: ReadRefusal) => new ReconciliationReadError(REFUSALS[reason]);

export type ScopedPageOptions = {
  ownerColumn?: string;
  venueColumn?: string;
  /** Filters beside the owner and venue ones, which are always applied. */
  narrow?: (query: ReadQuery) => ReadQuery;
  maxRows?: number;
  recount?: false;
};

function parseRow<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
  return parsed.data;
}

/** Every matching row of one of the venue's tables. More than `maxRows` is refused, never cut. */
export async function readScopedPages<T extends Record<string, unknown>>(
  client: ReceivingDb,
  table: string,
  columns: string,
  key: keyof T & string,
  schema: z.ZodType<T>,
  scope: CustodyScope,
  options: ScopedPageOptions = {},
): Promise<T[]> {
  const ownerColumn = options.ownerColumn ?? "owner_tenant_id";
  const venueColumn = options.venueColumn ?? "venue_id";
  return readComplete({
    client, table, columns, key, keyOf: (row) => String(row[key]), maxRows: options.maxRows ?? MAX_ROWS_PER_TABLE,
    refuse: refuseRead, recount: options.recount,
    narrow: (query) => {
      const own = query.eq(ownerColumn, scope.tenantId).eq(venueColumn, scope.venueId);
      return options.narrow ? options.narrow(own) : own;
    },
    parse: (item) => {
      const row = parseRow(schema, item);
      if (row[ownerColumn] !== scope.tenantId || row[venueColumn] !== scope.venueId) {
        throw new ReconciliationReadError("reconciliation_scope_mismatch");
      }
      return row;
    },
  });
}

export async function readHistoricalLots(client: ReceivingDb, scope: CustodyScope): Promise<LotHistoryRow[]> {
  return readComplete({
    client, table: "stock_lots", columns: LOT_PROJECTION, key: "id", keyOf: (row) => row.id,
    maxRows: MAX_ROWS_PER_TABLE, refuse: refuseRead,
    narrow: (query) => query
      .eq("owner_tenant_id", scope.tenantId)
      .eq("disposition.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.venue_id", scope.venueId)
      .eq("disposition.line.receipt.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.receipt.venue_id", scope.venueId),
    parse: (item) => {
      const r = parseRow(lotRowSchema, item);
      const d = r.disposition;
      const l = d.line;
      if ([r.owner_tenant_id, d.owner_tenant_id, l.owner_tenant_id, l.receipt.owner_tenant_id].some((id) => id !== scope.tenantId)
        || l.venue_id !== scope.venueId || l.receipt.venue_id !== scope.venueId
        || r.origin_disposition_id !== d.id || d.receipt_line_id !== l.id || l.receipt_id !== l.receipt.id
        || r.package_id !== l.received_package_id || l.identity_snapshot.package_id !== r.package_id) {
        throw new ReconciliationReadError("reconciliation_scope_mismatch");
      }
      return r;
    },
  });
}

export async function readSessionReconciliations(
  client: ReceivingDb,
  sessionIds: readonly string[],
): Promise<CountReconciliationRow[]> {
  const allowed = new Set(sessionIds);
  return inTurns(chunked(sessionIds).map((chunk) => () => readComplete({
    client, table: "pilot_count_reconciliations", columns: "session_id,operation_id,observed_at",
    key: "session_id", keyOf: (row) => row.session_id, maxRows: MAX_ROWS_PER_TABLE, refuse: refuseRead, recount: false,
    narrow: (query) => query.in("session_id", chunk),
    parse: (item) => {
      const row = parseRow(reconciliationRowSchema, item);
      if (!allowed.has(row.session_id)) throw new ReconciliationReadError("reconciliation_scope_mismatch");
      return row;
    },
  })));
}

/** Every row of a venue table whose `column` holds one of `values`. Each list is read to its end. */
export async function readScopedByValues<T extends Record<string, unknown>>(
  client: ReceivingDb, table: string, columns: string, schema: z.ZodType<T>, scope: CustodyScope,
  column: string, values: readonly string[], narrow: (query: ReadQuery) => ReadQuery = (query) => query,
): Promise<T[]> {
  const allowed = new Set(values);
  const rows = await inTurns(chunked([...allowed].sort()).map((chunk) => () =>
    readScopedPages(client, table, columns, "id", schema, scope, {
      narrow: (query) => narrow(query.in(column, chunk)), ...(column === "id" ? { recount: false } : {}),
    })));
  if (rows.some((row) => !allowed.has(String(row[column])))) throw new ReconciliationReadError("reconciliation_scope_mismatch");
  return rows;
}

/** The events with these ids. One that cannot be read is refused, never left out. */
export async function readReferencedEvents(
  client: ReceivingDb, scope: CustodyScope, ids: readonly string[],
): Promise<PhysicalEventRow[]> {
  const rows = await readScopedByValues(client, "physical_stock_events", EVENT_COLUMNS, eventRowSchema, scope, "id", ids);
  if (rows.length !== new Set(ids).size) {
    throw new ReconciliationReadError("reconciliation_read_unavailable", "referenced_event_missing");
  }
  return rows;
}
