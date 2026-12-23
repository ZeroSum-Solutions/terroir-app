// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { MAX_RECEIPT_ROWS } from "../purchasing/ledger-rows";
import {
  bottleRow, BUSINESS, event, id, LOT, lotRow, NOW, PACKAGE, reversalRow, SCOPE, stockPage, VENUE, venueClient, type VenueOptions,
} from "../purchasing/venue.fixtures.test-helper";
import { readBrief } from ".";

/** Both cards that rest on stock, read for real over one venue: nothing here replaces a reader. */
function brief(options: VenueOptions = {}) {
  const level = { packageId: PACKAGE, producerName: "Producer", wineName: "Cuvee", vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750, minPackages: 6, levelVersion: 3 };
  const made = venueClient({ rpc: () => ({ data: stockPage({ [LOT]: 2 }, 600), error: null }), ...options,
    tables: { physical_bottles: [], physical_stock_events: [{ ...event(1, "open", {}, {}, 20), bottle_id: id(950) }], ...options.tables } });
  const others = made.client.rpc as unknown as (name: string) => Promise<unknown>;
  const rpc = vi.fn(async (name: string) => (name === "pilot_read_stock_levels"
    ? { data: { version: 1, businessId: BUSINESS, venueId: VENUE, canEdit: true, levels: [level] }, error: null } : others(name)));
  Object.assign(made.client, { rpc });
  return readBrief(made.client, SCOPE, { reconcilePos: false, service: true, count: false, stockLevels: true }, () => NOW);
}
const wordsOf = (answer: Awaited<ReturnType<typeof brief>>) => Object.fromEntries(answer.cards.map((card) => [card.kind, card.evidence.map((item) => item.detail)]));

describe("the cards that rest on stock, together", () => {
  it("counts sealed bottles for one and the open bottle for the other", async () => {
    const answer = await brief();
    expect(answer.sources).toMatchObject({ open_too_long: "ready", running_low: "ready" });
    expect(answer.cards.map((card) => card.kind)).toEqual(["open_too_long", "running_low"]);
    expect(wordsOf(answer).running_low).toEqual(["2 sealed bottles left, you keep at least 6 · 4 short"]);
  });
  it("reads its own stock again when a delivery is taken back between the two", async () => {
    let stock = stockPage({ [LOT]: 2 }, 600), reads = 0;
    const answer = await brief({
      rpc: () => ({ data: stock, error: null }),
      onRead: (table, tables) => {
        // The first stock read belongs to the first card. The delivery goes back before the second one.
        if (table !== "pilot_stock_summary" || (reads += 1) !== 2) return;
        tables.stock_movements.push(reversalRow(0));
        stock = stockPage({});
      },
    });
    expect(wordsOf(answer).running_low).toEqual(["0 sealed bottles left, you keep at least 6 · 6 short"]);
    expect(reads).toBeGreaterThan(2);
  });
  it("names a venue with too many records only on the card that needs them, and states no number", async () => {
    const lots = (count: number) => Array.from({ length: count }, (_, n) => ({ ...lotRow(), id: n === 0 ? LOT : id(100_000 + n) }));
    const hidden = (count: number) => Array.from({ length: count }, (_, n) => bottleRow(10_000 + n, id(8)));
    const tooMany: NonNullable<VenueOptions["tables"]>[] = [{ stock_lots: lots(MAX_RECEIPT_ROWS + 1) }, { stock_movements: Array.from({ length: MAX_RECEIPT_ROWS + 1 }, (_, n) => ({ ...reversalRow(0), id: id(100_000 + n) })) }, { physical_bottles: hidden(MAX_RECEIPT_ROWS + 1) }];
    for (const tables of tooMany) {
      const answer = await brief({ tables });
      expect(answer.sources).toMatchObject({ open_too_long: "ready", running_low: "limit_reached" });
      expect(wordsOf(answer).running_low).toBeUndefined();
    }
    expect((await brief({ tables: { stock_lots: lots(MAX_RECEIPT_ROWS) } })).sources.running_low).not.toBe("limit_reached");
  });
});
