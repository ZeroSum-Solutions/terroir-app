import { vi } from "vitest";

import type { CustodyScope } from "@/domains/custody/contract";
import { micros } from "@/domains/pilot/reconciliation/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { currentStockTables } from "./live-window.stock.test-helper";

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const SCOPE: CustodyScope = { tenantId: id(1), venueId: id(2), actorId: id(3) };
export const OPEN_AT = "2026-12-20T16:00:00.000000Z";
export const CLOSE_AT = "2026-12-20T23:30:00.000000Z";
export const NOW = () => new Date("2026-12-20T23:35:00.000Z");

export const UNDONE_LIST_RPC = "pilot_agent_list_proposals_by_kind";

export type TableMap = Record<string, { data: unknown; error: unknown }>;
export type RecordedQuery = {
  table: string;
  eqs: [string, unknown][];
  ins: [string, string[]][];
  gtes: [string, string][];
  ltes: [string, string][];
  lts: [string, string][];
  /** True for a question that asks only how many rows match. */
  head: boolean;
};

/** `rowCap` is the server's own page limit. `beforeAnswer` runs first for each answer, so a test can add rows mid-read. */
export type StubOptions = { rowCap?: number; beforeAnswer?: (query: RecordedQuery, tables: TableMap) => void };

/** `or("a.gt.1,and(a.eq.1,b.gt.2)")`: the only shape a two-column cursor needs. */
function afterPair(filter: string) {
  const parts = /^(\w+)\.gt\.([^,]+),and\(\1\.eq\.\2,(\w+)\.gt\.([^)]+)\)$/.exec(filter);
  if (!parts) throw new Error(`unexpected or filter: ${filter}`);
  const [, first, a, second, b] = parts;
  return (row: Record<string, unknown>) => String(row[first]) > a || (row[first] === a && String(row[second]) > b);
}

/** Reads a column, or a `column->>key` path the way PostgREST does. */
function columnValue(row: Record<string, unknown>, column: string): unknown {
  const [name, key] = column.split("->>");
  return key ? (row[name] as Record<string, unknown> | null)?.[key] : row[name];
}

