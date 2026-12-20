// resolveReferenceProfile over the rows its reads return. What the note read and the
// roster read return against a real database is proven by
// supabase/tests/wine_profile_reference_profile.test.sql. The author name comes from the
// auth admin user lookup, an auth service call with no SQL equivalent, so it is faked
// here at the service-role client: the roster gate in front of it is what this proves.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "@/types/database";
import { resolveReferenceProfile, type ReferenceWine } from "./resolve-reference-profile";

const { getUserById } = vi.hoisted(() => {
  const names: Record<string, string> = { "user-member": "Cellar Lead", "user-outsider": "Outside Lead" };
  return {
    getUserById: vi.fn(async (id: string) => ({
      data: { user: names[id] ? { user_metadata: { full_name: names[id] } } : null },
      error: null,
    })),
  };
});
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({ auth: { admin: { getUserById } } }),
}));

type Row = Record<string, unknown>;

function fakeClient(tables: Record<string, Row[]>): SupabaseClient<Database> {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const result = () => Promise.resolve({ data: rows, error: null });
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        rows = rows.filter((row) => row[column] === value);
        return query;
      },
      order: (column: string, { ascending }: { ascending: boolean }) => {
        rows.sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1));
        return query;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return query;
      },
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
        result().then(onFulfilled, onRejected),
    };
    return query;
  };
  return { from } as unknown as SupabaseClient<Database>;
}

const home = "restaurant-home";
const target = "canonical-target";
const neighbour = "canonical-neighbour";
const reference = (canonicalWineId: string, vintage: number, sourceKind: string, sourceName: string, url: string, body: string, score: number, start: number, end: number): Row => ({
  canonical_wine_id: canonicalWineId,
  vintage,
  source_kind: sourceKind,
  source_name: sourceName,
  source_url: url,
  fetched_at: "2026-08-14T00:00:00+00:00",
  body,
  score,
  score_scale: 100,
  drink_window_start: start,
  drink_window_end: end,
});

const client = fakeClient({
  wine_reference_notes: [
    reference(target, 2019, "producer", "Reference Estate Sheet", "https://example.test/2019.pdf", "The 2019, tight now.", 93, 2023, 2033),
    reference(target, 2015, "retailer", "A Shop", "https://example.test/2015", "The 2015, drinking now.", 88, 2017, 2024),
    reference(neighbour, 2019, "retailer", "Another Shop", "https://example.test/neighbour", "A different cuvee entirely.", 99, 2020, 2040),
  ],
  memberships: [
    { restaurant_id: home, user_id: "user-member" },
    { restaurant_id: "restaurant-outsider", user_id: "user-outsider" },
  ],
});

const wine = (overrides: Partial<ReferenceWine> = {}): ReferenceWine => ({
  canonicalWineId: target,
  vintage: 2019,
  drinkWindowStart: null,
  drinkWindowEnd: null,
  drinkWindowBasis: null,
  drinkWindowSetBy: null,
  drinkWindowSetAt: null,
  ...overrides,
});
const override = (setBy: string) =>
  wine({ drinkWindowStart: 2025, drinkWindowEnd: 2035, drinkWindowBasis: "override", drinkWindowSetBy: setBy, drinkWindowSetAt: "2026-08-20T00:00:00.000Z" });

describe("resolveReferenceProfile over the rows its reads return", () => {
  it("reads only this wine's own vintage", async () => {
    const result = await resolveReferenceProfile(client, home, wine(), null);
    expect(result.notes.map((n) => n.value)).toEqual(["The 2019, tight now."]);
    expect(result.score!.value).toEqual({ n: 93, scale: 100 });
    expect(result.window!.value).toEqual({ start: 2023, end: 2033 });
    expect(result.window!.basis).toMatchObject({ kind: "sourced", url: "https://example.test/2019.pdf" });
  });

  it("reads nothing for a vintage nobody published on", async () => {
    const result = await resolveReferenceProfile(client, home, wine({ vintage: 2021 }), null);
    expect(result.notes).toEqual([]);
    expect(result.score).toBeNull();
    expect(result.window).toBeNull();
  });

  it("reads nothing at all for a wine with no canonical identity", async () => {
    const result = await resolveReferenceProfile(client, home, wine({ canonicalWineId: null }), null);
    expect(result.notes).toEqual([]);
    expect(result.score).toBeNull();
  });

  it("names the override's author when they are on this roster", async () => {
    const result = await resolveReferenceProfile(client, home, override("user-member"), null);
    expect(result.window!.value).toEqual({ start: 2025, end: 2035 });
    expect(result.window!.basis).toEqual({ kind: "override", by: "Cellar Lead", at: "2026-08-20T00:00:00.000Z" });
  });

  it("refuses to name someone outside this restaurant, and never looks them up", async () => {
    getUserById.mockClear();
    const result = await resolveReferenceProfile(client, home, override("user-outsider"), null);
    expect(result.window!.basis).toMatchObject({ kind: "override", by: "someone here" });
    expect(JSON.stringify(result)).not.toContain("Outside Lead");
    expect(getUserById).not.toHaveBeenCalled();
  });

  it("still prefers the house override over the producer's own window", async () => {
    const result = await resolveReferenceProfile(client, home, override("user-member"), null);
    expect(result.notes).toHaveLength(1);
    expect(result.window!.value).toEqual({ start: 2025, end: 2035 });
  });
});
