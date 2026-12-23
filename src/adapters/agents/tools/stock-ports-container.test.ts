import { describe, expect, it } from "vitest";

import { venueClient, venueFromSnapshot } from "@/adapters/pilot/stock-query/stock-venue.test-helper";
import { bottle, BUSINESS, fakePorts, identity, lot, VENUE } from "@/domains/agents/tools/fixtures.test-helper";
import { createStockReadPort } from "./stock-ports";

/** Three deliveries: cans never set up, bottles with one tracked, and none left of a third. */
function venue(kind: string) {
  const held = venueFromSnapshot({ lots: [lot(1, 1, 6, identity(1)), lot(2, 1, 5, identity(2)), lot(3, 1, 0, identity(3))], bottles: [bottle(1, 2, 1, "sealed", 750, identity(2))] }, BUSINESS, VENUE);
  Object.assign(held.lots[0].identity, { package_kind: kind });
  Object.assign(held.lots[1].identity, { package_kind: "bottle" });
  return held;
}

describe.each(["present", "missing"] as const)("the stock read, with its summary %s", (summary) => {
  const read = async (kind: string) => (await createStockReadPort(venueClient(venue(kind), { summary }).client, () => new Date("2026-06-15T12:00:00.000Z"))
    .readStock({ businessId: BUSINESS, venueId: VENUE } as Parameters<ReturnType<typeof fakePorts>["ports"]["stock"]["readStock"]>[0])).lots;

  it.each(["can", "keg", "bag_in_box"])("keeps a %s apart from a bottle", async (kind) => {
    expect((await read(kind)).map((row) => row.identity.packageKind)).toEqual([kind, undefined, undefined]);
  });
  it("still reads stock whose container it doesn’t know", async () => {
    expect((await read("amphora")).map((row) => row.identity.packageKind)).toEqual([undefined, undefined, undefined]);
  });
  it("marks only stock that was received and never set up", async () => {
    expect((await read("can")).map((row) => row.needsSetup)).toEqual([true, undefined, undefined]);
  });
});
