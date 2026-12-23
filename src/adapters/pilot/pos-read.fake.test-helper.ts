import type { ReceivingDb } from "./receiving-catalog";
import { event, id, observation, scope } from "@/domains/pilot/pos/fixtures.test-helper";

type Row = Record<string, unknown>;
export type Asked = { table: string; filters: string[] };
const cell = (row: Row, path: string) => path.split(".").reduce<unknown>((value, key) => (value as Row | null | undefined)?.[key], row);

/** Applies the filters a read asks for, as the database would. It can return short pages, or ignore the owner and venue filters of a table. */
export function fakeDatabase(tables: Record<string, Row[]>, { pageRows = 1000, unfiltered = [] as string[], failure, beforeAnswer }: { pageRows?: number; unfiltered?: string[]; failure?: { table: string; afterPage: number }; beforeAnswer?: (table: string, call: number) => void } = {}) {
  const asked: Asked[] = [], selects: string[] = [], calls: Record<string, number> = {};
  const from = (table: string) => {
    const tests: ((row: Row) => boolean)[] = [], filters: string[] = [];
    let key: string | undefined, most = Infinity, counted = false, head = false;
    const add = (name: string, test: (row: Row) => boolean) => { filters.push(name); tests.push(test); return query; };
    const query = {
      select: (columns: string, asked?: { count?: string; head?: boolean }) => { selects.push(columns); counted = asked?.count === "exact"; head = asked?.head === true; return query; },
      eq: (column: string, value: unknown) => add(`${column} eq ${String(value)}`, row => cell(row, column) === value),
      neq: (column: string, value: unknown) => add(`${column} neq ${String(value)}`, row => cell(row, column) !== value),
      is: (column: string, value: unknown) => add(`${column} is`, row => cell(row, column) === value),
      gt: (column: string, value: string) => add(`${column} gt`, row => String(cell(row, column)) > value),
      gte: (column: string, value: string) => add(`${column} gte`, row => Date.parse(String(cell(row, column))) >= Date.parse(value)),
      lt: (column: string, value: string) => add(`${column} lt`, row => Date.parse(String(cell(row, column))) < Date.parse(value)),
      in: (column: string, values: unknown[]) => { if (values.length > 100) throw new Error("list too long"); return add(`${column} in`, row => values.includes(cell(row, column))); },
      filter: (column: string, operator: string, list: string) => {
        if (operator !== "in" || !list.startsWith("(") || !list.endsWith(")")) throw new Error("unexpected filter");
        const values = JSON.parse(`[${list.slice(1, -1)}]`) as string[];
        return add(`${column} in`, row => values.includes(String(cell(row, column))));
      },
      order: (column: string) => { key = column; return query; },
      range: () => query,
      limit: (count: number) => { most = count; return query; },
      then: (resolve: (value: unknown) => unknown) => {
        calls[table] = (calls[table] ?? 0) + 1;
        asked.push({ table, filters });
        beforeAnswer?.(table, calls[table]);
        if (failure?.table === table && calls[table] > failure.afterPage) return Promise.resolve({ data: null, error: { code: "42501" } }).then(resolve);
        const owned = unfiltered.includes(table) ? tests.filter((_, n) => !/ eq /.test(filters[n])) : tests;
        const rows = (tables[table] ?? []).filter(row => owned.every(test => test(row)));
        if (key) rows.sort((a, b) => String(a[key!]) < String(b[key!]) ? -1 : 1);
        return Promise.resolve({ data: head ? null : (key || most < Infinity ? rows.slice(0, pageRows) : rows).slice(0, most), error: null, count: counted ? rows.length : null }).then(resolve);
      },
    };
    return query;
  };
  return { client: { from } as unknown as ReceivingDb, asked, selects, calls };
}

export const lotId = id(40);
export const saleRow = (n: number, occurredAt: string, extra: Row = {}): Row => ({ id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, package_id: observation.packageId, source_system: "manual_pos", source_event_id: `Till-${n}`, source_revision: "1", quantity_ml: 150, financial_status: "sale", occurred_at: occurredAt, recorded_at: occurredAt, source_ref: "Register", provenance: "manual", ...extra });
export const pourRow = (n: number, occurredAt: string, extra: Row = {}): Row => ({ id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, bottle_id: event.bottleId, lot_id: lotId, event_kind: "pour", before_state: { remainingMl: 600 }, after_state: { remainingMl: 450 }, occurred_at: occurredAt, reverses_event_id: null, ...extra });
export const undoRow = (n: number, occurredAt: string, reverses: number): Row => pourRow(n, occurredAt, { event_kind: "undo", before_state: { remainingMl: 450 }, after_state: { remainingMl: 600 }, reverses_event_id: id(reverses) });
export const linkRow = (n: number, sale: number, pour: number, extra: Row = {}): Row => ({ id: id(n), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, observation_id: id(sale), physical_event_id: id(pour), linked_at: "2026-12-01T12:00:00Z", ...extra });
export const lotRow = (n = 40, extra: Row = {}): Row => ({ id: id(n), owner_tenant_id: scope.tenantId, package_id: observation.packageId, origin_disposition_id: id(50), disposition: { id: id(50), owner_tenant_id: scope.tenantId, receipt_line_id: id(51), line: { id: id(51), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, received_package_id: observation.packageId, receipt_id: id(52), receipt: { id: id(52), owner_tenant_id: scope.tenantId, venue_id: scope.venueId } } }, ...extra });
export const grantRow: Row = { actor_id: scope.actorId, tenant_id: scope.tenantId, tenant_kind: "business", scope_kind: "venue", venue_id: scope.venueId, can_reconcile_pos: true, revoked_at: null };
