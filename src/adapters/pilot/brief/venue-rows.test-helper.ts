import { FAKE_ACTOR, FAKE_BUSINESS_A, FAKE_USER, FAKE_VENUE_A1, fakeVenueGrant } from "@/test/fixtures/pilot-scope-client";
import type { ReceivingDb } from "../receiving-catalog";

export type Row = Record<string, unknown>;
export const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const SCOPE = { actorId: FAKE_ACTOR, tenantId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };

/** The answer of the count proposal list, given as the table of this name. */
export const COUNT_LIST = "pilot_agent_list_proposals_by_kind";

/** The answer of the stock level read. A venue has no levels unless a test gives it some. */
export const LEVELS_READ = "pilot_read_stock_levels";
const noLevels = { version: 1, businessId: SCOPE.tenantId, venueId: SCOPE.venueId, canEdit: true, levels: [] };

/** An in-memory venue that applies the filters, order and page it is asked for, as the Data API does. */
export function venueClient(tables: Record<string, Row[]>, options: { failing?: readonly string[]; ignoreFilters?: boolean; rowCap?: number; answers?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  const from = (table: string) => {
    calls.push(table);
    const tests: ((row: Row) => boolean)[] = [];
    const orders: { column: string; ascending: boolean }[] = [];
    let window: [number, number] = [0, Number.MAX_SAFE_INTEGER];
    const chain = {
      select: () => chain,
      eq: (column: string, value: unknown) => { tests.push((row) => row[column] === value); return chain; },
      is: (column: string, value: unknown) => { tests.push((row) => row[column] === value); return chain; },
      in: (column: string, values: unknown[]) => { tests.push((row) => values.includes(row[column])); return chain; },
      gt: (column: string, value: string) => { tests.push((row) => String(row[column]) > value); return chain; },
      or: () => chain,
      limit: () => chain,
      order: (column: string, opts?: { ascending?: boolean }) => { orders.push({ column, ascending: opts?.ascending !== false }); return chain; },
      range: (start: number, end: number) => { window = [start, end]; return chain; },
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
        if (options.failing?.includes(table)) return Promise.resolve({ data: null, error: { code: "XX000" } }).then(resolve, reject);
        const rows = (tables[table] ?? (table === "scope_grants" ? [fakeVenueGrant()] : [])).filter((row) => options.ignoreFilters || tests.every((test) => test(row)))
          .sort((a, b) => {
            for (const { column, ascending } of orders) {
              const left = String(a[column]), right = String(b[column]);
              if (left !== right) return (left < right ? -1 : 1) * (ascending ? 1 : -1);
            }
            return 0;
          })
          .slice(window[0], Math.min(window[1] + 1, window[0] + (options.rowCap ?? Number.MAX_SAFE_INTEGER)));
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return chain;
  };
  const auth = { getUser: async () => ({ data: { user: { id: FAKE_USER } }, error: null }) };
  const rpc = async (name: string) => {
    calls.push(name);
    return options.failing?.includes(name) ? { data: null, error: { code: "XX000" } } : { data: options.answers?.[name] ?? tables[name] ?? (name === LEVELS_READ ? noLevels : []), error: null };
  };
  return { client: { from, auth, rpc } as unknown as ReceivingDb, calls };
}

/** The tables that decide who may see the venue, with one grant a test can change while a read is running. */
export function accessTables(capabilities: Row = {}) {
  const grant: Row = fakeVenueGrant({
    id: id(900), granted_at: "2026-12-01T00:00:00Z", can_service: false, can_count: false, can_manage_collection: false,
    can_reconcile_pos: false, can_manage_places: false, can_place_sealed: false, ...capabilities,
  });
  return {
    grant,
    tables: {
      scope_grants: [grant],
      tenants: [{ id: FAKE_BUSINESS_A, name: "Business A", kind: "business" }],
      venues: [{ id: FAKE_VENUE_A1, business_id: FAKE_BUSINESS_A, name: "Venue A1" }],
    },
  };
}

export const openEvent = (n: number, bottle: number, occurredAt: string, overrides: Row = {}): Row => ({
  id: id(n), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, bottle_id: id(bottle), event_kind: "open", occurred_at: occurredAt, ...overrides,
});

export const countSession = (n: number, cutoff: string, overrides: Row = {}): Row => ({
  id: id(n), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, cutoff, ...overrides,
});

/** One count proposal that was confirmed: standing, or undone by a second saved count. */
export const countProposal = (session: number, undoneBy: number | null = null): Row => ({
  kind: "count.commit", undoState: undoneBy === null ? "not_undone" : "undone",
  result: { sessionId: id(session) }, undoResult: undoneBy === null ? null : { sessionId: id(undoneBy) },
});

const identity = { wineId: id(700), packageId: id(701), producerName: "Sample Estate", wineName: "Hill Red", vintageKind: "year" as const, vintageYear: 2019, volumeMl: 750 };

export const located = (bottle: number, status: "sealed" | "open" | "closed", remainingMl: number) => ({
  bottle: { tenantId: SCOPE.tenantId, venueId: SCOPE.venueId, bottleId: id(bottle), lotId: id(702), wineId: id(700), capturedCapacityMl: 750, remainingMl, stateVersion: 1, status },
  custodyLocationId: id(703), locationLabel: "Bar fridge", identity,
});

export const sealedLot = (packageCount: number) => ({
  lotId: id(702), tenantId: SCOPE.tenantId, venueId: SCOPE.venueId, custodyLocationId: id(703), locationLabel: "Cellar",
  packageCount, packageVolumeMl: 750, materializedCount: 0, identity,
});
