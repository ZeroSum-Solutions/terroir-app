import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";

import { resolvePilotScope, type PilotContext, type PilotScopeResolution } from "./scope-context";
import { SCOPE_MAX_PAGES, SCOPE_PAGE_SIZE } from "./scope-context-read";

/**
 * Scope resolution past the Data API row cap.
 *
 * The double below models the parts of PostgREST this resolver depends on: row
 * level security confines `scope_grants` to the signed-in actor; `.eq` and `.is`
 * filter rows; `.order` sorts; `.range` is inclusive at both ends; no request
 * ever returns more than `max_rows` (1,000, `supabase/config.toml`) rows, so an
 * unpaged read silently drops the rest in insertion order; and `select(columns,
 * { count: "exact" })` also answers the number of rows that match before the range
 * and the cap. Options make it misbehave on purpose. All data is synthetic.
 */

const MAX_ROWS = 1000;
const ME_USER = "50000000-0000-4000-8000-000000000001";
const ME_ACTOR = "50000000-0000-4000-8000-00000000000a";
const OTHER_ACTOR = "50000000-0000-4000-8000-00000000000b";

type Row = Record<string, unknown>;
type Filter = [op: "eq" | "is", column: string, value: unknown];
type Sent = {
  table: string; select?: string; count?: boolean; filters: Filter[]; order?: string; range?: [number, number];
};
type Misbehave = {
  failAt?: { table: string; request: number };
  /** A server row cap other than `max_rows`. */
  cap?: number;
  /** A relation whose `.range` the server ignores. */
  ignoreRange?: string;
  /** Answer `{ count: "exact" }` with no count, as the older doubles do. */
  noCount?: boolean;
  /** Added to the count the server reports for one relation. */
  countDelta?: { table: string; by: number };
};
type Tables = { grants: Row[]; tenants: Row[]; venues: Row[] };

const pad = (n: number) => String(n).padStart(4, "0");
const uuid = (kind: number, n: number) =>
  `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const businessId = (n: number) => uuid(0x10, n);
const venueId = (n: number) => uuid(0x20, n);

function business(n: number, name = `Business ${pad(n)}`): Row {
  return { id: businessId(n), name, kind: "business" };
}

function venue(n: number, ownerN: number, name = `Venue ${pad(n)}`): Row {
  return { id: venueId(n), business_id: businessId(ownerN), name };
}

let grantSeq = 0;
function grant(ownerN: number, venueN: number | null, overrides: Row = {}): Row {
  grantSeq += 1;
  return {
    id: uuid(0x30, grantSeq),
    actor_id: ME_ACTOR,
    tenant_id: businessId(ownerN),
    tenant_kind: "business",
    scope_kind: venueN === null ? "business_all" : "venue",
    venue_id: venueN === null ? null : venueId(venueN),
    role_label: venueN === null ? "owner" : "staff",
    can_view_catalog: true,
    revoked_at: null,
    ...overrides,
  };
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

function dataApi(tables: Tables, misbehave: Misbehave = {}) {
  const { failAt, cap = MAX_ROWS } = misbehave;
  const sent: Sent[] = [];
  const requests: Record<string, number> = {};
  // Row level security: another actor's grants are held but never returned.
  const visible: Record<string, Row[]> = {
    scope_grants: tables.grants.filter((row) => row.actor_id === ME_ACTOR),
    tenants: tables.tenants,
    venues: tables.venues,
  };

  function execute(request: Sent) {
    requests[request.table] = (requests[request.table] ?? 0) + 1;
    if (failAt && failAt.table === request.table && failAt.request === requests[request.table]) {
      return { data: null, error: { code: "57014" } };
    }
    let rows = visible[request.table];
    if (!rows) throw new Error(`unexpected relation ${request.table}`);
    for (const [, column, value] of request.filters) rows = rows.filter((row) => row[column] === value);
    if (request.order) {
      const column = request.order;
      rows = [...rows].sort((l, r) => (String(l[column]) < String(r[column]) ? -1 : String(l[column]) > String(r[column]) ? 1 : 0));
    }
    const matching = rows.length;
    if (request.range && misbehave.ignoreRange !== request.table) {
      rows = rows.slice(request.range[0], request.range[1] + 1);
    }
    rows = rows.slice(0, cap);
    const columns = (request.select ?? "").split(",");
    const data = rows.map((row) => Object.fromEntries(columns.map((c) => [c, row[c]])));
    if (!request.count) return { data, error: null };
    return { data, error: null, count: misbehave.noCount ? null
      : matching + (misbehave.countDelta?.table === request.table ? misbehave.countDelta.by : 0) };
  }

  const client = {
    auth: { getUser: async () => ({ data: { user: { id: ME_USER } }, error: null }) },
    from(table: string) {
      const request: Sent = { table, filters: [] };
      sent.push(request);
      const query = {
        select(columns: string, options?: { count?: string }) {
          request.select = columns;
          request.count = options?.count === "exact";
          return query;
        },
        eq(column: string, value: unknown) { request.filters.push(["eq", column, value]); return query; },
        is(column: string, value: unknown) { request.filters.push(["is", column, value]); return query; },
        order(column: string) { request.order = column; return query; },
        range(from: number, to: number) { request.range = [from, to]; return query; },
        then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
          return Promise.resolve().then(() => execute(request)).then(resolve, reject);
        },
      };
      return query;
    },
  };
  return { client: client as unknown as ReceivingDb, sent, requests };
}

function resolve(api: ReturnType<typeof dataApi>, query = "") {
  return resolvePilotScope(new Request(`http://localhost/api/pilot/catalog${query}`), api.client);
}

