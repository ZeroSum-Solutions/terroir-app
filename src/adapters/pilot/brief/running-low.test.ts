// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { readVenueStock } from "../open-bottle-age";
import { readPurchasingHistory } from "../purchasing";
import {
  bottleRow, BUSINESS, id, LOT, lotRow, NOW, PACKAGE, reversalRow, SCOPE, sealedGroup, stockPage, VENUE, venueClient, type VenueOptions,
} from "../purchasing/venue.fixtures.test-helper";
import { readRunningLow } from "./running-low";

const level = (minPackages: number | null = 6, packageId = PACKAGE) => ({
  packageId, producerName: "Producer", wineName: "Cuvee", vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750, minPackages, levelVersion: 3,
});
/** The purchasing venue, which also answers the level read. */
function venue(levels: unknown[], options: VenueOptions = {}, at: object = {}) {
  const made = venueClient(options);
  const stockRpc = made.client.rpc as unknown as (name: string) => Promise<unknown>;
  const rpc = vi.fn(async (name: string) => (name === "pilot_read_stock_levels"
    ? { data: { version: 1, businessId: BUSINESS, venueId: VENUE, canEdit: true, levels, ...at }, error: null } : stockRpc(name)));
  Object.assign(made.client, { rpc });
  const stock = vi.fn(() => readVenueStock(made.client, SCOPE, () => NOW));
  return { ...made, stock, card: () => readRunningLow(made.client, SCOPE, stock) };
}
const page = (data: unknown) => ({ rpc: () => ({ data, error: null }) });
const place = id(70);
const twoPlaces = () => {
  const one = stockPage({ [LOT]: 3 });
  const rows = [...one.rows, { ...one.rows[0], key: `1:${LOT}:${id(901)}`, account_id: id(901), custody_location_id: place, location_label: "Room", package_count: 2 }, sealedGroup(2, place)];
  return { ...one, rows, total: rows.length };
};

describe("running_low over the venue's own rows", () => {
  it.each([
    ["one place", stockPage({ [LOT]: 4 }), 4],
    ["two places, each once, with its tracked sealed bottles not added again", twoPlaces(), 5],
    ["an open bottle left out of the sealed count", stockPage({ [LOT]: 2 }, 600), 2],
    ["a finished delivery", stockPage({ [LOT]: 0 }), 0],
  ])("states what purchasing states for %s", async (_name, data, sealed) => {
    const tables = { physical_bottles: [bottleRow(1)] };
    const history = await readPurchasingHistory(venueClient({ tables, ...page(data) }).client, SCOPE, { days: 28, includeCost: false, now: () => NOW });
    expect(history).toMatchObject({ rows: [{ packageId: PACKAGE, onHand: { state: "known", sealedPackages: sealed } }] });
    expect(await venue([level()], { tables, ...page(data) }).card()).toMatchObject({
      evidence: [{ subjectId: PACKAGE, label: "Producer · Cuvee · 2020 · 750 ml", detail: `${sealed} sealed bottles left, you keep at least 6 · ${6 - sealed} short` }],
    });
  });
  it("is silent where purchasing says unknown, and says so", async () => {
    const tables = { physical_bottles: [bottleRow(1, id(8))] };
    const history = await readPurchasingHistory(venueClient({ tables }).client, SCOPE, { days: 28, includeCost: false, now: () => NOW });
    expect(history).toMatchObject({ rows: [{ onHand: { state: "unknown" } }] });
    expect(await venue([level()], { tables }).card()).toBe("inconclusive");
  });
  it("shows a wine that has a level and was never delivered", async () => {
    expect(await venue([level(2, id(201))]).card()).toMatchObject({ evidence: [{ subjectId: id(201), detail: "0 sealed bottles left, you keep at least 2 · 2 short" }] });
  });
  it("shows a wine whose only delivery was reversed", async () => {
    const tables = { stock_movements: [reversalRow(0)], physical_bottles: [] };
    expect(await venue([level()], { tables, ...page(stockPage({ [LOT]: 0 })) }).card()).toMatchObject({ evidence: [{ detail: "0 sealed bottles left, you keep at least 6 · 6 short" }] });
  });
  it("reads no stock for a venue without levels", async () => {
    for (const levels of [[], [level(null)]]) {
      const { card, stock, tablesRead } = venue(levels);
      expect(await card()).toBeNull();
      expect(stock).not.toHaveBeenCalled();
      expect(tablesRead()).toEqual([]);
    }
  });
  it("never uses another venue's levels", async () => {
    await expect(venue([level()], {}, { venueId: id(5) }).card()).rejects.toThrow();
  });
  it("gives no figure when a delivery lands during the read", async () => {
    await expect(venue([level()], { tables: { stock_lots: [lotRow(1)] } }).card()).rejects.toThrow("stock_levels_records_changed");
  });
});
