import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * An in-memory stand-in for the authenticated Supabase client, for unit tests.
 * No network, no database. It models the parts of the real stack these
 * adapters depend on:
 *
 * - Row-level security by signed-in user: the current actor is the `actors`
 *   row whose `auth_user_id` is the signed-in user. `scope_grants` and
 *   `actors` show only that actor's rows (0152 `scope_grants_select_self`,
 *   `actors_select_self`). Tenants and venues disappear for a disabled actor,
 *   an archived tenant or an archived venue (0152 `scope_visible`).
 * - The API row cap: at most `maxRows` (1,000, supabase/config.toml) rows per
 *   response, after filters.
 * - States the database forbids are refused when the world is built (see
 *   `assertPossibleWorld`), so a test cannot pass on an impossible state.
 */
export type FakeRow = Record<string, unknown>;
export type FakeTables = Record<string, FakeRow[]>;
export type FakeFilter = [string, unknown];
/** `or` holds PostgREST's `or=(and(...),and(...))`: any group, every filter in it. */
export type FakeQuery = { table: string; filters: FakeFilter[]; or?: FakeFilter[][] };

export type FakeClientOptions = {
  userId?: string | null;
  failing?: string[];
  /** Skip `assertPossibleWorld`: only for proving the adapter fails closed. */
  impossibleOnPurpose?: boolean;
  maxRows?: number;
  /**
   * The `scope_grants` table as one query sees it, for modelling concurrent
   * transactions: each query may see a different committed snapshot. Each
   * snapshot must itself be a possible state.
   */
  grantsSnapshot?: (query: FakeQuery) => FakeRow[];
  /** Queries answered `{ data: null, error: null }`. */
  nullData?: (query: FakeQuery) => boolean;
};

export const IDS = {
  user: "00000000-0000-4000-8000-00000000aaaa",
  otherUser: "00000000-0000-4000-8000-00000000aaab",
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
  grantOtherActor: "00000000-0000-4000-8000-0000000000f4",
} as const;

const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : value);

function matches(row: FakeRow, [column, expected]: FakeFilter): boolean {
  return lower(row[column]) === lower(expected);
}

/** Parses the subset of PostgREST `or` syntax the adapters use: `and(col.eq.v,col.is.null),...`. */
function parseOr(expression: string): FakeFilter[][] {
  const groups = expression.match(/and\(([^()]*)\)/g);
  if (!groups || groups.join(",") !== expression) throw new Error(`fake client cannot parse or=${expression}`);
  return groups.map((group) => group.slice(4, -1).split(",").map((part): FakeFilter => {
    const [column, operator, ...rest] = part.split(".");
    const value = rest.join(".");
    if (operator === "eq") return [column, value];
    if (operator === "is" && value === "null") return [column, null];
    throw new Error(`fake client cannot parse ${part}`);
  }));
}

const queryMatches = (row: FakeRow, query: FakeQuery) => query.filters.every((filter) => matches(row, filter))
  && (query.or === undefined || query.or.some((group) => group.every((filter) => matches(row, filter))));

/** Throws on a state the schema's constraints and unique indexes forbid. */
export function assertPossibleWorld(tables: FakeTables): void {
  const seen = new Set<string>();
  for (const grant of tables.scope_grants ?? []) {
    const shapeOk = (grant.tenant_kind === "business" && grant.scope_kind === "business_all" && grant.venue_id === null)
      || (grant.tenant_kind === "business" && grant.scope_kind === "venue" && grant.venue_id !== null)
      || (grant.tenant_kind === "personal" && grant.scope_kind === "personal" && grant.venue_id === null);
    if (!shapeOk) throw new Error(`impossible grant shape: ${String(grant.id)}`);
    if (grant.revoked_at !== null) continue;
    // scope_grants_active_{business_all,venue,personal}_uq
    const key = [grant.actor_id, grant.tenant_id, grant.scope_kind, grant.scope_kind === "venue" ? grant.venue_id : ""]
      .map(lower).join("|");
    if (seen.has(key)) throw new Error(`two active ${String(grant.scope_kind)} grants for one actor: ${key}`);
    seen.add(key);
  }
  const users = (tables.actors ?? []).map((actor) => actor.auth_user_id).filter((id) => id !== null);
  if (new Set(users.map(lower)).size !== users.length) throw new Error("actors.auth_user_id is unique");
}

export function fakeClient(tables: FakeTables, options: FakeClientOptions = {}) {
  if (!options.impossibleOnPurpose) assertPossibleWorld(tables);
  const queries: FakeQuery[] = [];
  const userId = options.userId === undefined ? IDS.user : options.userId;
  const maxRows = options.maxRows ?? 1000;
  const actor = (tables.actors ?? []).find((row) => userId !== null && lower(row.auth_user_id) === lower(userId));

  function visibleRows(table: string, query: FakeQuery): FakeRow[] {
    let rows = tables[table] ?? [];
    if (table === "scope_grants" && options.grantsSnapshot) {
      rows = options.grantsSnapshot(query);
      assertPossibleWorld({ scope_grants: rows });
    }
    if (!actor) return table === "scope_grants" || table === "actors" ? [] : rows;
    const active = actor.disabled_at === null;
    const liveTenant = (id: unknown) => (tables.tenants ?? []).some((t) => lower(t.id) === lower(id) && t.archived_at === null);
    switch (table) {
      case "scope_grants": return rows.filter((row) => lower(row.actor_id) === lower(actor.id));
      case "actors": return rows.filter((row) => lower(row.id) === lower(actor.id));
      case "tenants": return active ? rows.filter((row) => row.archived_at === null) : [];
      case "venues": return active ? rows.filter((row) => row.archived_at === null && liveTenant(row.business_id)) : [];
      default: return rows;
    }
  }

  function from(table: string) {
    const query: FakeQuery = { table, filters: [] };
    queries.push(query);
    let limit = Number.POSITIVE_INFINITY;
    const builder = {
      select: () => builder,
      order: () => builder,
      range: () => builder,
      eq: (column: string, value: unknown) => { query.filters.push([column, value]); return builder; },
      is: (column: string, value: unknown) => { query.filters.push([column, value]); return builder; },
      or: (expression: string) => { query.or = parseOr(expression); return builder; },
      limit: (count: number) => { limit = count; return builder; },
      then<T>(resolve: (value: { data: FakeRow[] | null; error: { code: string } | null }) => T) {
        if (options.failing?.includes(table)) return Promise.resolve(resolve({ data: null, error: { code: "XX000" } }));
        if (options.nullData?.(query)) return Promise.resolve(resolve({ data: null, error: null }));
        const rows = visibleRows(table, query).filter((row) => queryMatches(row, query));
        return Promise.resolve(resolve({ data: structuredClone(rows.slice(0, Math.min(limit, maxRows))), error: null }));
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

export const businessGrant = (overrides: FakeRow = {}) =>
  grant({ id: IDS.grantBusiness, scope_kind: "business_all", venue_id: null, ...overrides });

/** One business with two venues and two signed-in users, each with its own actor. */
export function world(grants: FakeRow[], extra: FakeTables = {}): FakeTables {
  return {
    scope_grants: grants,
    actors: [
      { id: IDS.actor, auth_user_id: IDS.user, disabled_at: null },
      { id: IDS.otherActor, auth_user_id: IDS.otherUser, disabled_at: null },
    ],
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
