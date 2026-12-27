import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ToolScope } from "@/domains/agents/tools";
import { LossesReadError, readPilotLosses } from "@/adapters/pilot/losses-read";
import { OpenBottleAgeError, readBottleOpenings } from "@/adapters/pilot/open-bottle-age";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readVenuePlaces } from "@/adapters/pilot/venue-places";
import { readVenueSettings, VenueSettingsRefusal } from "@/adapters/pilot/venue-settings/venue-settings";
import { readStockAccess } from "@/adapters/pilot/wine-advice-stock";
import { DiscoverAccessError } from "@/domains/pilot/advice/limits";
import { createAgentReadToolRegistry, createAgentToolPorts } from "./index";

vi.mock("@/adapters/pilot/losses-read", async (real) => ({ ...await real<object>(), readPilotLosses: vi.fn() }));
vi.mock("@/adapters/pilot/open-bottle-age", async (real) => ({ ...await real<object>(), readBottleOpenings: vi.fn() }));
vi.mock("@/adapters/pilot/venue-places", () => ({ readVenuePlaces: vi.fn() }));
vi.mock("@/adapters/pilot/venue-settings/venue-settings", async (real) => ({ ...await real<object>(), readVenueSettings: vi.fn() }));
vi.mock("@/adapters/pilot/wine-advice-stock", async (real) => ({ ...await real<object>(), readStockAccess: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope: ToolScope = { businessId: id(1), venueId: id(2), actorId: id(11), actorUserId: id(10) };
const custody = { actorId: id(11), tenantId: id(1), venueId: id(2) };
const NOW = new Date("2026-06-15T12:00:00.000Z");
const client = {} as ReceivingDb;
const stockIdentity = { wineId: id(101), packageId: id(201), producerName: "Producer 1", wineName: "Cuvee 1",
  vintageKind: "year" as const, vintageYear: 2020, volumeMl: 750, countryCode: null };

beforeEach(() => vi.resetAllMocks());

describe("ops read ports", () => {
  it("reads losses with the caller's own id and scope, and names quantities as volumeMl", async () => {
    vi.mocked(readPilotLosses).mockResolvedValue({
      version: 1, actorUserId: id(10), scope: custody, from: "2026-06-01T00:00:00.000Z", to: "2026-06-15T12:00:00.000Z",
      entryCount: 1, truncated: false,
      totals: [{ kind: "write_off", reason: "corked", entries: 1, wholeBottles: 1, amountMl: 750 }],
      entries: [{ kind: "write_off", reason: "corked", eventId: id(300), bottleId: id(501), note: "typed", occurredAt: "2026-06-10T10:00:00.000Z",
        amountMl: 750, wholeBottle: true, identity: stockIdentity }],
    } as never);
    const range = { from: "2026-06-01T00:00:00.000Z", to: "2026-06-15T12:00:00.000Z", limit: 50 };
    const snapshot = await createAgentToolPorts(client, () => NOW).losses!.readLosses(scope, range);
    expect(readPilotLosses).toHaveBeenCalledWith(client, id(10), custody, range);
    expect(snapshot).toMatchObject({ businessId: id(1), venueId: id(2), entryCount: 1, observedAt: NOW.toISOString(),
      totals: [{ kind: "write_off", reason: "corked", volumeMl: 750 }],
      entries: [{ eventId: id(300), volumeMl: 750, note: "typed", businessId: id(1), venueId: id(2), identity: { wineName: "Cuvee 1" } }] });
    expect(JSON.stringify(snapshot)).not.toMatch(/amount/i);
  });

  it("passes a failed losses read up, so the registry reports it as unavailable", async () => {
    vi.mocked(readPilotLosses).mockRejectedValue(new LossesReadError("LOSSES_UNAVAILABLE"));
    const registry = createAgentReadToolRegistry(client, () => NOW);
    const context = {
      version: 1, actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: ["can_view_catalog"], grantRevision: "g1" },
      place: { businessId: id(1), venueId: id(2), timezone: "UTC" }, screen: { route: "/pilot/stock" },
      conversation: { id: "c1", turn: 1 }, limits: { maxToolCalls: 8, maxRows: 50, canSeeCost: false }, policyRevision: "p1",
    } as never;
    expect(registry.list(context).map((tool) => tool.name)).toEqual(expect.arrayContaining(["losses_summary", "open_bottle_age", "venue_overview", "venue_places", "venue_settings"]));
    await expect(registry.run(context, "losses_summary", {})).rejects.toMatchObject({ code: "unavailable" });
  });

  it("passes a reader's own no up as a refusal, and anything else as it came", async () => {
    const ports = createAgentToolPorts(client, () => NOW);
    const range = { from: "2026-06-01T00:00:00.000Z", to: "2026-06-15T12:00:00.000Z", limit: 50 };
    vi.mocked(readPilotLosses).mockRejectedValue(new LossesReadError("LOSSES_DENIED"));
    await expect(ports.losses!.readLosses(scope, range)).rejects.toMatchObject({ code: "forbidden" });
    vi.mocked(readVenuePlaces).mockRejectedValue(new Error("venue_places_denied"));
    await expect(ports.places!.readPlaces(scope)).rejects.toMatchObject({ code: "forbidden" });
    vi.mocked(readVenueSettings).mockRejectedValue(new VenueSettingsRefusal("VENUE_SETTINGS_DENIED"));
    await expect(ports.settings!.readSettings(scope)).rejects.toMatchObject({ code: "forbidden" });
    vi.mocked(readBottleOpenings).mockRejectedValue(new OpenBottleAgeError("open_age_scope_mismatch"));
    await expect(ports.openings!.readOpenings(scope, [id(501)])).rejects.toMatchObject({ code: "scope_mismatch" });
    vi.mocked(readVenuePlaces).mockRejectedValue(new Error("venue_places_unavailable"));
    await expect(ports.places!.readPlaces(scope)).rejects.toThrow("venue_places_unavailable");
  });

  it("refuses when access ended, was away for a while, or can't be read", async () => {
    const read = vi.mocked(readStockAccess);
    const confirm = async () => {
      const ports = createAgentToolPorts(client, () => NOW);
      await ports.stock.readStock(scope).catch(() => undefined);
      return ports.stock.confirmAccess(scope);
    };
    read.mockReset().mockResolvedValue("g1");
    await expect(confirm()).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledWith(client, { actorUserId: id(10), actorId: id(11), tenantId: id(1), venueId: id(2) });
    read.mockReset().mockResolvedValueOnce("g1").mockRejectedValueOnce(new DiscoverAccessError());
    await expect(confirm()).rejects.toMatchObject({ code: "forbidden" });
    read.mockReset().mockRejectedValueOnce(new DiscoverAccessError()).mockResolvedValueOnce("g2");
    await expect(confirm()).rejects.toMatchObject({ code: "forbidden" });
    read.mockReset().mockResolvedValueOnce("g1").mockResolvedValueOnce("g2");
    await expect(confirm()).rejects.toMatchObject({ code: "stock_changed" });
    read.mockReset().mockResolvedValueOnce("g1").mockRejectedValueOnce(new Error("advice_read_unavailable"));
    await expect(confirm()).rejects.toThrow("advice_read_unavailable");
  });

  it("asks for no stock until the first access check has answered", async () => {
    const asked = vi.fn(() => { throw new Error("asked for stock"); });
    let settle = (_grants: string) => {};
    vi.mocked(readStockAccess).mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
    const reading = createAgentToolPorts({ from: asked, rpc: asked } as unknown as ReceivingDb, () => NOW).stock.readStock(scope);
    const failed = expect(reading).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readStockAccess).toHaveBeenCalledTimes(1);
    expect(asked).not.toHaveBeenCalled();
    settle("g1");
    await failed;
    expect(asked).toHaveBeenCalled();
  });

  it("reads opening times for the asked bottles in the caller's scope", async () => {
    vi.mocked(readBottleOpenings).mockResolvedValue([{ bottleId: id(501), openedAt: "2026-06-10T10:00:00.000Z" }, { bottleId: id(502), openedAt: null }]);
    const read = await createAgentToolPorts(client, () => NOW).openings!.readOpenings(scope, [id(501), id(502)]);
    expect(readBottleOpenings).toHaveBeenCalledWith(client, custody, [id(501), id(502)]);
    expect(read.rows).toEqual([
      { businessId: id(1), venueId: id(2), bottleId: id(501), openedAt: "2026-06-10T10:00:00.000Z" },
      { businessId: id(1), venueId: id(2), bottleId: id(502), openedAt: null },
    ]);
  });

  it("reads places for the signed-in person and keeps the hierarchy links", async () => {
    vi.mocked(readVenuePlaces).mockResolvedValue({
      actorUserId: id(10), scope: custody, permissions: { managePlaces: false, placeSealed: false },
      places: [{ placeId: id(400), parentId: null, kind: "venue", name: "Main", active: true },
        { placeId: id(401), parentId: id(400), kind: "room", name: "Cellar", active: true }],
    });
    const read = await createAgentToolPorts(client, () => NOW).places!.readPlaces(scope);
    expect(readVenuePlaces).toHaveBeenCalledWith(client, id(10), custody);
    expect(read.permissions).toEqual({ managePlaces: false, placeSealed: false });
    expect(read.rows).toEqual([
      { businessId: id(1), venueId: id(2), placeId: id(400), parentId: null, kind: "venue", name: "Main", active: true },
      { businessId: id(1), venueId: id(2), placeId: id(401), parentId: id(400), kind: "room", name: "Cellar", active: true },
    ]);
  });

  it("reads settings without the currency", async () => {
    vi.mocked(readVenueSettings).mockResolvedValue({ version: 1, businessId: id(1), venueId: id(2), settingsVersion: 2, timeZone: "Europe/Paris",
      dayStartHour: 4, currency: "EUR", updatedAt: "2026-06-01T08:00:00.000000Z", canEdit: true, recordedCurrencies: ["EUR"] });
    const read = await createAgentToolPorts(client, () => NOW).settings!.readSettings(scope);
    expect(readVenueSettings).toHaveBeenCalledWith(client, { businessId: id(1), venueId: id(2) });
    expect(read.row).toEqual({ businessId: id(1), venueId: id(2), settingsVersion: 2, timeZone: "Europe/Paris", dayStartHour: 4,
      updatedAt: "2026-06-01T08:00:00.000000Z", canEdit: true });
    expect(JSON.stringify(read)).not.toMatch(/EUR|currenc/);
  });
});
