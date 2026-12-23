import { vi } from "vitest";

import type { ReceivingDb } from "../receiving-catalog";

/**
 * A synthetic venue behind a stand-in for the caller's session client. It
 * applies the filters it is sent, in id order, the way PostgREST would, and
 * records each relation read. `leaky` relations ignore every filter, so a test
 * can prove the reader refuses a row it did not ask for.
 */

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const USER = id(1), ACTOR = id(2), BUSINESS = id(3), VENUE = id(4), OTHER_VENUE = id(5), OTHER_BUSINESS = id(6), PLACE = id(7);
export const LOT = id(100), PACKAGE = id(200), RECEIPT = id(300), LINE = id(400), WINE = id(500);
export const SCOPE = { actorId: ACTOR, tenantId: BUSINESS, venueId: VENUE };
export const NOW = new Date("2026-12-01T12:00:00.000Z");
export const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

type Row = Record<string, unknown>;
const owned = { owner_tenant_id: BUSINESS, venue_id: VENUE };
const snapshot = { wine_id: WINE, package_id: PACKAGE, producer_name: "Producer", wine_name: "Cuvee",
  vintage_kind: "year", vintage_year: 2020, volume_ml: 750 };

export const grant = (overrides: Row = {}): Row => ({ id: id(20), actor_id: ACTOR, tenant_id: BUSINESS, tenant_kind: "business",
  scope_kind: "venue", venue_id: VENUE, role_label: "staff", can_view_catalog: true, view_cost: true, revoked_at: null, ...overrides });
export const event = (n: number, kind: string, before: unknown, after: unknown, days: number, reverses: string | null = null): Row => ({
  id: id(1000 + n), ...owned, lot_id: LOT, event_kind: kind, before_state: before, after_state: after,
  occurred_at: daysAgo(days), reverses_event_id: reverses });
export const pourRow = (n: number, ml: number, days: number) => event(n, "pour", { remainingMl: 750 }, { remainingMl: 750 - ml }, days);
export const lotRow = (n = 0, received = daysAgo(60), corrects: string | null = null): Row => ({
  id: id(100 + n), owner_tenant_id: BUSINESS, package_id: PACKAGE, package_volume_ml: 750, origin_disposition_id: id(600 + n),
  disposition: { id: id(600 + n), owner_tenant_id: BUSINESS, receipt_line_id: id(400 + n),
    line: { id: id(400 + n), ...owned, received_package_id: PACKAGE, receipt_id: id(300 + n), identity_snapshot: snapshot,
      receipt: { id: id(300 + n), ...owned, received_at: received, corrects_receipt_id: corrects } } } });
export const costRow = (n: number, amount: string, currency = "USD"): Row => ({ id: id(700 + n), ...owned, receipt_id: id(300 + n),
  receipt_line_id: id(400 + n), component_kind: "product", basis: "per_package", normalization_status: "normalized",
  amount_minor: amount, currency });
export const reversalRow = (n: number): Row => ({ id: id(800 + n), ...owned, receipt_id: id(300 + n), kind: "reverse" });

/** A tracked bottle as `physical_bottles` holds it, at the place the stock page shows unless another is given. */
export const bottleRow = (n: number, place = PLACE, status = "sealed", lotId = LOT): Row => ({
  id: id(2000 + n), ...owned, lot_id: lotId, custody_location_id: place, status, retired: false });
/** A sealed balance with its joined chain, as the full stock reader selects it. */
export const balanceRow = (n: number): Row => {
  const lot = lotRow(n), { disposition } = lot as { disposition: { line: Row } };
  return { id: lot.id, owner_tenant_id: BUSINESS, lot_id: lot.id, account_id: id(900), unit_kind: "package", quantity: 1, posting_version: 1,
    account: { id: id(900), owner_tenant_id: BUSINESS, custody_location_id: PLACE, kind: "available_sealed", unit_kind: "package", active: true,
      location: { id: PLACE, tenant_id: BUSINESS, venue_id: VENUE, name: "Cellar", active: true } },
    lot: { ...lot, disposition: { ...disposition, line: { ...disposition.line, package_volume_ml: 750 } } } };
};

/** One page of `pilot_stock_summary`: sealed balances and one open bottle. */
export function stockPage(packages: Record<string, number>, openMl?: number) {
  const lots = Object.entries(packages).sort(([a], [b]) => (a < b ? -1 : 1)).map(([lotId, quantity]) => ({
    key: `1:${lotId}:${id(900)}`, kind: "lot", lot_id: lotId, account_id: id(900), ...owned, custody_location_id: PLACE,
    location_label: "Cellar", package_count: quantity, package_volume_ml: 750, lot_package_id: PACKAGE, line_package_id: PACKAGE,
    line_volume_ml: 750, identity_snapshot: snapshot }));
  const open = openMl === undefined ? [] : [{ key: `2:${id(950)}`, kind: "open", bottle_id: id(950), ...owned, lot_id: LOT,
    wine_id: WINE, package_id: PACKAGE, captured_capacity_ml: 750, remaining_ml: openMl, state_version: 2, status: "open",
    custody_location_id: PLACE, location_label: "Cellar", identity_snapshot: snapshot }];
  const rows = [...lots, ...open];
  return { rows, next: null, total: rows.length, fingerprint: "f" };
}

