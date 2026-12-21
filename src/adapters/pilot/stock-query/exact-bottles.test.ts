// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readExactPackageBottles } from "./exact-bottles";

const NOW = new Date("2026-10-16T12:00:00.000Z");
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SCOPE = { actorId: ID(11), tenantId: ID(1), venueId: ID(2) };
const WINE_ID = ID(101);
const PACKAGE_ID = ID(201);
const PLACE_A = ID(301);
const PLACE_B = ID(302);
const LOT_1 = ID(401);

function bottleRow(index: number, overrides: Record<string, unknown> = {}) {
  return {
    bottle_id: ID(500 + index),
    owner_tenant_id: SCOPE.tenantId,
    venue_id: SCOPE.venueId,
    lot_id: LOT_1,
    wine_id: WINE_ID,
    package_id: PACKAGE_ID,
    captured_capacity_ml: 750,
    remaining_ml: index === 1 ? 450 : 750,
    state_version: index,
    status: index === 1 ? "open" : "sealed",
    custody_location_id: index % 2 === 0 ? PLACE_B : PLACE_A,
    location_label: index % 2 === 0 ? "Rack B" : "Rack A",
    identity_snapshot: {
      wine_id: WINE_ID,
      package_id: PACKAGE_ID,
      producer_name: "Domaine Exact",
      wine_name: "Single Parcel",
      vintage_kind: "year",
      vintage_year: 2021,
      volume_ml: 750,
    },
    ...overrides,
  };
}

function mockBottleClient(rows: Record<string, unknown>[], error: unknown = null) {
  const calls: unknown[][] = [];
  const client = {
    from(table: string) {
      const queryCalls: unknown[][] = [["from", table]];
      calls.push(queryCalls[0]);
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "gt", "order", "range"]) {
        query[method] = (...args: unknown[]) => {
          const entry = [method, ...args];
          queryCalls.push(entry);
          calls.push(entry);
          return query;
        };
      }
      query.then = (resolve: (value: unknown) => unknown, reject: (err: unknown) => unknown) =>
        Promise.resolve().then(() => {
          if (error) return { data: null, error };
          const gtCall = queryCalls.find((c) => c[0] === "gt" && c[1] === "bottle_id");
          const afterBottleId = typeof gtCall?.[2] === "string" ? gtCall[2] : null;
          const filtered = afterBottleId
            ? rows.filter((r) => String(r.bottle_id) > afterBottleId)
            : rows;
          const rangeCall = queryCalls.find((c) => c[0] === "range");
          const from = Number(rangeCall?.[1] ?? 0);
          const to = Number(rangeCall?.[2] ?? filtered.length);
          return { data: filtered.slice(from, to + 1), error: null };
        }).then(resolve, reject);
      return query;
    },
  } as unknown as ReceivingDb;
  return { client, calls };
}

