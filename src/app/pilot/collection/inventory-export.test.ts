import { describe, expect, it } from "vitest";
import { collectionWorkspaceSchema, MAX_COLLECTION_ROWS, MAX_COLLECTION_TEXT_LENGTH, MAX_COLLECTION_LOCATION_DEPTH, MAX_COLLECTION_LOCATION_PATH_LENGTH, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { collectionPlace, csvCell, filterInventory, inventoryCsv, inventorySnapshot, inventorySnapshotSchema } from "./inventory-export";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const identity = { package_id: id(8), wine_id: id(9), producer_name: '=HYPERLINK("bad")', wine_name: 'Cuvée, "A"\nReserve',
  vintage_kind: "year" as const, vintage_year: 2021, volume_ml: 750 };
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private",
  locations: [{ id: id(6), name: "Bin A", kind: "personal_cellar", parentId: null }, { id: id(16), name: "Bin B", kind: "bin", parentId: id(6) }],
  bottles: [{ id: id(15), lotId: id(7), locationId: id(16), stateVersion: 2, status: "open", remainingMl: 400, identity },
    { id: id(5), lotId: id(7), locationId: id(6), stateVersion: 0, status: "sealed", remainingMl: 750, identity }],
  identities: [identity], photos: [{ id: id(30), bottleId: id(5), semantics: "label", capturedAt: "private-photo-time", recordedAt: "private-photo-time" }] };