/** Sealed tracked bottles of the lot at one place, as the summary groups them. */
export const sealedGroup = (bottles: number, place = PLACE) => ({ key: `3:${LOT}:${place}:sealed`, kind: "group", bottles, bottle_id: id(960), ...owned,
  lot_id: LOT, wine_id: WINE, package_id: PACKAGE, captured_capacity_ml: 750, remaining_ml: 750, state_version: 1, status: "sealed",
  custody_location_id: place, location_label: "Room", identity_snapshot: snapshot });

export type VenueOptions = {
  tables?: Record<string, Row[]>;
  leaky?: string[];
  errors?: Record<string, unknown>;
  rpc?: (name: string) => { data: unknown; error: unknown };
  /** Runs when a relation is read, before its rows are chosen. */
  onRead?: (table: string, tables: Record<string, Row[]>) => void;
  pageCap?: number;
};

const at = (row: Row, path: string) => path.split(".").reduce<unknown>((value, key) => (value as Row | undefined)?.[key], row);
const text = (value: unknown) => String(value);
/** `a.eq.1,and(b.eq.2,c.gt.3)`: the conditions PostgREST joins with OR, one level of AND inside. */
function anyOf(row: Row, expression: string): boolean {
  return (expression.match(/and\([^)]*\)|[^,]+/g) ?? []).some((term) =>
    (term.startsWith("and(") ? term.slice(4, -1).split(",") : [term]).every((condition) => {
      const [, column, operator, wanted] = /^([\w.]+)\.(eq|gt)\.(.+)$/.exec(condition)!;
      return operator === "eq" ? text(at(row, column)) === wanted : text(at(row, column)) > wanted;
    }));
}

export function venueClient(options: VenueOptions = {}) {
  const tables: Record<string, Row[]> = {
    scope_grants: [grant()],
    actors: [{ id: ACTOR, disabled_at: null }],
    tenants: [{ id: BUSINESS, name: "Business", kind: "business", archived_at: null }],
    venues: [{ id: VENUE, business_id: BUSINESS, name: "Venue", archived_at: null }],
    physical_stock_events: [pourRow(1, 280, 2)],
    stock_lots: [lotRow()],
    stock_movements: [],
    stock_receipt_costs: [costRow(0, "1500")],
    physical_bottles: [bottleRow(1)],
    ...options.tables,
  };
  const reads: { table: string; columns: string; countOnly: boolean; filters: [string, string, unknown][] }[] = [];
  const from = (table: string) => {
    const read = { table, columns: "", countOnly: false, filters: [] as [string, string, unknown][] };
    reads.push(read);
    const tests: ((row: Row) => boolean)[] = [];
    let limit = Infinity, offset = 0, countOnly = false;
    const chain: Record<string, unknown> = {};
    const filter = (name: string, test: (value: unknown, wanted: unknown) => boolean) => {
      chain[name] = (column: string, wanted: unknown) => {
        read.filters.push([name, column, wanted]);
        tests.push((row) => test(at(row, column), wanted));
        return chain;
      };
    };
    filter("eq", (value, wanted) => value === wanted);
    filter("is", (value, wanted) => value === wanted);
    filter("in", (value, wanted) => (wanted as unknown[]).includes(value));
    filter("gt", (value, wanted) => text(value) > text(wanted));
    filter("lt", (value, wanted) => text(value) < text(wanted));
    filter("gte", (value, wanted) => (typeof wanted === "number" ? Number(value) >= wanted : Date.parse(text(value)) >= Date.parse(text(wanted))));
    chain.not = (column: string, operator: string, list: string) => {
      read.filters.push([`not.${operator}`, column, list]);
      tests.push((row) => !list.slice(1, -1).split(",").includes(text(at(row, column))));
      return chain;
    };
    chain.or = (expression: string) => {
      read.filters.push(["or", "", expression]);
      tests.push((row) => anyOf(row, expression));
      return chain;
    };
    chain.select = (columns: string, how?: { head?: boolean }) => {
      read.columns = columns;
      countOnly = read.countOnly = how?.head === true;
      return chain;
    };
    chain.order = () => chain;
    chain.range = (first: number, last: number) => { offset = first; limit = last - first + 1; return chain; };
    chain.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
      options.onRead?.(table, tables);
      const error = options.errors?.[table];
      if (error) return Promise.resolve({ data: null, error }).then(resolve, reject);
      const used = options.leaky?.includes(table) ? [] : tests;
      const matching = (tables[table] ?? []).filter((row) => used.every((test) => test(row)));
      if (countOnly) return Promise.resolve({ data: null, count: matching.length, error: null }).then(resolve, reject);
      const rows = matching.sort((a, b) => (text(a.id) < text(b.id) ? -1 : 1)).slice(offset, offset + Math.min(limit, options.pageCap ?? 1000));
      return Promise.resolve({ data: structuredClone(rows), error: null }).then(resolve, reject);
    };
    return chain;
  };
  const client = {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: USER } }, error: null })) },
    from: vi.fn(from),
    rpc: vi.fn(async (name: string) => {
      options.onRead?.(name, tables);
      return options.rpc?.(name) ?? { data: stockPage({ [LOT]: 4 }), error: null };
    }),
  };
  return { client: client as unknown as ReceivingDb, tables, reads, tablesRead: () => reads.map((read) => read.table) };
}
