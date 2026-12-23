import { describe, expect, it, vi } from "vitest";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupUnavailable } from "@/adapters/pilot/setup/onboarding";
import { readStockLevels, saveStockLevel, StockLevelRefusal } from "./stock-levels";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const venue = { businessId: id(1), venueId: id(2) };
const levels = { version: 1, ...venue, canEdit: true, levels: [{ packageId: id(3), producerName: "Sample Estate", wineName: "Hill Red", vintageKind: "year", vintageYear: 2019, packageKind: "bottle", volumeMl: 750, minPackages: 6, levelVersion: 1 }] };
const input = { requestKey: id(9), ...venue, packageId: id(3), expectedVersion: 1, minPackages: null };
const saved = { version: 1, kind: "stock_level", ...venue, packageId: id(3), levelVersion: 2, minPackages: null, outcome: "saved", replayed: false };
const failure = (code: string, message: string) => ({ data: null, error: { code, message } });
const database = (...answers: unknown[]) => {
  const rpc = vi.fn();
  for (const answer of answers) rpc.mockResolvedValueOnce(answer);
  return { rpc, client: { rpc } as unknown as ReceivingDb };
};
const quick = { pause: async () => {} };

describe("stock levels adapter", () => {
  it("reads every level of a venue, or one wine", async () => {
    const { rpc, client } = database({ data: levels, error: null }, { data: levels, error: null });
    expect(await readStockLevels(client, venue)).toEqual(levels);
    expect(rpc).toHaveBeenLastCalledWith("pilot_read_stock_levels", { p_business_id: id(1), p_venue_id: id(2), p_package_id: null });
    await readStockLevels(client, venue, id(3));
    expect(rpc).toHaveBeenLastCalledWith("pilot_read_stock_levels", { p_business_id: id(1), p_venue_id: id(2), p_package_id: id(3) });
  });
  it.each([{ venueId: id(5) }, { businessId: id(5) }])("never uses another venue's levels", async (other) => {
    await expect(readStockLevels(database({ data: { ...levels, ...other }, error: null }).client, venue)).rejects.toBeInstanceOf(SetupUnavailable);
  });
  it("takes ids in either case, and one wine's answer only for that wine", async () => {
    const upper = { businessId: "ABCDEF00-0000-4000-8000-000000000001", venueId: id(2) }, stored = { ...levels, businessId: upper.businessId.toLowerCase() };
    expect(await readStockLevels(database({ data: stored, error: null }).client, upper)).toEqual(stored);
    for (const answered of [[{ ...levels.levels[0], packageId: id(4) }], [levels.levels[0], levels.levels[0]]]) {
      await expect(readStockLevels(database({ data: { ...levels, levels: answered }, error: null }).client, venue, id(3))).rejects.toBeInstanceOf(SetupUnavailable);
    }
    expect((await readStockLevels(database({ data: { ...levels, levels: [] }, error: null }).client, venue, id(3))).levels).toEqual([]);
  });
  it.each([
    { businessId: id(5) }, { venueId: id(5) }, { packageId: id(5) }, { minPackages: 6 }, { levelVersion: 1 }, { levelVersion: 3 }, { outcome: "unchanged" },
  ])("does not take %j for the answer to this save", async (other) => {
    await expect(saveStockLevel(database({ data: { ...saved, ...other }, error: null }).client, input, quick)).rejects.toMatchObject({ retryable: false });
  });
  it("takes an unchanged answer at the version it was made from", async () => {
    const same = { ...saved, outcome: "unchanged", levelVersion: 1 };
    expect(await saveStockLevel(database({ data: same, error: null }).client, input, quick)).toEqual(same);
  });
  it("sends a clear as null, and the same request again while the database is busy", async () => {
    const { rpc, client } = database(failure("40001", "SCOPE_GRANTS_RETRY_TRANSACTION"), { data: saved, error: null });
    expect(await saveStockLevel(client, input, quick)).toEqual(saved);
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    expect(rpc).toHaveBeenLastCalledWith("pilot_save_stock_level", { p_request_key: id(9), p_business_id: id(1), p_venue_id: id(2), p_package_id: id(3), p_expected_version: 1, p_min_packages: null });
  });
  it.each([["PT409", "STOCK_LEVEL_STALE"], ["42501", "STOCK_LEVEL_DENIED"], ["55000", "STOCK_LEVEL_NOT_LISTED"], ["23505", "SETUP_KEY_CONFLICT"]] as const)("reports %s %s once", async (code, message) => {
    const { rpc, client } = database(failure(code, message));
    await expect(saveStockLevel(client, input, quick)).rejects.toEqual(new StockLevelRefusal(message));
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("does not guess when the answer is unknown", async () => {
    await expect(saveStockLevel(database(failure("XX000", "boom")).client, input, quick)).rejects.toMatchObject({ retryable: false });
    await expect(readStockLevels(database({ data: { ...levels, canEdit: undefined }, error: null }).client, venue)).rejects.toBeInstanceOf(SetupUnavailable);
    await expect(saveStockLevel(database(...Array.from({ length: 4 }, () => failure("40001", "x"))).client, input, quick)).rejects.toMatchObject({ retryable: true });
  });
});
