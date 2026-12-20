// resolveCellarContext over the rows its queries return. What those queries return
// against a real database (the kind filter, the section and list join, this
// restaurant's config) is proven by supabase/tests/wine_profile_cellar_context.test.sql;
// this test feeds the same rows, in the shape the embed returns, through the resolver,
// and checks that every read it makes is scoped to the requested restaurant.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "@/types/database";
import { resolveCellarContext } from "./resolve-cellar-context";

type Row = Record<string, unknown>;
type Read = { table: string; filters: Array<[string, unknown]> };

function fakeClient(tables: Record<string, Row[]>, reads: Read[] = []): SupabaseClient<Database> {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const read: Read = { table, filters: [] };
    reads.push(read);
    const result = () => Promise.resolve({ data: rows, error: null });
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        read.filters.push([column, value]);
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
const stranger = "restaurant-stranger";
const listed = "wine-listed";
const bare = "wine-bare";
const listRow = (bottlePrice: number, isPublished: boolean, restaurantId = restaurant): Row => ({
  restaurant_id: restaurantId,
  wine_id: listed,
  bottle_price: bottlePrice,
  hidden: false,
  is_available: true,
  wine_list_sections: { wine_lists: { is_published: isPublished, archived: false } },
});

// Another restaurant stocks, pours, lists and configures the same wine. Its rows come
// first, so an unscoped read would pick them up (maybeSingle takes the first row).
const reads: Read[] = [];
const client = fakeClient({
  inventory_items: [
    { restaurant_id: stranger, wine_id: listed, quantity: 30, unit_cost: 5, added_at: "2026-11-01T10:00:00+00:00", bin_location: null, section: null, format: null },
    { restaurant_id: restaurant, wine_id: listed, quantity: 1, unit_cost: 40, added_at: "2026-03-01T10:00:00+00:00", bin_location: null, section: null, format: null },
    { restaurant_id: restaurant, wine_id: listed, quantity: 4, unit_cost: 80, added_at: "2026-06-01T10:00:00+00:00", bin_location: null, section: null, format: "magnum" },
  ],
  pour_events: [
    { restaurant_id: stranger, wine_id: listed, kind: "pour", occurred_at: "2026-11-20T20:00:00+00:00" },
    { restaurant_id: restaurant, wine_id: listed, kind: "pour", occurred_at: "2026-07-10T20:00:00+00:00" },
    { restaurant_id: restaurant, wine_id: listed, kind: "spill", occurred_at: "2026-08-25T20:00:00+00:00" },
  ],
  wine_list_items: [listRow(12, true, stranger), listRow(95, true), listRow(20, false)],
  cellar_config: [
    { restaurant_id: stranger, health_dead_stock_days: 7 },
    { restaurant_id: restaurant, health_dead_stock_days: 45 },
  ],
}, reads);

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

  it("scopes every read it makes to the requested restaurant", async () => {
    reads.length = 0;
    await resolveCellarContext(client, restaurant, listed, 750);
    expect(reads.map((r) => r.table).sort()).toEqual(
      ["cellar_config", "inventory_items", "pour_events", "wine_list_items"],
    );
    for (const { table, filters } of reads) {
      expect({ table, scoped: filters.filter(([column]) => column === "restaurant_id") }).toEqual({
        table,
        scoped: [["restaurant_id", restaurant]],
      });
    }
  });

  it("returns none of another restaurant's stock, pours, list prices or config", async () => {
    const facts = await resolveCellarContext(client, restaurant, listed, 750);
    expect(facts.sellingFormatUnits + facts.otherFormatUnits).toBe(5);
    expect(facts.lastDepletionAt).not.toBe("2026-11-20");
    expect(facts.publishedBottlePrice).not.toBe(12);
    expect(facts.deadStockDays).not.toBe(7);
  });

  it("reports an unstocked, unlisted wine as exactly that", async () => {
    const facts = await resolveCellarContext(client, restaurant, bare, 750);
    expect(facts.bottleCount).toBe(0);
    expect(facts.listedAndOrderable).toBe(false);
    expect(facts.publishedBottlePrice).toBeNull();
    expect(facts.lastDepletionAt).toBeNull();
  });
});
