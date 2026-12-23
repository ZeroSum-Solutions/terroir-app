import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ToolScope } from "@/domains/agents/tools";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SUMMARY_MISSING } from "@/adapters/pilot/stock-query/stock-venue.test-helper";
import { createAgentToolPorts } from "./index";

vi.mock("@/adapters/pilot/physical-stock", async (original) => ({ ...await original<object>(), readPhysicalStock: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope: ToolScope = { businessId: id(1), venueId: id(2), actorId: id(11), actorUserId: id(10) };
const now = () => new Date("2026-06-15T12:00:00.000Z");
/** No stock summary function (before migration 0174): the port keeps the full read these tests pin. */
const client = { rpc: async () => ({ data: null, error: SUMMARY_MISSING }) } as unknown as ReceivingDb;
const observation = { startedAt: "2026-06-15T11:59:58.000Z", completedAt: "2026-06-15T11:59:59.000Z", consistency: "multiquery" as const };
const empty = { observation, lots: [], bottles: [] };

beforeEach(() => { vi.mocked(readPhysicalStock).mockReset(); });

describe("stock reads within one turn", () => {
  it("reads the venue once however many stock calls the turn makes, and hands every call the same snapshot", async () => {
    vi.mocked(readPhysicalStock).mockResolvedValue(empty);
    const ports = createAgentToolPorts(client, now);
    const [a, b] = await Promise.all([ports.stock.readStock(scope), ports.stock.readStock(scope)]);
    const reads = [a, b, await ports.stock.readStock({ ...scope })];
    expect(vi.mocked(readPhysicalStock)).toHaveBeenCalledTimes(1);
    expect(reads[1]).toBe(reads[0]);
    expect(reads[2]).toBe(reads[0]);
    expect(Object.isFrozen(reads[0]) && Object.isFrozen(reads[0].lots) && Object.isFrozen(reads[0].bottles)).toBe(true);
  });

  it("keeps a failed read for the rest of the turn instead of reading the venue again", async () => {
    vi.mocked(readPhysicalStock).mockRejectedValueOnce(new Error("physical_stock_inconsistent")).mockResolvedValue(empty);
    const ports = createAgentToolPorts(client, now);
    await expect(ports.stock.readStock(scope)).rejects.toThrow("physical_stock_inconsistent");
    await expect(ports.stock.readStock(scope)).rejects.toThrow("physical_stock_inconsistent");
    expect(vi.mocked(readPhysicalStock)).toHaveBeenCalledTimes(1);
  });

  it("reads again for another venue, another actor, or the next request's ports", async () => {
    vi.mocked(readPhysicalStock).mockResolvedValue(empty);
    const ports = createAgentToolPorts(client, now);
    await ports.stock.readStock(scope);
    await ports.stock.readStock({ ...scope, venueId: id(3) });
    await ports.stock.readStock({ ...scope, actorId: id(12) });
    await createAgentToolPorts(client, now).stock.readStock(scope);
    expect(vi.mocked(readPhysicalStock)).toHaveBeenCalledTimes(4);
  });
});
