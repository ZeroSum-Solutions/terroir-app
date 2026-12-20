// resolveCellarContext over the rows its queries return. What those queries return
// against a real database (the kind filter, the section and list join, this
// restaurant's config) is proven by supabase/tests/wine_profile_cellar_context.test.sql;
// this test feeds the same rows, in the shape the embed returns, through the resolver.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "@/types/database";
import { resolveCellarContext } from "./resolve-cellar-context";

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

const restaurant = "restaurant-home";
const listed = "wine-listed";
const bare = "wine-bare";
const listRow = (bottlePrice: number, isPublished: boolean): Row => ({
  restaurant_id: restaurant,
  wine_id: listed,
  bottle_price: bottlePrice,
  hidden: false,
  is_available: true,
  wine_list_sections: { wine_lists: { is_published: isPublished, archived: false } },
});

const client = fakeClient({
  inventory_items: [
    { restaurant_id: restaurant, wine_id: listed, quantity: 1, unit_cost: 40, added_at: "2026-03-01T10:00:00+00:00", bin_location: null, section: null, format: null },
    { restaurant_id: restaurant, wine_id: listed, quantity: 4, unit_cost: 80, added_at: "2026-06-01T10:00:00+00:00", bin_location: null, section: null, format: "magnum" },
  ],
  pour_events: [
    { restaurant_id: restaurant, wine_id: listed, kind: "pour", occurred_at: "2026-07-10T20:00:00+00:00" },
    { restaurant_id: restaurant, wine_id: listed, kind: "spill", occurred_at: "2026-08-25T20:00:00+00:00" },
  ],
  wine_list_items: [listRow(95, true), listRow(20, false)],
  cellar_config: [{ restaurant_id: restaurant, health_dead_stock_days: 45 }],
});

describe("resolveCellarContext over the rows its queries return", () => {
  it("counts the selling format apart from magnums and weights cost across lots", async () => {
    const facts = await resolveCellarContext(client, restaurant, listed, 750);
    expect(facts.sellingFormatUnits).toBe(1);
    expect(facts.otherFormatUnits).toBe(4);
    expect(facts.weightedUnitCost).toBe(72);
    expect(facts.lastPutAwayAt).toBe("2026-06-01");
  });

  it("takes the published price through the embedded list, ignoring the draft list", async () => {
    const facts = await resolveCellarContext(client, restaurant, listed, 750);
    expect(facts.publishedBottlePrice).toBe(95);
    expect(facts.listedAndOrderable).toBe(true);
  });

  it("takes the last real pour as the depletion, not the later spill", async () => {
    const facts = await resolveCellarContext(client, restaurant, listed, 750);
    expect(facts.lastDepletionAt).toBe("2026-07-10");
  });

  it("reads the dead-stock threshold from this restaurant's config", async () => {
    const facts = await resolveCellarContext(client, restaurant, listed, 750);
    expect(facts.deadStockDays).toBe(45);
  });

  it("reports an unstocked, unlisted wine as exactly that", async () => {
    const facts = await resolveCellarContext(client, restaurant, bare, 750);
    expect(facts.bottleCount).toBe(0);
    expect(facts.listedAndOrderable).toBe(false);
    expect(facts.publishedBottlePrice).toBeNull();
    expect(facts.lastDepletionAt).toBeNull();
  });
});