const select = (b: string, v: string) => `?businessId=${b}&venueId=${v}`;
const statusOf = (result: PilotScopeResolution) => (result.kind === "response" ? result.response.status : 200);
const sentFor = (api: ReturnType<typeof dataApi>, table: string) => api.sent.filter((s) => s.table === table);

function byDocumentedOrder(left: PilotContext, right: PilotContext) {
  return left.businessName.localeCompare(right.businessName)
    || left.venueName.localeCompare(right.venueName)
    || left.businessId.localeCompare(right.businessId)
    || left.venueId.localeCompare(right.venueId);
}

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  grantSeq = 0;
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => errors.mockRestore());

describe("selected business and venue past the row cap", () => {
  it("resolves a selected venue whose grant, business and venue sort after 1,200 other active grants", async () => {
    const others = range(1, 1200);
    const target = 5000;
    const api = dataApi({
      grants: [...others.map((n) => grant(n, n)), grant(target, target)],
      tenants: [...others.map((n) => business(n)), business(target)],
      venues: [...others.map((n) => venue(n, n)), venue(target, target)],
    });
    expect(await resolve(api, select(businessId(target), venueId(target)))).toStrictEqual({
      kind: "resolved", actorUserId: ME_USER, actorId: ME_ACTOR,
      context: {
        businessId: businessId(target), businessName: `Business ${pad(target)}`,
        venueId: venueId(target), venueName: `Venue ${pad(target)}`, role: "staff",
      },
    });
  });

  it("resolves a selected venue whose grant sorts after 1,200 grants in the same business", async () => {
    const api = dataApi({
      grants: [...range(1, 1200).map((n) => grant(1, n)), grant(1, 1201)],
      tenants: [business(1)],
      venues: [...range(1, 1201).map((n) => venue(n, 1))],
    });
    const result = await resolve(api, select(businessId(1), venueId(1201)));
    expect(result).toMatchObject({ kind: "resolved", context: { venueId: venueId(1201), role: "staff" } });
    expect(sentFor(api, "scope_grants").length).toBe(Math.ceil(1201 / SCOPE_PAGE_SIZE));
  });

  it("prefers the exact venue role over business_all when 1,200 grants separate them", async () => {
    const api = dataApi({
      grants: [grant(1, null), ...range(2, 1201).map((n) => grant(1, n)), grant(1, 9000)],
      tenants: [business(1)],
      venues: [venue(9000, 1), ...range(2, 1201).map((n) => venue(n, 1))],
    });
    const result = await resolve(api, select(businessId(1), venueId(9000)));
    expect(result).toMatchObject({ kind: "resolved", actorId: ME_ACTOR, context: { venueId: venueId(9000), role: "staff" } });
  });
});