function compareBound(value: unknown, bound: string): number {
  const str = String(value);
  if (/T\d{2}:\d{2}:\d{2}/.test(str) && /T\d{2}:\d{2}:\d{2}/.test(bound)) {
    const a = micros(str);
    const b = micros(bound);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return str < bound ? -1 : str > bound ? 1 : 0;
}

/** The caller's own grant: a venue grant that may view the catalog, unless a test supplies another. */
const DEFAULT_GRANTS = [{
  actor_id: SCOPE.actorId, tenant_id: SCOPE.tenantId, tenant_kind: "business",
  scope_kind: "venue", venue_id: SCOPE.venueId, can_view_catalog: true, revoked_at: null,
}];

export function stubDb(given: TableMap, options: StubOptions = {}) {
  const tables: TableMap = { scope_grants: { data: DEFAULT_GRANTS, error: null }, ...currentStockTables(given, SCOPE), ...given };
  const queried: string[] = [];
  const queries: RecordedQuery[] = [];
  // RPC answers are looked up by function name; the only one this reader calls lists count proposals.
  const rpc = vi.fn(async (name: string) => tables[name] ?? { data: name === UNDONE_LIST_RPC ? [] : null, error: null });
  const client = {
    rpc,
    from(table: string) {
      queried.push(table);
      const record: RecordedQuery = { table, eqs: [], ins: [], gtes: [], ltes: [], lts: [], head: false };
      queries.push(record);
      let after: [string, string] | null = null;
      let rangeLimit: [number, number] | null = null;
      const orderBy: string[] = [];
      const chain: Record<string, unknown> = {};
      const tests: ((row: Record<string, unknown>) => boolean)[] = [];
      let counted = false;
      chain.select = (_columns: string, asked?: { count?: string; head?: boolean }) => {
        counted = asked?.count === "exact";
        record.head = asked?.head === true;
        return chain;
      };
      chain.or = (filter: string) => { tests.push(afterPair(filter)); return chain; };
      chain.filter = (col: string, operator: string, list: string) => {
        if (operator !== "in") throw new Error(`unexpected filter: ${operator}`);
        record.ins.push([col, JSON.parse(`[${list.slice(1, -1)}]`) as string[]]);
        return chain;
      };
      chain.lt = (col: string, val: unknown) => { record.lts.push([col, String(val)]); return chain; };
      chain.eq = (col: string, val: unknown) => { record.eqs.push([col, val]); return chain; };
      chain.is = (col: string, val: unknown) => { record.eqs.push([col, val]); return chain; };
      chain.order = (col: string) => { orderBy.push(col); return chain; };
      chain.range = (from: number, to: number) => { rangeLimit = [from, to]; return chain; };
      chain.in = (col: string, vals: string[]) => { record.ins.push([col, vals]); return chain; };
      chain.gt = (col: string, val: unknown) => { after = [col, String(val)]; return chain; };
      chain.gte = (col: string, val: unknown) => { record.gtes.push([col, String(val)]); return chain; };
      chain.lte = (col: string, val: unknown) => { record.ltes.push([col, String(val)]); return chain; };
      chain.then = (resolve: (v: unknown) => unknown) => {
        options.beforeAnswer?.(record, tables);
        const res = tables[table] ?? { data: [], error: null };
        if (res.error || !Array.isArray(res.data)) return Promise.resolve(res).then(resolve);
        let rows = [...(res.data as Record<string, unknown>[])];
        rows.sort((a, b) => orderBy.reduce((order, col) => order || String(a[col]).localeCompare(String(b[col])), 0));
        for (const [col, val] of record.eqs) {
          if (!col.includes(".") && col !== "owner_tenant_id" && col !== "venue_id" && col !== "business_id") {
            rows = rows.filter((r) => columnValue(r, col) === val);
          }
        }
        for (const [col, vals] of record.ins) rows = rows.filter((r) => vals.includes(String(r[col])));
        for (const [col, val] of record.gtes) rows = rows.filter((r) => compareBound(r[col], val) >= 0);
        for (const [col, val] of record.ltes) rows = rows.filter((r) => compareBound(r[col], val) <= 0);
        for (const [col, val] of record.lts) rows = rows.filter((r) => compareBound(r[col], val) < 0);
        rows = rows.filter((r) => tests.every((test) => test(r)));
        if (after) rows = rows.filter((r) => String(r[after![0]]) > after![1]);
        const count = counted ? rows.length : null;
        if (rangeLimit) rows = rows.slice(rangeLimit[0], rangeLimit[1] + 1);
        rows = rows.slice(0, options.rowCap ?? 1000);
        return Promise.resolve({ data: record.head ? null : rows, error: null, count }).then(resolve);
      };
      return chain;
    },
  } as unknown as ReceivingDb;
  return { client, queried, queries, rpc };
}

export function lotRow(lotId: string, packageId: string, wineId: string, wineName: string, receiptId = id(500)) {
  return {
    id: lotId, owner_tenant_id: SCOPE.tenantId, package_id: packageId, package_volume_ml: 750,
    origin_disposition_id: id(501),
    disposition: {
      id: id(501), owner_tenant_id: SCOPE.tenantId, receipt_line_id: id(502),
      line: {
        id: id(502), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId,
        received_package_id: packageId, received_packages: 10,
        identity_snapshot: {
          wine_id: wineId, package_id: packageId, producer_name: "Domaine Test",
          wine_name: wineName, vintage_year: 2021,
        },
        receipt_id: receiptId,
        receipt: { id: receiptId, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, received_at: "2026-12-19T10:00:00.000000Z" },
      },
    },
  };
}

export function threeBottleShortageTables(): TableMap {
  const openSession = id(10); const closeSession = id(11);
  const openOp = id(20); const closeOp = id(21);
  const pkg = id(100); const wine = id(101); const lot = id(102); const bottle = id(103); const nextBottle = id(104);
  const linkedSale = id(201); const voidObs = id(202);
  const linkedPour = id(301); const unlinkedPour = id(302); const linkId = id(401);
  return {
    pilot_count_sessions: {
      data: [
        { id: openSession, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, operation_id: id(12), cutoff: OPEN_AT },
        { id: closeSession, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, operation_id: id(13), cutoff: CLOSE_AT },
      ],
      error: null,
    },
    pilot_count_reconciliations: {
      data: [
        { session_id: openSession, operation_id: openOp, observed_at: OPEN_AT },
        { session_id: closeSession, operation_id: closeOp, observed_at: CLOSE_AT },
      ],
      error: null,
    },
    stock_lots: { data: [lotRow(lot, pkg, wine, "Reserve Pinot")], error: null },
    stock_movements: { data: [], error: null },
    pilot_v1_approved_catalog: { data: [], error: null },
    physical_stock_events: {
      data: [
        { id: id(310), operation_id: openOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lot, event_kind: "sealed_count", before_state: { packageCount: 10 }, after_state: { packageCount: 10 }, occurred_at: OPEN_AT, reverses_event_id: null },
        { id: id(311), operation_id: closeOp, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: null, lot_id: lot, event_kind: "sealed_count", before_state: { packageCount: 8 }, after_state: { packageCount: 6 }, occurred_at: CLOSE_AT, reverses_event_id: null },
        { id: id(312), operation_id: id(25), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: bottle, lot_id: lot, event_kind: "open", before_state: { remainingMl: 750 }, after_state: { remainingMl: 750 }, occurred_at: "2026-12-20T18:05:00.000000Z", reverses_event_id: null },
        { id: linkedPour, operation_id: id(22), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: bottle, lot_id: lot, event_kind: "pour", before_state: { remainingMl: 750 }, after_state: { remainingMl: 0 }, occurred_at: "2026-12-20T18:10:00.000000Z", reverses_event_id: null },
        { id: id(313), operation_id: id(26), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: bottle, lot_id: lot, event_kind: "close", before_state: { remainingMl: 0 }, after_state: { remainingMl: 0 }, occurred_at: "2026-12-20T18:15:00.000000Z", reverses_event_id: null },
        { id: id(314), operation_id: id(27), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: nextBottle, lot_id: lot, event_kind: "open", before_state: { remainingMl: 750 }, after_state: { remainingMl: 750 }, occurred_at: "2026-12-20T19:25:00.000000Z", reverses_event_id: null },
        { id: unlinkedPour, operation_id: id(23), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: nextBottle, lot_id: lot, event_kind: "pour", before_state: { remainingMl: 750 }, after_state: { remainingMl: 0 }, occurred_at: "2026-12-20T19:30:00.000000Z", reverses_event_id: null },
        { id: id(315), operation_id: id(28), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: nextBottle, lot_id: lot, event_kind: "close", before_state: { remainingMl: 0 }, after_state: { remainingMl: 0 }, occurred_at: "2026-12-20T19:35:00.000000Z", reverses_event_id: null },
      ],
      error: null,
    },
    pilot_pos_observations: {
      data: [
        { id: linkedSale, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, package_id: pkg, source_system: "synthetic_csv_v2", source_event_id: "sale-1", source_revision: "r1", quantity_ml: 750, financial_status: "sale", occurred_at: "2026-12-20T18:11:00.000000Z", recorded_at: "2026-12-20T18:11:05.000000Z", source_ref: "Check #101", provenance: "synthetic" },
        { id: voidObs, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, package_id: pkg, source_system: "synthetic_csv_v2", source_event_id: "void-2", source_revision: "r1", quantity_ml: 750, financial_status: "void", occurred_at: "2026-12-20T20:15:00.000000Z", recorded_at: "2026-12-20T20:15:05.000000Z", source_ref: "Void #118", provenance: "synthetic" },
      ],
      error: null,
    },
    pilot_pos_links: {
      data: [
        { id: linkId, owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, observation_id: linkedSale, physical_event_id: linkedPour, linked_at: "2026-12-20T18:12:00.000000Z" },
      ],
      error: null,
    },
  };
}
