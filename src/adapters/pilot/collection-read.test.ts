import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { readCollection } from "./collection-read";
import { COLLECTION_READ_PAGE_SIZE, MAX_COLLECTION_ROWS } from "@/domains/pilot/collection/contract";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const resolution = { kind: "resolved" as const, actorUserId: id(1), actorId: id(2), context: { tenantId: id(3), tenantName: "Private cellar" } };
const identity = { package_id: id(8), wine_id: id(9), producer_name: "Owner", wine_name: "Wine", vintage_kind: "unknown", vintage_year: null, volume_ml: 750 };
const bottle = (n: number) => ({ bottle_id: id(n), owner_tenant_id: id(3), venue_id: null, lot_id: id(7), wine_id: id(9), package_id: id(8), remaining_ml: 750, state_version: 0, status: "sealed", custody_location_id: id(6), identity_snapshot: identity });
function db(bottles: unknown[], repeatPage = false, options: { maxServerRows?: number; photos?: unknown[]; identities?: unknown[]; locations?: unknown[] } = {}) {
  const calls: { table: string; filters: [string, unknown][]; cursor?: string; end?: number }[] = [];
  const rows: Record<string, unknown[]> = { pilot_stock_bottles: bottles,
    custody_locations: [{ id: id(6), tenant_id: id(3), venue_id: null, parent_location_id: null, kind: "personal_cellar", name: "Cellar", active: true }],
    collection_wines: [{ owner_tenant_id: id(3), package_id: id(8), identity_snapshot: identity }], collection_photos: [], ...(options.photos ? { collection_photos: options.photos } : {}),
    ...(options.identities ? { collection_wines: options.identities } : {}), ...(options.locations ? { custody_locations: options.locations } : {}) };
  const client = { from: (table: string) => {
    const call: typeof calls[number] = { table, filters: [] }; calls.push(call); let key = "";
    const query = { select: () => query, eq: (field: string, value: unknown) => { call.filters.push([field, value]); return query; },
      is: (field: string, value: unknown) => { call.filters.push([field, value]); return query; },
      order: (field: string) => { key = field; return query; }, range: (_start: number, end: number) => { call.end = end; return query; },
      gt: (_field: string, cursor: string) => { call.cursor = cursor; return query; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ error: null,
        data: rows[table].filter(row => !call.filters.some(([field, value]) => field === "active" && (row as Record<string, unknown>)[field] !== value))
          .filter(row => repeatPage || !call.cursor || String((row as Record<string, unknown>)[key]) > call.cursor)
          .slice(0, Math.min((call.end ?? 0) + 1, options.maxServerRows ?? COLLECTION_READ_PAGE_SIZE)) })) };
    return query;
  } } as unknown as ReceivingDb;
  return { client, calls };
}
describe("authenticated collection keyset reader", () => {
  it("continues short server pages until an empty page confirms exhaustion", async () => {
    const { client, calls } = db(Array.from({ length: 251 }, (_, n) => bottle(n + 100)), false, { maxServerRows: 100 });
    const data = await readCollection(client, resolution); expect(data.bottles).toHaveLength(251);
    const stock = calls.filter(call => call.table === "pilot_stock_bottles"); expect(stock).toHaveLength(4);
    expect(stock.map(call => call.cursor)).toEqual([undefined, id(199), id(299), id(350)]);
  });
  it("still requires advancing cursors when the server page is short", async () => {
    const { client } = db(Array.from({ length: 100 }, (_, n) => bottle(n + 100)), true, { maxServerRows: 25 });
    await expect(readCollection(client, resolution)).rejects.toThrow("collection_cursor_invalid");
  });
  it("keeps scalar inventory available with photo/assertion histories beyond the workspace cap", async () => {
    const photos = Array.from({ length: MAX_COLLECTION_ROWS + 1 }, (_, n) => ({ id: id(n + 20000), owner_tenant_id: id(3),
      bottle_id: id(100), semantics: "label", captured_at: "2026-10-13T00:00:00Z", recorded_at: "2026-10-13T00:00:00Z" }));
    const full = db([bottle(100)], false, { photos });
    await expect(readCollection(full.client, resolution)).rejects.toThrow("collection_unavailable");
    const scalar = db([bottle(100)], false, { photos, identities: Array(MAX_COLLECTION_ROWS + 1).fill(null) });
    const data = await readCollection(scalar.client, resolution, { inventoryOnly: true });
    expect(data.bottles).toHaveLength(1); expect(data.photos).toEqual([]); expect(data.identities).toEqual([]);
    expect(scalar.calls.some(call => call.table === "collection_photos" || call.table === "collection_wines")).toBe(false);
  });
  it("reads the saved wines with the vintage as it was corrected, only the owner's, and never what was typed first", async () => {
    const corrected = { ...identity, vintage_kind: "year", vintage_year: 2015 };
    const { client, calls } = db([{ ...bottle(100), identity_snapshot: corrected }], false, { identities: [{ owner_tenant_id: id(3), package_id: id(8), identity_snapshot: corrected }] });
    const data = await readCollection(client, resolution);
    expect([data.identities, data.bottles[0].identity]).toEqual([[corrected], corrected]);
    expect(calls.filter(call => call.table === "collection_wines").map(call => call.filters)).toEqual([[["owner_tenant_id", id(3)]], [["owner_tenant_id", id(3)]]]);
    expect(calls.some(call => call.table === "collection_identity_assertions")).toBe(false);
  });
  it("filters inactive places in the authenticated database query before applying the row cap", async () => {
    const locations = [{ id: id(6), tenant_id: id(3), venue_id: null, parent_location_id: null, kind: "personal_cellar", name: "Cellar", active: true },
      ...Array.from({ length: MAX_COLLECTION_ROWS + 1 }, (_, n) => ({ id: id(n + 1000), active: false }))];
    const { client, calls } = db([bottle(100)], false, { locations });
    const data = await readCollection(client, resolution, { inventoryOnly: true }); expect(data.locations).toHaveLength(1);
    const places = calls.filter(call => call.table === "custody_locations");
    for (const call of places) expect(call.filters).toEqual([["tenant_id", id(3)], ["venue_id", null], ["active", true]]);
  });
  it("retains only photos linked to an exact recorded bottle ID", async () => {
    const photos = [id(100), id(999)].map((bottleId, n) => ({ id: id(n + 20), owner_tenant_id: id(3), bottle_id: bottleId,
      semantics: "label", captured_at: "time", recorded_at: "time" }));
    const { client } = db([bottle(100)], false, { photos });
    expect((await readCollection(client, resolution)).photos.map(photo => photo.bottleId)).toEqual([id(100)]);
  });

  it("reads every row beyond the first server page using contract-valid pilot IDs and owner filters", async () => {
    const { client, calls } = db(Array.from({ length: COLLECTION_READ_PAGE_SIZE + 1 }, (_, n) => bottle(n + 100)));
    const data = await readCollection(client, resolution);
    expect(data.bottles).toHaveLength(COLLECTION_READ_PAGE_SIZE + 1);
    expect(data.bottles.at(-1)?.id).toBe(id(COLLECTION_READ_PAGE_SIZE + 100));
    const stock = calls.filter(call => call.table === "pilot_stock_bottles"); expect(stock).toHaveLength(3);
    expect(stock[1].cursor).toBe(id(COLLECTION_READ_PAGE_SIZE + 99));
    for (const call of stock) { expect(call.end).toBe(COLLECTION_READ_PAGE_SIZE - 1); expect(call.filters).toEqual([["owner_tenant_id", id(3)], ["venue_id", null]]); }
    expect(data.scope).toEqual({ tenantId: id(3), actorId: id(2) });
  });
  it("fails closed beyond the shared collection cap rather than exporting a truncated inventory", async () => {
    const { client } = db(Array.from({ length: MAX_COLLECTION_ROWS + 1 }, (_, n) => bottle(n + 100)));
    await expect(readCollection(client, resolution)).rejects.toThrow("collection_unavailable");
  });
  it("rejects a repeated keyset page instead of looping or duplicating rows", async () => {
    const { client } = db(Array.from({ length: COLLECTION_READ_PAGE_SIZE }, (_, n) => bottle(n + 100)), true);
    await expect(readCollection(client, resolution)).rejects.toThrow("collection_cursor_invalid");
  });
  it("rejects foreign owner and identity linkage even if a successful transport returns them", async () => {
    for (const row of [{ ...bottle(100), owner_tenant_id: id(99) }, { ...bottle(100), wine_id: id(99) }]) {
      const { client } = db([row]); await expect(readCollection(client, resolution)).rejects.toThrow("collection_scope_mismatch");
    }
    const { client } = db([], false, { identities: [{ owner_tenant_id: id(99), package_id: id(8), identity_snapshot: identity }] });
    await expect(readCollection(client, resolution)).rejects.toThrow("collection_scope_mismatch");
  });
});