describe("no selection past the row cap", () => {
  it("resolves the only covered venue when it sorts after 1,200 visible venues without a grant", async () => {
    const api = dataApi({
      grants: [grant(1, 1201)],
      tenants: [business(1)],
      venues: range(1, 1201).map((n) => venue(n, 1)),
    });
    expect(await resolve(api)).toMatchObject({
      kind: "resolved", actorId: ME_ACTOR, context: { businessId: businessId(1), venueId: venueId(1201) },
    });
  });

  it("returns 409 listing every one of more than 1,000 contexts in the documented order", async () => {
    // Names run against id order so the sort is the resolver's, not the reads'.
    const api = dataApi({
      grants: [grant(1, null), grant(2, null)],
      tenants: [business(1, "Business 0002"), business(2, "Business 0001")],
      venues: [
        ...range(1, 600).map((n) => venue(n, 1, `Venue ${pad(601 - n)}`)),
        ...range(601, 1100).map((n) => venue(n, 2, `Venue ${pad(1101 - n)}`)),
      ],
    });
    const result = await resolve(api);
    if (result.kind !== "response") throw new Error("expected a context choice");
    expect(result.response.status).toBe(409);
    const body = await result.response.json() as { code: string; contexts: PilotContext[] };
    expect(body.code).toBe("pilot_context_required");
    expect(body.contexts).toHaveLength(1100);
    expect(body.contexts).toEqual([...body.contexts].sort(byDocumentedOrder));
    expect(body.contexts[0]).toEqual({
      businessId: businessId(2), businessName: "Business 0001", venueId: venueId(1100), venueName: "Venue 0001", role: "owner",
    });
    expect(body.contexts.at(-1)).toEqual({
      businessId: businessId(1), businessName: "Business 0002", venueId: venueId(1), venueName: "Venue 0600", role: "owner",
    });
    expect(result.contexts).toEqual(body.contexts);
  });

  it.each([SCOPE_PAGE_SIZE, 2 * SCOPE_PAGE_SIZE])(
    "reads %i venues (whole pages) once each and ends on the empty page after them",
    async (count) => {
      const api = dataApi({ grants: [grant(1, null)], tenants: [business(1)], venues: range(1, count).map((n) => venue(n, 1)) });
      const result = await resolve(api);
      expect(statusOf(result)).toBe(409);
      const ids = (result.kind === "response" ? result.contexts ?? [] : []).map((c) => c.venueId);
      expect(ids).toHaveLength(count);
      expect(new Set(ids).size).toBe(count);
      const pages = count / SCOPE_PAGE_SIZE;
      expect(sentFor(api, "venues").map((s) => s.range)).toEqual(
        range(0, pages).map((p) => [p * SCOPE_PAGE_SIZE, (p + 1) * SCOPE_PAGE_SIZE - 1]),
      );
    },
  );
});

describe("fail closed", () => {
  it("returns 503 when a relation is still full on the last allowed page", async () => {
    const count = SCOPE_PAGE_SIZE * SCOPE_MAX_PAGES;
    const api = dataApi({ grants: [grant(1, null)], tenants: [business(1)], venues: range(1, count).map((n) => venue(n, 1)) });
    const result = await resolve(api);
    expect(statusOf(result)).toBe(503);
    expect(result).toMatchObject({ kind: "response" });
    expect(result).not.toHaveProperty("contexts");
    expect(sentFor(api, "venues")).toHaveLength(SCOPE_MAX_PAGES);
    expect(errors).toHaveBeenCalledWith("[pilot/scope] context resolution failed", {
      grants: "ok", businesses: "ok", venues: "pages",
    });
  });

  it("still decides when the last allowed page is one row short", async () => {
    const count = SCOPE_PAGE_SIZE * SCOPE_MAX_PAGES - 1;
    const api = dataApi({ grants: [grant(1, null)], tenants: [business(1)], venues: range(1, count).map((n) => venue(n, 1)) });
    const result = await resolve(api);
    expect(statusOf(result)).toBe(409);
    expect(result.kind === "response" ? result.contexts?.length : 0).toBe(count);
  });

  it.each(["scope_grants", "tenants", "venues"])("returns 503, not a partial answer, when page 2 of %s fails", async (table) => {
    const n = SCOPE_PAGE_SIZE + 100;
    const api = dataApi({
      grants: range(1, n).map((i) => grant(i, i)),
      tenants: range(1, n).map((i) => business(i)),
      venues: range(1, n).map((i) => venue(i, i)),
    }, { failAt: { table, request: 2 } });
    const result = await resolve(api);
    expect(statusOf(result)).toBe(503);
    expect(result).not.toHaveProperty("contexts");
    const logged: Record<string, string> = { grants: "ok", businesses: "ok", venues: "ok" };
    const key: Record<string, string> = { scope_grants: "grants", tenants: "businesses", venues: "venues" };
    logged[key[table]] = "57014";
    expect(errors).toHaveBeenCalledWith("[pilot/scope] context resolution failed", logged);
  });
});