describe("private inventory whitelist and CSV", () => {
  it("shares the reader/workspace/export row cap and derives the full confirmed path boundary", () => {
    const locations: CollectionWorkspace["locations"] = Array.from({ length: MAX_COLLECTION_LOCATION_DEPTH }, (_, n) => ({
      id: id(100 + n), name: "a".repeat(MAX_COLLECTION_TEXT_LENGTH), parentId: n ? id(99 + n) : null, kind: n ? "bin" : "personal_cellar"
    }));
    const bounded = { ...data, locations, bottles: [{ ...data.bottles[0], locationId: locations.at(-1)!.id }] };
    const snapshot = inventorySnapshot(bounded, "2026-10-13T12:00:00.000Z");
    expect(snapshot.rows[0].location).toHaveLength(MAX_COLLECTION_LOCATION_PATH_LENGTH);
    expect(collectionWorkspaceSchema.safeParse(bounded).success).toBe(true);
    const bottles = Array.from({ length: MAX_COLLECTION_ROWS }, (_, n) => ({ ...data.bottles[0], id: id(100 + n) }));
    expect(inventorySnapshot({ ...data, bottles }, snapshot.generatedAt).rows).toHaveLength(MAX_COLLECTION_ROWS);
    const oversized = { ...data, bottles: [...bottles, { ...data.bottles[0], id: id(20000) }] };
    expect(collectionWorkspaceSchema.safeParse(oversized).success).toBe(false);
    expect(() => inventorySnapshot(oversized, snapshot.generatedAt)).toThrow();
  });

  it("projects only exact stock scalars in deterministic bottle order", () => {
    const snapshot = inventorySnapshot(data, "2026-10-13T12:00:00.000Z");
    expect(snapshot.rows.map(r => r.bottleId)).toEqual([id(5), id(15)]);
    expect(JSON.stringify(snapshot)).not.toContain("private-photo-time");
    expect(JSON.stringify(snapshot)).not.toContain(id(30));
    expect(snapshot.rows[1]).toMatchObject({ locationId: id(16), status: "open", stateVersion: 2, remainingMl: 400 });
    const csv = inventoryCsv(snapshot);
    expect(csv).toContain('"\'=HYPERLINK(""bad"")"');
    expect(csv).toContain('"Cuvée, ""A""\nReserve"');
    expect(csv).not.toContain(data.actorUserId);
    expect(csv).not.toContain(data.scope.actorId);
    expect(csv).not.toContain("photos");
    expect(csv).toBe(inventoryCsv({ ...snapshot, rows: [...snapshot.rows].reverse() }));
  });
  it.each(["=1+1", "+SUM(1)", "-1+2", "@SUM(1)", "  =2", "\tvalue", "\rvalue", "\nvalue", "\u0000=1", "＝1+1"])("neutralizes spreadsheet prefix %j", value => {
    expect(csvCell(value)).toBe(`"'${value}"`);
  });
  it("rejects additional output fields, invalid dates and duplicate physical IDs", () => {
    const snapshot = inventorySnapshot(data, "2026-10-13T12:00:00.000Z");
    expect(inventorySnapshotSchema.safeParse({ ...snapshot, photos: data.photos }).success).toBe(false);
    expect(inventorySnapshotSchema.safeParse({ ...snapshot, rows: [{ ...snapshot.rows[0], signedUrl: "https://private" }] }).success).toBe(false);
    expect(() => inventorySnapshot(data, "today")).toThrow();
    expect(() => inventorySnapshot({ ...data, bottles: [data.bottles[0], data.bottles[0]] }, snapshot.generatedAt)).toThrow();
  });
  it("combines text/location/status facets without mutating identity or input order", () => {
    const original = JSON.stringify(data);
    expect(filterInventory(data, "cuvee", id(16), "open", "vintage").map(b => b.id)).toEqual([id(15)]);
    expect(filterInventory(data, "", "", "sealed", "wine").map(b => b.id)).toEqual([id(5)]);
    expect(filterInventory(data, "", id(999), "", "location")).toEqual([]);
    expect(filterInventory(data, "", "", "", "wine").map(b => b.id)).toEqual([id(5), id(15)]);
    expect(JSON.stringify(data)).toBe(original);
  });
  it("exports confirmed full paths and distinguishes identically named bins by room and exact ID", () => {
    const hierarchy: CollectionWorkspace = { ...data, locations: [
      { id: id(6), name: "Home cellar", kind: "personal_cellar", parentId: null },
      { id: id(17), name: "West room", kind: "room", parentId: id(6) },
      { id: id(18), name: "East room", kind: "room", parentId: id(6) },
      { id: id(19), name: "A1", kind: "bin", parentId: id(17) },
      { id: id(20), name: "A1", kind: "bin", parentId: id(18) },
    ], bottles: [{ ...data.bottles[0], locationId: id(19) }, { ...data.bottles[1], locationId: id(20) }] };
    const snapshot = inventorySnapshot(hierarchy, "2026-10-13T12:00:00.000Z");
    expect(snapshot.rows.map(r => [r.locationId, r.location])).toEqual([
      [id(20), "Home cellar / East room / A1"], [id(19), "Home cellar / West room / A1"]]);
    expect(filterInventory(hierarchy, "", id(17), "", "location").map(b => b.id)).toEqual([id(15)]);
    expect(filterInventory(hierarchy, "", id(19), "", "location").map(b => b.id)).toEqual([id(15)]);
    expect(filterInventory(hierarchy, "", id(6), "", "location").map(b => b.id)).toEqual([id(5), id(15)]);
    expect(filterInventory(hierarchy, "west room", "", "", "wine").map(b => b.id)).toEqual([id(15)]);
    expect(inventoryCsv(snapshot)).toContain('"Home cellar / West room / A1"');
  });
  it("reports dangling, cyclic or ambiguous ancestry as unavailable without inventing a location", () => {
    const dangling = { ...data, locations: [{ ...data.locations[1], parentId: id(999) }] };
    const cycle = { ...data, locations: [{ ...data.locations[0], parentId: id(16) }, { ...data.locations[1], parentId: id(6) }] };
    const duplicate = { ...data, locations: [...data.locations, data.locations[1]] };
    for (const value of [dangling, cycle, duplicate]) {
      expect(collectionPlace(value, id(16))).toEqual({ label: "Place unavailable", ids: [], available: false });
      expect(inventorySnapshot(value, "2026-10-13T12:00:00.000Z").rows.find(r => r.bottleId === id(15))?.location).toBe("Place unavailable");
      expect(filterInventory(value, "", id(999), "", "wine")).toHaveLength(0);
    }
  });
  it("retains long confirmed path names and bounds unreasonably deep ancestry", () => {
    const long = { ...data, locations: data.locations.map(l => ({ ...l, name: "A".repeat(200) })) };
    expect(inventorySnapshot(long, "2026-10-13T12:00:00.000Z").rows[1].location).toHaveLength(403);
    const deep = { locations: Array.from({ length: 101 }, (_, n) => ({ id: id(100 + n), name: `Place ${n}`,
      parentId: n === 0 ? null : id(99 + n), kind: n === 0 ? "personal_cellar" as const : "bin" as const })) };
    expect(collectionPlace(deep, id(200)).available).toBe(false);
  });
  it("accepts exactly the source schema's maximum collection, producer and wine lengths", () => {
    const maximum = { ...data, tenantName: "C".repeat(200), bottles: data.bottles.map(b => ({ ...b,
      identity: { ...b.identity, producer_name: "P".repeat(200), wine_name: "W".repeat(200) } })) };
    const snapshot = inventorySnapshot(maximum, "2026-10-13T12:00:00.000Z");
    expect(snapshot.collection).toHaveLength(200); expect(snapshot.rows[0].producer).toHaveLength(200); expect(snapshot.rows[0].wine).toHaveLength(200);
    expect(() => inventorySnapshot({ ...maximum, tenantName: "C".repeat(201) }, snapshot.generatedAt)).toThrow();
  });
});
