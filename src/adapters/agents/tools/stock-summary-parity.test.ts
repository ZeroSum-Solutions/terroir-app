// Differential parity: the agent stock tools give identical answers whether the
// stock port reads the bounded database summary (migration 0174) or the full
// bottle list. Both clients answer from one synthetic venue; only the read path
// differs (the full-read client reports the summary function missing, so the
// port falls back). Compared: stock_on_hand for the whole venue, every wine and
// every package at several row caps, the wine description, and the count
// proposal for every open bottle, every lot at a place and a sealed bottle,
// refusals included. One accepted difference has its own test: with finished
// bottles at more places than the unseen count may exclude, only the summary
// path says it can't count unseen bottles.
import { describe, expect, it, vi } from "vitest";

import { BUSINESS, context, fakePorts, VENUE } from "@/domains/agents/tools/fixtures.test-helper";
import { countProposalTool, createReadToolRegistry, ToolRefusal } from "@/domains/agents/tools";
import { generateVenue, packages, venueClient, venueFromSnapshot, type Venue } from "@/adapters/pilot/stock-query/stock-venue.test-helper";
import { MANY_PLACES, WORLD } from "@/test/agent-evals/turn-fixtures";
import { createStockReadPort } from "./stock-ports";

const NOW = new Date("2026-06-15T12:00:00.000Z");
const now = () => NOW;
const COUNTER = ["can_count", "can_view_catalog"];

async function outcome(run: () => Promise<unknown>) {
  try {
    return { ok: await run() };
  } catch (error) {
    return { refused: error instanceof ToolRefusal ? error.code : (error as Error).message };
  }
}

/**
 * Every answer the stock tools give over one client. By default each call gets a
 * fresh port, as a fresh turn would have. With `oneTurn` every call shares one
 * port, which reads the venue once and keeps the snapshot for the turn: the same
 * answers are compared, without reading a large venue again for each of them.
 */
async function answers(venue: Venue, summary: "missing" | "present", oneTurn: boolean) {
  const { client, rpcCalls } = venueClient(venue, { summary });
  const turnPort = createStockReadPort(client, now);
  const port = () => (oneTurn ? turnPort : createStockReadPort(client, now));
  const registry = () => createReadToolRegistry({ ...fakePorts({}).ports, stock: port(), now });
  const wines = [...new Set(venue.lots.map((lot) => lot.identity.wine_id))].sort();
  const packageIds = [...new Set(venue.lots.map((lot) => lot.identity.package_id))].sort();
  const inputs = [{}, ...wines.map((wineId) => ({ wineId })), ...packageIds.map((packageId) => ({ packageId }))];
  const out: Record<string, unknown> = {};
  for (const maxRows of [50, 3, 1]) {
    for (const input of inputs) {
      out[`stock ${maxRows} ${JSON.stringify(input)}`] = await outcome(() => registry().run(context({ maxRows }), "stock_on_hand", input));
    }
  }
  for (const wineId of wines) {
    out[`describe ${wineId}`] = await outcome(() => registry().run(context({ entity: { kind: "wine", id: wineId } }), "screen_describe_entity", {}));
  }
  const writer = { propose: vi.fn(async (_scope: unknown, request: { items: unknown[] }) => ({ ok: true as const,
    proposal: { proposalId: BUSINESS, status: "pending" as const, itemCount: request.items.length, undoRestoresWithNewBottles: false } })) };
  const propose = (items: unknown[]) => outcome(() => countProposalTool({ stock: port(), writer, identity: async () => ({ proposalId: BUSINESS, operationKey: VENUE }) })
    .run(context({ capabilities: COUNTER }), { items } as never));
  for (const bottle of venue.bottles) {
    out[`count ${bottle.id}`] = await propose([{ kind: "bottle", bottleId: bottle.id, countedRemainingMl: 0 }]);
  }
  for (const balance of venue.balances) {
    out[`count ${balance.lotId}@${balance.placeId}`] = await propose([{ kind: "sealed", lotId: balance.lotId, locationId: balance.placeId, countedPackages: 1 }]);
  }
  return { out, summaryCalls: rpcCalls.length, proposed: writer.propose.mock.calls };
}

