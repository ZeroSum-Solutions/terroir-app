// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { readPurchasingHistory } from "../purchasing";
import {
  balanceRow, bottleRow, BUSINESS, event, id, LOT, lotRow, NOW, PACKAGE, reversalRow, SCOPE, sealedGroup, stockPage, VENUE, venueClient, type VenueOptions,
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
  return { ...made, rpc, card: () => readRunningLow(made.client, SCOPE, () => NOW) };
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
      const { card, rpc, tablesRead } = venue(levels);
      expect(await card()).toBeNull();
      expect(rpc.mock.calls.map(([name]) => name)).toEqual(["pilot_read_stock_levels"]);
      expect(tablesRead()).toEqual([]);
    }
  });
  it("never uses another venue's levels", async () => {
    await expect(venue([level()], {}, { venueId: id(5) }).card()).rejects.toThrow();
  });
});

/** What purchasing states for the same rows: a number of sealed packages, or unknown. */
async function purchasingSays(options: VenueOptions) {
  const history = await readPurchasingHistory(venueClient(options).client, SCOPE, { days: 28, includeCost: false, now: () => NOW });
  if (history.status !== "available") throw new Error(history.reason);
  const onHand = history.rows.find((row) => row.packageId === PACKAGE)?.onHand;
  return onHand?.state === "known" ? onHand.sealedPackages : null;
}
const noSummary = () => ({ data: null, error: { code: "PGRST202", message: "not found" } });

describe("running_low never states another number than purchasing", () => {
  it.each<[string, VenueOptions, number | null]>([
    ["stock that was never split into bottles", { tables: { physical_bottles: [] }, ...page(stockPage({ [LOT]: 5 })) }, 5],
    ["a bottle that was finished", { tables: { physical_bottles: [{ ...bottleRow(1), status: "closed" }] } }, 4],
    ["a bottle that was retired", { tables: { physical_bottles: [{ ...bottleRow(1), retired: true }] } }, 4],
    ["a sealed bottle at a place that was turned off", { tables: { physical_bottles: [bottleRow(1, id(8))] } }, null],
    ["an open bottle at a place that was turned off", { tables: { physical_bottles: [bottleRow(1, id(8), "open")] } }, null],
    ["a delivery with no balance", { tables: { stock_lots: [lotRow(0), lotRow(1)] } }, null],
    ["a finished delivery beside one with stock", { tables: { stock_lots: [lotRow(0), lotRow(1)] }, ...page(stockPage({ [LOT]: 0, [id(101)]: 3 })) }, 3],
    ["a delivery taken back that still has a balance", { tables: { stock_movements: [reversalRow(0)] } }, null],
    ["a venue without the stock summary", { tables: { stock_balances: [balanceRow(0)], physical_bottles: [] }, rpc: noSummary }, 1],
  ])("%s", async (_name, options, sealed) => {
    expect(await purchasingSays(options)).toBe(sealed);
    const card = await venue([level()], options).card();
    if (sealed === null) expect(card).toBe("inconclusive");
    else expect(card).toMatchObject({ evidence: [{ detail: expect.stringMatching(new RegExp(`^${sealed} sealed bottles? left,`)) }] });
  });
});

describe("running_low while someone is writing", () => {
  type Tables = Record<string, Record<string, unknown>[]>;
  /** Writes once, just before the stock is read: after the deliveries were read, so the first try sees two moments. */
  const during = (write: (tables: Tables) => void, always = false): VenueOptions["onRead"] => {
    let written = false;
    return (table, tables) => {
      if (table !== "pilot_stock_summary" || (written && !always)) return;
      written = true;
      write(tables as Tables);
    };
  };
  const stockReads = (made: ReturnType<typeof venue>) => made.rpc.mock.calls.filter(([name]) => name === "pilot_stock_summary").length;

  it("reads everything again when a delivery is taken back meanwhile", async () => {
    let stock = stockPage({ [LOT]: 4 });
    const made = venue([level()], {
      onRead: during((tables) => { tables.stock_movements.push(reversalRow(0)); tables.physical_bottles.length = 0; stock = stockPage({}); }),
      rpc: () => ({ data: stock, error: null }),
    });
    expect(await made.card()).toMatchObject({ evidence: [{ detail: "0 sealed bottles left, you keep at least 6 · 6 short" }] });
    expect(stockReads(made)).toBe(2);
  });
  it("reads everything again when bottles move or a delivery lands meanwhile", async () => {
    const move = venue([level()], { onRead: during((tables) => { tables.physical_stock_events.push(event(2, "move", {}, {}, 0)); }) });
    expect(await move.card()).toMatchObject({ evidence: [{ detail: "4 sealed bottles left, you keep at least 6 · 2 short" }] });
    expect(stockReads(move)).toBe(2);

    let stock = stockPage({ [LOT]: 4 });
    const landed = venue([level(9)], {
      onRead: during((tables) => { tables.stock_lots.push(lotRow(1)); stock = stockPage({ [LOT]: 4, [id(101)]: 3 }); }),
      rpc: () => ({ data: stock, error: null }),
    });
    expect(await landed.card()).toMatchObject({ evidence: [{ detail: "7 sealed bottles left, you keep at least 9 · 2 short" }] });
  });
  it("gives no figure when the records keep changing", async () => {
    let next = 0;
    const made = venue([level()], { onRead: during((tables) => { tables.stock_lots.push(lotRow((next += 1))); }, true) });
    await expect(made.card()).rejects.toMatchObject({ name: "PurchasingReadError", code: "records_changed" });
    expect(stockReads(made)).toBe(2);
  });
  it("gives no figure for a reversal of a delivery nobody read, or when stock cannot be read", async () => {
    await expect(venue([level()], { tables: { stock_movements: [reversalRow(4)] } }).card()).rejects.toMatchObject({ code: "records_changed" });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(venue([level()], { rpc: () => ({ data: null, error: { code: "XX000", message: "down" } }) }).card()).rejects.toMatchObject({ code: "read_unavailable" });
    quiet.mockRestore();
  });
});
