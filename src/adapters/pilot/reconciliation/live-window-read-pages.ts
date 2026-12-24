import type { z } from "zod";

import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import {
  eventRowSchema,
  lotRowSchema,
  ReconciliationReadError,
  reconciliationRowSchema,
  type CountReconciliationRow,
  type LotHistoryRow,
  type PhysicalEventRow,
} from "./live-window-schemas";

export const MAX_ROWS_PER_TABLE = 10_000;
export const PAGE_SIZE = 1000;
const CHUNK_SIZE = 100;

export const EVENT_COLUMNS = "id,operation_id,owner_tenant_id,venue_id,bottle_id,lot_id,custody_location_id,"
  + "event_kind,before_state,after_state,occurred_at,reverses_event_id,movement_id";

export const MOVEMENT_COLUMNS = "id,owner_tenant_id,venue_id,receipt_id,kind,occurred_at,reverses_movement_id";

export const LOT_PROJECTION = "id,owner_tenant_id,package_id,package_volume_ml,origin_disposition_id,"
  + "disposition:receipt_line_dispositions!stock_lots_origin_disposition_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,receipt_line_id,"
  + "line:receipt_lines!receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,venue_id,received_package_id,received_packages,identity_snapshot,receipt_id,"
  + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner(id,owner_tenant_id,venue_id,destination_location_id,received_at)))";

export type ScopedPageOptions = {
  ownerColumn?: string;
  venueColumn?: string;
  eqFilter?: Record<string, string>;
  inFilter?: { column: string; values: readonly string[] };
  gteFilter?: { column: string; value: string };
  lteFilter?: { column: string; value: string };
  maxRows?: number;
};

function parseRow<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
  return parsed.data;
}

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
  const rows: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    let query = client.from(table).select(columns)
      .eq(ownerColumn, scope.tenantId)
      .eq(venueColumn, scope.venueId);
    if (options.eqFilter) {
      for (const [col, val] of Object.entries(options.eqFilter)) query = query.eq(col, val);
    }
    if (options.inFilter) query = query.in(options.inFilter.column, [...options.inFilter.values]);
    if (options.gteFilter) query = query.gte(options.gteFilter.column, options.gteFilter.value);
    if (options.lteFilter) query = query.lte(options.lteFilter.column, options.lteFilter.value);
    query = query.order(key).range(0, PAGE_SIZE - 1);
    if (cursor) query = query.gt(key, cursor);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) throw new ReconciliationReadError("reconciliation_read_unavailable");
    if (rows.length + data.length > (options.maxRows ?? MAX_ROWS_PER_TABLE)) {
      throw new ReconciliationReadError("reconciliation_limit_exceeded");
    }
    if (data.length === 0) return rows;
    for (const item of data) {
      const parsed = parseRow(schema, item);
      if (parsed[ownerColumn] !== scope.tenantId || parsed[venueColumn] !== scope.venueId) {
        throw new ReconciliationReadError("reconciliation_scope_mismatch");
      }
      const next = String(parsed[key]);
      if (cursor && next <= cursor) throw new ReconciliationReadError("reconciliation_cursor_invalid");
      cursor = next;
      rows.push(parsed);
    }
  }
}

export async function readHistoricalLots(client: ReceivingDb, scope: CustodyScope): Promise<LotHistoryRow[]> {
  const rows: LotHistoryRow[] = [];
  let cursor: string | undefined;
  for (;;) {
    let query = client.from("stock_lots").select(LOT_PROJECTION)
      .eq("owner_tenant_id", scope.tenantId)
      .eq("disposition.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.venue_id", scope.venueId)
      .eq("disposition.line.receipt.owner_tenant_id", scope.tenantId)
      .eq("disposition.line.receipt.venue_id", scope.venueId)
      .order("id").range(0, PAGE_SIZE - 1);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) throw new ReconciliationReadError("reconciliation_read_unavailable");
    if (rows.length + data.length > MAX_ROWS_PER_TABLE) {
      throw new ReconciliationReadError("reconciliation_limit_exceeded");
    }
    if (data.length === 0) return rows;
    for (const item of data) {
      const r = parseRow(lotRowSchema, item);
      const d = r.disposition;
      const l = d.line;
      if ([r.owner_tenant_id, d.owner_tenant_id, l.owner_tenant_id, l.receipt.owner_tenant_id].some((id) => id !== scope.tenantId)
        || l.venue_id !== scope.venueId || l.receipt.venue_id !== scope.venueId
        || r.origin_disposition_id !== d.id || d.receipt_line_id !== l.id || l.receipt_id !== l.receipt.id
        || r.package_id !== l.received_package_id || l.identity_snapshot.package_id !== r.package_id) {
        throw new ReconciliationReadError("reconciliation_scope_mismatch");
      }
      if (cursor && r.id <= cursor) throw new ReconciliationReadError("reconciliation_cursor_invalid");
      cursor = r.id;
      rows.push(r);
    }
  }
}

export async function readSessionReconciliations(
  client: ReceivingDb,
  sessionIds: readonly string[],
): Promise<CountReconciliationRow[]> {
  if (sessionIds.length === 0) return [];
  const allowed = new Set(sessionIds);
  const out: CountReconciliationRow[] = [];
  for (let i = 0; i < sessionIds.length; i += CHUNK_SIZE) {
    const chunk = sessionIds.slice(i, i + CHUNK_SIZE);
    const { data, error } = await client.from("pilot_count_reconciliations")
      .select("session_id,operation_id,observed_at")
      .in("session_id", chunk)
      .order("session_id");
    if (error || !Array.isArray(data)) throw new ReconciliationReadError("reconciliation_read_unavailable");
    for (const item of data) {
      const row = parseRow(reconciliationRowSchema, item);
      if (!allowed.has(row.session_id)) throw new ReconciliationReadError("reconciliation_scope_mismatch");
      out.push(row);
    }
  }
  return out;
}

export async function readReferencedEvents(
  client: ReceivingDb,
  scope: CustodyScope,
  ids: readonly string[],
): Promise<PhysicalEventRow[]> {
  if (ids.length === 0) return [];
  const allowed = new Set(ids);
  const out: PhysicalEventRow[] = [];
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const chunk = ids.slice(i, i + CHUNK_SIZE);
    const { data, error } = await client.from("physical_stock_events")
      .select(EVENT_COLUMNS)
      .eq("owner_tenant_id", scope.tenantId)
      .eq("venue_id", scope.venueId)
      .in("id", chunk)
      .order("id");
    if (error || !Array.isArray(data)) throw new ReconciliationReadError("reconciliation_read_unavailable");
    for (const item of data) {
      const row = parseRow(eventRowSchema, item);
      if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId || !allowed.has(row.id)) {
        throw new ReconciliationReadError("reconciliation_scope_mismatch");
      }
      out.push(row);
    }
  }
  return out;
}
