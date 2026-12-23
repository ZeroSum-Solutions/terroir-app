import { vi } from "vitest";

/**
 * A fake Supabase surface for the pilot routes' context resolution.
 *
 * It answers `scope_grants` / `tenants` / `venues` the way
 * `src/lib/pilot/scope-context.ts` reads them, so a route test can choose the
 * denial, the ambiguity or the single context it wants without a network, a
 * database or a service role. It is deliberately NOT a Supabase client: it
 * implements only the calls the pilot routes make.
 */

export type FakeResult = { data: unknown; error: unknown };

export const FAKE_BUSINESS_A = "10000000-0000-0000-0000-000000000001";
export const FAKE_BUSINESS_B = "10000000-0000-0000-0000-000000000002";
export const FAKE_VENUE_A1 = "20000000-0000-0000-0000-000000000001";
export const FAKE_VENUE_B1 = "20000000-0000-0000-0000-000000000002";
/** `auth.users.id` — what `auth.uid()` and a JWT `sub` carry. */
export const FAKE_USER = "50000000-0000-0000-0000-000000000009";
/**
 * `public.actors.id` — deliberately a DIFFERENT uuid from FAKE_USER, so a route
 * that hands the auth user id to the ledger fails visibly instead of passing by
 * coincidence. This is the id `scope_internal.current_actor_id()` resolves to
 * and the one `scope_grants.actor_id` carries (0152:497-499).
 */
export const FAKE_ACTOR = "50000000-0000-0000-0000-00000000000a";

export function fakeQuery(result: FakeResult) {
  const chain: Record<string, unknown> = {};
  let after: [string, string] | null = null;
  for (const method of ["select", "eq", "is", "in", "limit", "order", "range"]) {
    chain[method] = vi.fn(() => chain);
  }
  // Keyset readers terminate on an empty page, so a cursor must actually exclude the rows already read.
  chain.gt = vi.fn((column: string, value: unknown) => { after = [column, String(value)]; return chain; });
  chain.then = (resolve: (value: FakeResult) => unknown, reject: (error: unknown) => unknown) =>
    Promise.resolve(after && Array.isArray(result.data)
      ? { ...result, data: result.data.filter(row => String((row as Record<string, unknown>)[after![0]]) > after![1]) }
      : result).then(resolve, reject);
  return chain;
}

export function fakeVenueGrant(overrides: Record<string, unknown> = {}) {
  return {
    actor_id: FAKE_ACTOR,
    tenant_id: FAKE_BUSINESS_A,
    tenant_kind: "business",
    scope_kind: "venue",
    venue_id: FAKE_VENUE_A1,
    role_label: "staff",
    can_view_catalog: true,
    revoked_at: null,
    // 0153 adds these to `scope_grants`; one grant must carry every capability
    // an operation needs, so the receiving adapters read the same row.
    can_receive: true,
    can_correct: false,
    enter_cost: false,
    view_cost: false,
    ...overrides,
  };
}

export type FakeScopeOptions = {
  user?: { id: string } | null;
  authError?: { status?: number } | null;
  grants?: FakeResult;
  businesses?: FakeResult;
  venues?: FakeResult;
  relations?: Record<string, FakeResult>;
  rpc?: FakeResult | (() => Promise<FakeResult>);
};

export function fakeScopeClient(options: FakeScopeOptions = {}) {
  const results: Record<string, FakeResult> = {
    scope_grants: options.grants ?? { data: [fakeVenueGrant()], error: null },
    tenants: options.businesses ?? {
      data: [{ id: FAKE_BUSINESS_A, name: "Business A" }], error: null,
    },
    venues: options.venues ?? {
      data: [{ id: FAKE_VENUE_A1, business_id: FAKE_BUSINESS_A, name: "Venue A1" }], error: null,
    },
    ...options.relations,
  };
  const rpcCalls: { name: string; args: unknown }[] = [];
  return {
    rpcCalls,
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: options.user === undefined ? { id: FAKE_USER } : options.user },
        error: options.authError ?? null,
      }),
    },
    from: vi.fn((relation: string) =>
      fakeQuery(results[relation] ?? { data: [], error: null })),
    rpc: vi.fn(async (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      if (typeof options.rpc === "function") return options.rpc();
      return options.rpc ?? { data: null, error: null };
    }),
  };
}

export const FAKE_TWO_CONTEXTS: FakeScopeOptions = {
  grants: { data: [
    fakeVenueGrant(),
    fakeVenueGrant({
      tenant_id: FAKE_BUSINESS_B,
      scope_kind: "business_all",
      venue_id: null,
      role_label: "owner",
    }),
  ], error: null },
  businesses: { data: [
    { id: FAKE_BUSINESS_A, name: "Business A" },
    { id: FAKE_BUSINESS_B, name: "Business B" },
  ], error: null },
  venues: { data: [
    { id: FAKE_VENUE_A1, business_id: FAKE_BUSINESS_A, name: "Venue A1" },
    { id: FAKE_VENUE_B1, business_id: FAKE_BUSINESS_B, name: "Venue B1" },
  ], error: null },
};