describe("readExactPackageBottles", () => {
  it("returns bounded exact bottle and lot IDs with hasMore detection and isDisplayRepresentativeOnly: false", async () => {
    const { client, calls } = mockBottleClient([bottleRow(1), bottleRow(2), bottleRow(3)]);
    const result = await readExactPackageBottles(client, SCOPE, PACKAGE_ID, 2, { now: () => NOW });

    expect(calls).toContainEqual(["from", "pilot_stock_bottles"]);
    expect(calls).toContainEqual(["eq", "owner_tenant_id", SCOPE.tenantId]);
    expect(calls).toContainEqual(["eq", "venue_id", SCOPE.venueId]);
    expect(calls).toContainEqual(["eq", "package_id", PACKAGE_ID]);
    expect(calls).toContainEqual(["range", 0, 2]);

    expect(result.hasMore).toBe(true);
    expect(result.nextAfterBottleId).toBe(ID(502));
    expect(result.bottles).toHaveLength(2);
    expect(result.bottles.map((b) => b.bottleId)).toEqual([ID(501), ID(502)]);
    expect(result.bottles.every((b) => b.lotId === LOT_1 && b.isDisplayRepresentativeOnly === false)).toBe(true);
    expect(result.asOf).toBe(NOW.toISOString());
  });

  it("filters by placeId when provided and enforces matching location", async () => {
    const { client, calls } = mockBottleClient([bottleRow(1)]);
    const result = await readExactPackageBottles(client, SCOPE, PACKAGE_ID, 10, { placeId: PLACE_A, now: () => NOW });
    expect(calls).toContainEqual(["eq", "custody_location_id", PLACE_A]);
    expect(result.hasMore).toBe(false);
    expect(result.nextAfterBottleId).toBeNull();
    expect(result.placeId).toBe(PLACE_A);
    expect(result.bottles).toHaveLength(1);

    const wrongPlace = mockBottleClient([bottleRow(2)]);
    await expect(readExactPackageBottles(wrongPlace.client, SCOPE, PACKAGE_ID, 10, { placeId: PLACE_A })).rejects.toThrow("stock_scope_mismatch");
  });

  it("paginates past bottle #25 with afterBottleId continuation and zero duplicates or omissions", async () => {
    const thirtyBottles = Array.from({ length: 30 }, (_, idx) => bottleRow(idx + 1));
    const { client, calls } = mockBottleClient(thirtyBottles);

    const page1 = await readExactPackageBottles(client, SCOPE, PACKAGE_ID, 25, { now: () => NOW });
    expect(page1.bottles).toHaveLength(25);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextAfterBottleId).toBe(ID(525));

    const page2 = await readExactPackageBottles(client, SCOPE, PACKAGE_ID, 25, {
      afterBottleId: page1.nextAfterBottleId!,
      now: () => NOW,
    });
    expect(calls).toContainEqual(["gt", "bottle_id", ID(525)]);
    expect(page2.bottles).toHaveLength(5);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextAfterBottleId).toBeNull();
    expect(page2.bottles.map((b) => b.bottleId)).toEqual([ID(526), ID(527), ID(528), ID(529), ID(530)]);

    const allIds = [...page1.bottles, ...page2.bottles].map((b) => b.bottleId);
    expect(new Set(allIds).size).toBe(30);
  });

  it("fails closed on foreign package, foreign venue, unsorted bottles, stale cursor row, or DB error", async () => {
    const foreignPkg = mockBottleClient([bottleRow(1, {
      package_id: ID(999),
      identity_snapshot: { ...bottleRow(1).identity_snapshot as object, package_id: ID(999) },
    })]);
    await expect(readExactPackageBottles(foreignPkg.client, SCOPE, PACKAGE_ID, 10)).rejects.toThrow("stock_scope_mismatch");

    const foreignVenue = mockBottleClient([bottleRow(1, { venue_id: ID(998) })]);
    await expect(readExactPackageBottles(foreignVenue.client, SCOPE, PACKAGE_ID, 10)).rejects.toThrow("stock_scope_mismatch");

    const unsorted = mockBottleClient([bottleRow(2), bottleRow(1)]);
    await expect(readExactPackageBottles(unsorted.client, SCOPE, PACKAGE_ID, 10)).rejects.toThrow("stock_cursor_invalid");

    const staleCursor = {
      from() {
        const query: Record<string, unknown> = {};
        for (const method of ["select", "eq", "gt", "order", "range"]) query[method] = () => query;
        query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [bottleRow(5)], error: null }).then(resolve);
        return query;
      },
    } as unknown as ReceivingDb;
    await expect(readExactPackageBottles(staleCursor, SCOPE, PACKAGE_ID, 10, { afterBottleId: ID(505) })).rejects.toThrow("stock_cursor_invalid");

    const failing = mockBottleClient([], { code: "57014" });
    await expect(readExactPackageBottles(failing.client, SCOPE, PACKAGE_ID, 10)).rejects.toThrow("stock_read_unavailable");
  });
});
