import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * An in-memory stand-in for the authenticated Supabase client, for unit tests.
 * Each table holds the rows row-level security would already let this actor
 * read; `eq`, `is` and `limit` are applied for real, so a missing scope filter
 * shows up as a wrong answer. No network, no database.
 */
export type FakeRow = Record<string, unknown>;
export type FakeTables = Record<string, FakeRow[]>;
export type FakeQuery = { table: string; filters: [string, unknown][] };

export type FakeClientOptions = {
  userId?: string | null;
  failing?: string[];
  throwing?: string[];
};

function matches(row: FakeRow, [column, expected]: [string, unknown]): boolean {
  const actual = row[column];
  if (typeof actual === "string" && typeof expected === "string") return actual.toLowerCase() === expected.toLowerCase();
  return actual === expected;
}

export function fakeClient(tables: FakeTables, options: FakeClientOptions = {}) {
  const queries: FakeQuery[] = [];
  const userId = options.userId === undefined ? "00000000-0000-4000-8000-00000000aaaa" : options.userId;

  function from(table: string) {
    if (options.throwing?.includes(table)) throw new Error(`${table} exploded`);
    const query: FakeQuery = { table, filters: [] };
    queries.push(query);
    let limit = Number.POSITIVE_INFINITY;
    const builder = {
      select: () => builder,
      order: () => builder,
      range: () => builder,
      eq: (column: string, value: unknown) => { query.filters.push([column, value]); return builder; },
      is: (column: string, value: unknown) => { query.filters.push([column, value]); return builder; },
      limit: (count: number) => { limit = count; return builder; },
      then<T>(resolve: (value: { data: FakeRow[] | null; error: { code: string } | null }) => T) {
        if (options.failing?.includes(table)) return Promise.resolve(resolve({ data: null, error: { code: "XX000" } }));
        const rows = (tables[table] ?? []).filter((row) => query.filters.every((filter) => matches(row, filter)));
        return Promise.resolve(resolve({ data: structuredClone(rows.slice(0, limit)), error: null }));
      },
    };
    return builder;
  }

  const client = {
    auth: {
      getUser: async () => userId === null
        ? { data: { user: null }, error: { status: 401 } }
        : { data: { user: { id: userId } }, error: null },
    },
    from,
  };
  return { client: client as unknown as SupabaseClient, queries };
}

export const IDS = {
  user: "00000000-0000-4000-8000-00000000aaaa",
  actor: "00000000-0000-4000-8000-0000000000a1",
  otherActor: "00000000-0000-4000-8000-0000000000a2",
  business: "00000000-0000-4000-8000-0000000000b1",
  venue: "00000000-0000-4000-8000-0000000000c1",
  otherVenue: "00000000-0000-4000-8000-0000000000c2",
  bottleHere: "00000000-0000-4000-8000-0000000000d1",
  bottleThere: "00000000-0000-4000-8000-0000000000d2",
  wine: "00000000-0000-4000-8000-0000000000e1",
  grantVenue: "00000000-0000-4000-8000-0000000000f1",
  grantBusiness: "00000000-0000-4000-8000-0000000000f2",
  grantOtherVenue: "00000000-0000-4000-8000-0000000000f3",
} as const;

const NO_FLAGS = {
  can_view_catalog: false, view_cost: false, can_receive: false, can_correct: false, enter_cost: false,
  can_service: false, can_count: false, can_manage_collection: false, can_reconcile_pos: false,
  can_manage_places: false, can_place_sealed: false,
};

export function grant(overrides: FakeRow): FakeRow {
  return {
    id: IDS.grantVenue, actor_id: IDS.actor, tenant_id: IDS.business, tenant_kind: "business",
    scope_kind: "venue", venue_id: IDS.venue, role_label: "staff",
    granted_at: "2026-01-01T00:00:00+00:00", revoked_at: null,
    ...NO_FLAGS, can_view_catalog: true,
    ...overrides,
  };
}

/** One business with two venues; the actor's grants are supplied per test. */
export function world(grants: FakeRow[], extra: FakeTables = {}): FakeTables {
  return {
    scope_grants: grants,
    actors: [{ id: IDS.actor, disabled_at: null }, { id: IDS.otherActor, disabled_at: null }],
    tenants: [{ id: IDS.business, name: "Synthetic Wine Bar", kind: "business", archived_at: null }],
    venues: [
      { id: IDS.venue, name: "Front Room", business_id: IDS.business, archived_at: null },
      { id: IDS.otherVenue, name: "Back Room", business_id: IDS.business, archived_at: null },
    ],
    physical_bottles: [
      { id: IDS.bottleHere, owner_tenant_id: IDS.business, venue_id: IDS.venue },
      { id: IDS.bottleThere, owner_tenant_id: IDS.business, venue_id: IDS.otherVenue },
    ],
    pilot_v1_approved_catalog: [
      { approval_id: "approval-1", package_id: "package-1", wine_id: IDS.wine, business_id: IDS.business, venue_id: IDS.otherVenue },
    ],
    ...extra,
  };
}

export function agentRequest(venueId: string = IDS.venue): Request {
  return new Request(`http://localhost/api/pilot/agent?businessId=${IDS.business}&venueId=${venueId}`);
}