async function expectParity(venue: Venue, { oneTurn = false } = {}) {
  const viaSummary = await answers(venue, "present", oneTurn);
  const viaFull = await answers(venue, "missing", oneTurn);
  expect(viaSummary.out).toEqual(viaFull.out);
  expect(viaSummary.proposed).toEqual(viaFull.proposed);
  expect(viaSummary.summaryCalls).toBeGreaterThan(0);
  // Two refusals are equal too, so none may be about the caller's access: only stock that doesn't add up is refused.
  expect(JSON.stringify(viaSummary.out)).not.toMatch(/"refused":"(forbidden|unavailable|advice_read_unavailable)"/);
  return viaSummary.out;
}

const refusals = (out: Record<string, unknown>) => Object.values(out).filter((value) => "refused" in (value as object)).length;

describe("agent stock answers: the database summary against the full read", () => {
  it("the eval world: the same answers", async () => {
    await expectParity(venueFromSnapshot(WORLD.stock!, BUSINESS, VENUE));
  });

  it("the eval world with closed bottles at more places than the unseen count may exclude: only the summary says it can't count", async () => {
    const venue = venueFromSnapshot(MANY_PLACES.stock!, BUSINESS, VENUE);
    const viaSummary = await answers(venue, "present", false), viaFull = await answers(venue, "missing", false);
    // The full read lists live bottles only, so a place holding nothing but finished ones no longer
    // lengthens the exclusion list, and the count of unseen live bottles can be made.
    const unable = Object.keys(viaSummary.out).filter((key) => JSON.stringify(viaSummary.out[key]).includes('"uncountedBottles":{"count":null}'));
    expect(unable.length).toBeGreaterThan(0);
    for (const key of unable) expect(JSON.stringify(viaFull.out[key])).not.toContain("uncountedBottles");
    for (const key of Object.keys(viaSummary.out)) if (!unable.includes(key)) expect(viaSummary.out[key]).toEqual(viaFull.out[key]);
    expect(viaSummary.proposed).toEqual(viaFull.proposed);
  });

  it("the eval world with one place switched off: the same answers, and the place is gone from both", async () => {
    const venue = venueFromSnapshot(WORLD.stock!, BUSINESS, VENUE);
    venue.places[0].active = false;
    const out = await expectParity(venue);
    expect(JSON.stringify(out)).not.toContain(`"locationId":"${venue.places[0].id}"`);
  });

  it("generated venues: several places, one switched off, retired bottles, sealed balances, one wine in two sizes", async () => {
    let answered = 0;
    for (let seed = 1; seed <= 24; seed++) {
      const venue = generateVenue(seed);
      expect(new Set(venue.lots.map((lot) => lot.identity.wine_id)).size).toBe(3);
      expect(new Set(packages().map((identity) => identity.package_id)).size).toBe(4);
      const out = await expectParity(venue);
      answered += Object.keys(out).length - refusals(out);
    }
    expect(answered).toBeGreaterThan(100);
  });

  it("generated venues that drifted between reads: the tools refuse in exactly the same places", async () => {
    let refused = 0;
    for (let seed = 101; seed <= 124; seed++) refused += refusals(await expectParity(generateVenue(seed, { drift: true })));
    expect(refused).toBeGreaterThan(0);
  });

  it("a venue of one place and many lots: the same answers across several summary pages", async () => {
    const venue = generateVenue(7, { places: 2, inactivePlace: false, lotsPerPackage: 40 });
    const { client, rpcCalls } = venueClient(venue, { summary: "present" });
    await createStockReadPort(client, now).readStock({ businessId: BUSINESS, venueId: VENUE, actorId: BUSINESS, actorUserId: VENUE });
    expect(rpcCalls.length).toBeGreaterThan(1);
    const out = await expectParity(venue, { oneTurn: true });
    expect(Object.keys(out).length).toBeGreaterThan(venue.bottles.length + venue.balances.length);
  });
});