describe("selector case", () => {
  // Ids with hex letters, so the uppercase form differs from the stored one.
  const b = 0xdef, v = 0xabc;
  const tables = (): Tables => ({
    grants: [grant(b, v), grant(1, 1)],
    tenants: [business(b), business(1)],
    venues: [venue(v, b), venue(1, 1)],
  });

  it("resolves uppercase businessId and venueId to the same context as lowercase", async () => {
    const lower = await resolve(dataApi(tables()), select(businessId(b), venueId(v)));
    const upperApi = dataApi(tables());
    const upper = await resolve(upperApi, select(businessId(b).toUpperCase(), venueId(v).toUpperCase()));
    expect(lower).toMatchObject({ kind: "resolved", context: { businessId: businessId(b), venueId: venueId(v) } });
    expect(upper).toStrictEqual(lower);
    expect(sentFor(upperApi, "venues")[0].filters).toContainEqual(["eq", "id", venueId(v)]);
  });

  it.each([
    ["business", `${businessId(b).toUpperCase().slice(0, -1)}G`, venueId(v)],
    ["venue", businessId(b), `${venueId(v).toUpperCase()}A`],
  ])("returns 400 for a mixed-case %s id that is otherwise malformed", async (_, bid, vid) => {
    const api = dataApi(tables());
    expect(statusOf(await resolve(api, select(bid, vid)))).toBe(400);
    expect(api.sent).toHaveLength(0);
  });
});

describe("no widening", () => {
  it("returns 403 when the granted venue belongs to a different business", async () => {
    const tables: Tables = {
      grants: [grant(1, 7)],
      tenants: [business(1), business(2)],
      venues: [venue(7, 2)],
    };
    expect(statusOf(await resolve(dataApi(tables), select(businessId(1), venueId(7))))).toBe(403);
    expect(statusOf(await resolve(dataApi(tables), select(businessId(2), venueId(7))))).toBe(403);
  });

  it.each([
    ["only a revoked grant", { revoked_at: "2026-01-01T00:00:00Z" }],
    ["only a grant without catalog visibility", { can_view_catalog: false }],
    ["only another member's grant", { actor_id: OTHER_ACTOR }],
  ])("returns 403 for a selected pair covered by %s", async (_, overrides) => {
    const api = dataApi({ grants: [grant(1, 1, overrides)], tenants: [business(1)], venues: [venue(1, 1)] });
    expect(statusOf(await resolve(api, select(businessId(1), venueId(1))))).toBe(403);
    const filters = sentFor(api, "scope_grants")[0].filters;
    expect(filters).toContainEqual(["eq", "can_view_catalog", true]);
    expect(filters).toContainEqual(["is", "revoked_at", null]);
    expect(filters).toContainEqual(["eq", "tenant_kind", "business"]);
  });

  it("filters revoked and catalog-hidden grants in the query, so they never count toward the page bound", async () => {
    const many = SCOPE_PAGE_SIZE * SCOPE_MAX_PAGES;
    const api = dataApi({
      grants: [
        ...range(1, many).map((n) => grant(1, n, { revoked_at: "2026-01-01T00:00:00Z" })),
        ...range(1, many).map((n) => grant(1, n, { can_view_catalog: false })),
        grant(1, 1),
      ],
      tenants: [business(1)],
      venues: [venue(1, 1)],
    });
    expect(await resolve(api)).toMatchObject({ kind: "resolved", context: { venueId: venueId(1) } });
  });
});

describe("scoped reads", () => {
  it("sends the selected business (and venue) as filters on all three relations", async () => {
    const api = dataApi({ grants: [grant(1, 1)], tenants: [business(1)], venues: [venue(1, 1)] });
    await resolve(api, select(businessId(1), venueId(1)));
    const [grants] = sentFor(api, "scope_grants");
    const [tenants] = sentFor(api, "tenants");
    const [venues] = sentFor(api, "venues");
    expect(grants.filters).toContainEqual(["eq", "tenant_id", businessId(1)]);
    expect(tenants.filters).toContainEqual(["eq", "id", businessId(1)]);
    expect(venues.filters).toContainEqual(["eq", "id", venueId(1)]);
    expect(venues.filters).toContainEqual(["eq", "business_id", businessId(1)]);
    for (const request of [grants, tenants, venues]) {
      expect(request.order).toBe("id");
      expect(request.range).toEqual([0, SCOPE_PAGE_SIZE - 1]);
    }
  });

  it("sends no place filter without a selection", async () => {
    const api = dataApi({ grants: [grant(1, 1)], tenants: [business(1)], venues: [venue(1, 1)] });
    await resolve(api);
    const columns = api.sent.flatMap((s) => s.filters.map(([, column]) => column));
    expect(columns).not.toContain("tenant_id");
    expect(columns).not.toContain("id");
    expect(columns).not.toContain("business_id");
  });
});

