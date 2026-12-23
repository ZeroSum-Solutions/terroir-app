import { vi } from "vitest";

import type { ReceivingDb } from "./receiving-catalog";

/**
 * A fake supabase-js surface for the pilot receiving adapters.
 *
 * No network, no service role, no Database generic. It implements only the
 * builder calls these adapters make — `select`, `eq`, `is`, `in`, and `rpc` —
 * and records them, so a test can assert WHICH relation was read with WHICH
 * predicates as well as what came back.
 */

export type FakeResult = { data: unknown; error: unknown };

export const BUSINESS = "10000000-0000-0000-0000-000000000001";
export const VENUE = "20000000-0000-0000-0000-000000000001";
export const APPROVAL = "30000000-0000-0000-0000-000000000001";
export const PACKAGE = "40000000-0000-0000-0000-000000000001";
export const ACTOR = "50000000-0000-0000-0000-000000000001";
export const OPERATION_KEY = "60000000-0000-0000-0000-000000000001";
export const RECEIPT = "b1000000-0000-0000-0000-000000000001";
export const MOVEMENT = "c1000000-0000-0000-0000-000000000001";
export const LOT = "e1000000-0000-0000-0000-000000000001";
export const SCOPE = { businessId: BUSINESS, venueId: VENUE };

export function catalogRow(overrides: Record<string, unknown> = {}) {
  return {
    approval_id: APPROVAL,
    business_id: BUSINESS,
    venue_id: VENUE,
    package_id: PACKAGE,
    package_kind: "bottle",
    volume_ml: 750,
    release_id: "70000000-0000-0000-0000-000000000001",
    vintage_kind: "year",
    vintage_year: 2019,
    wine_id: "80000000-0000-0000-0000-000000000001",
    wine_name: "Clos Rougeard",
    producer_id: "90000000-0000-0000-0000-000000000001",
    producer_name: "Foucault",
    country_code: "FR",
    ...overrides,
  };
}

export type FakeSupabaseOptions = {
  relations?: Record<string, FakeResult>;
  /** Successive answers for one relation, in call order. */
  sequences?: Record<string, FakeResult[]>;
  rpc?: FakeResult;
  afterCatalogPage?: () => void;
};

export function fakeSupabase(options: FakeSupabaseOptions = {}) {
  const calls = {
    from: [] as string[],
    select: [] as string[],
    eq: [] as [string, unknown][],
    gt: [] as [string, unknown][],
    in: [] as [string, unknown][],
    order: [] as string[],
    range: [] as [number, number][],
    rpc: [] as { name: string; args: unknown }[],
  };
  const defaults: Record<string, FakeResult> = {
    pilot_v1_approved_catalog: { data: [catalogRow()], error: null },
  };
  const taken: Record<string, number> = {};

  const client = {
    from: vi.fn((relation: string) => {
      calls.from.push(relation);
      const sequence = options.sequences?.[relation];
      const index = taken[relation] ?? 0;
      taken[relation] = index + 1;
      const result = sequence?.[index]
        ?? options.relations?.[relation]
        ?? defaults[relation]
        ?? { data: [], error: null };
      const chain: Record<string, unknown> = {};
      let cursor: string | undefined;
      let start = 0;
      let end = 999;
      chain.select = vi.fn((columns: string) => {
        calls.select.push(columns);
        return chain;
      });
      for (const method of ["eq", "in", "gt"] as const) {
        chain[method] = vi.fn((column: string, value: unknown) => {
          calls[method].push([column, value]);
          if (method === "gt") cursor = String(value);
          return chain;
        });
      }
      chain.is = vi.fn(() => chain);
      chain.or = vi.fn(() => chain);
      chain.order = vi.fn((column: string) => {
        calls.order.push(column);
        return chain;
      });
      chain.range = vi.fn((from: number, to: number) => {
        calls.range.push([from, to]);
        start = from;
        end = to;
        return chain;
      });
      chain.then = (resolve: (value: FakeResult) => unknown, reject: (e: unknown) => unknown) => {
        const page = relation === "pilot_v1_approved_catalog" && Array.isArray(result.data)
          ? { ...result, data: result.data.filter(row => cursor === undefined || row.approval_id > cursor).slice(start, end + 1) }
          // Offset readers page by range: answer each window from the same rows, as PostgREST would.
          : Array.isArray(result.data) && relation === "pilot_receipt_history" && sequence?.[index] === undefined ? { ...result, data: result.data.slice(start, end + 1) }
          : result;
        if (relation === "pilot_v1_approved_catalog") options.afterCatalogPage?.();
        return Promise.resolve(page).then(resolve, reject);
      };
      return chain;
    }),
    rpc: vi.fn(async (name: string, args: unknown) => {
      calls.rpc.push({ name, args });
      return options.rpc ?? { data: null, error: null };
    }),
  };
  return { client: client as unknown as ReceivingDb, calls };
}

/** The RPC's `result_value` jsonb (0153 lines 626-629). */
export function rpcResult(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    operation_id: "a1000000-0000-0000-0000-000000000001",
    operation_key: OPERATION_KEY,
    kind: "receive",
    receipt_id: RECEIPT,
    reversed_receipt_id: null,
    event_ids: [MOVEMENT],
    committed_at: "2026-09-09T00:00:00.000000Z",
    ...overrides,
  };
}