describe("over-long and short pages", () => {
  const venues = (count: number) => range(1, count).map((n) => venue(n, 1));
  const tables = (count: number): Tables => ({ grants: [grant(1, null)], tenants: [business(1)], venues: venues(count) });
  const failedWith = (reason: string) => ["[pilot/scope] context resolution failed", {
    grants: "ok", businesses: "ok", venues: reason,
  }];

  it("returns 503, reason shape, when a server ignores the range and sends 501 valid rows", async () => {
    const result = await resolve(dataApi(tables(SCOPE_PAGE_SIZE + 1), { ignoreRange: "venues" }));
    expect(statusOf(result)).toBe(503);
    expect(result).not.toHaveProperty("contexts");
    expect(errors).toHaveBeenCalledWith(...failedWith("shape"));
  });

  it("returns 503, reason count, when a server cap of 250 cuts the first page of 600 matching rows", async () => {
    const api = dataApi(tables(600), { cap: 250 });
    const result = await resolve(api);
    expect(statusOf(result)).toBe(503);
    expect(result).not.toHaveProperty("contexts");
    expect(sentFor(api, "venues")).toHaveLength(1);
    expect(errors).toHaveBeenCalledWith(...failedWith("count"));
  });

  it("decides when the count equals the rows read", async () => {
    const result = await resolve(dataApi(tables(300)));
    expect(statusOf(result)).toBe(409);
    expect(result.kind === "response" ? result.contexts?.length : 0).toBe(300);
    expect(errors).not.toHaveBeenCalled();
  });

  it("decides as before when the server returns no count", async () => {
    const result = await resolve(dataApi(tables(300), { noCount: true }));
    expect(statusOf(result)).toBe(409);
    expect(result.kind === "response" ? result.contexts?.length : 0).toBe(300);
  });

  it("decides when more rows arrive than were counted", async () => {
    const result = await resolve(dataApi(tables(300), { countDelta: { table: "venues", by: -5 } }));
    expect(statusOf(result)).toBe(409);
    expect(result.kind === "response" ? result.contexts?.length : 0).toBe(300);
  });

  it("returns 503, reason shape, for a count that is not a whole number of rows", async () => {
    const result = await resolve(dataApi(tables(3), { countDelta: { table: "venues", by: -10 } }));
    expect(statusOf(result)).toBe(503);
    expect(errors).toHaveBeenCalledWith(...failedWith("shape"));
  });

  it("asks for the count on the first page of each read only, and a matching multi-page count passes", async () => {
    const count = 2 * SCOPE_PAGE_SIZE + 100;
    const api = dataApi(tables(count));
    const result = await resolve(api);
    expect(statusOf(result)).toBe(409);
    expect(result.kind === "response" ? result.contexts?.length : 0).toBe(count);
    expect(sentFor(api, "venues").map((sent) => sent.count)).toEqual([true, false, false]);
    expect(sentFor(api, "scope_grants").map((sent) => sent.count)).toEqual([true]);
    expect(sentFor(api, "tenants").map((sent) => sent.count)).toEqual([true]);
  });

  it("returns 503 when rows counted on the first page are gone by the last", async () => {
    // 1,100 counted, but the server serves 1,000 of them: the third page comes back empty.
    const api = dataApi(tables(2 * SCOPE_PAGE_SIZE), { countDelta: { table: "venues", by: 100 } });
    expect(statusOf(await resolve(api))).toBe(503);
    expect(errors).toHaveBeenCalledWith(...failedWith("count"));
  });

  it("relies on a configured max_rows of at least one page", () => {
    const config = readFileSync(resolvePath(process.cwd(), "supabase/config.toml"), "utf8");
    const maxRows = Number(config.match(/^max_rows\s*=\s*(\d+)\s*$/m)?.[1]);
    expect(maxRows).toBeGreaterThanOrEqual(SCOPE_PAGE_SIZE);
  });
});
