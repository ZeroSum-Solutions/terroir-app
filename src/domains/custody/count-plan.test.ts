import { describe, expect, it } from "vitest";
import { countSelectorKeys } from "./count-selector";
import { countPlanSchema, createCountPlan } from "./count-plan";
import { bottle, id, scope } from "./fixtures.test-helper";
import type { StockIdentity, StockWorkspace } from "./stock-read";

const PLACES = ["Rack 10", "Rack 2", "Cellar", "bar", "Fridge"];
const WALK = ["bar", "Cellar", "Fridge", "Rack 2", "Rack 10"];
type Row = { lot: number; place: number; pack: number; identity?: Partial<StockIdentity> };
function stock(rows: Row[]): StockWorkspace {
  const located = rows.map(row => ({ lotId: id(row.lot), custodyLocationId: id(500 + row.place), locationLabel: PLACES[row.place],
    identity: { wineId: bottle.wineId, packageId: id(600 + row.pack), producerName: "Grower", wineName: "Wine", vintageKind: "year" as const, vintageYear: 2020, volumeMl: 750, ...row.identity } }));
  return { actorUserId: id(90), scope, context: { businessName: "Synthetic", venueName: "Synthetic" },
    bottles: [...new Map(located.map(row => [row.lotId, row])).values()].map((row, i) => ({ bottle: { ...bottle, bottleId: id(100000 + i), lotId: row.lotId, status: "sealed" as const, remainingMl: 750, stateVersion: 0 },
      custodyLocationId: row.custodyLocationId, locationLabel: row.locationLabel, identity: row.identity })),
    lots: located.map(row => ({ ...row, tenantId: scope.tenantId, venueId: scope.venueId, packageCount: 2, packageVolumeMl: 750, materializedCount: 1 })) };
}
let next = 200000;
const plan = (data: StockWorkspace) => createCountPlan(data, () => id(next++), "2026-12-15T06:00:00Z");
const partKeys = (data: StockWorkspace) => plan(data).slices.map(slice => countSelectorKeys(slice.selector));

describe("createCountPlan order", () => {
  it("splits 250 lines over 5 places into parts that walk the places in order", () => {
    // Ids run against the walk, so an order by id could not pass.
    const rows = Array.from({ length: 250 }, (_, i) => ({ lot: 1000 + i, place: i % 5, pack: i }));
    const made = plan(stock(rows)), place = new Map(rows.map(row => [`lot:${id(row.lot)}:${id(500 + row.place)}`, PLACES[row.place]]));
    expect(made.slices.map(slice => countSelectorKeys(slice.selector).length)).toEqual([100, 100, 50]);
    expect(made.slices.map(slice => [...new Set(made.targets.filter(target => countSelectorKeys(slice.selector).includes(target.key)).map(target => place.get(target.key)))]))
      .toEqual([["bar", "Cellar"], ["Fridge", "Rack 2"], ["Rack 10"]]);
    const visited = made.targets.filter(target => target.disposition === "planned").map(target => place.get(target.key)!);
    expect(visited.filter((label, i) => label !== visited[i - 1])).toEqual(WALK);
    expect(partKeys(stock([...rows].reverse()))).toEqual(partKeys(stock(rows)));
  });
  it("orders a place by producer, wine, vintage and size", () => {
    const made = plan(stock([
      { lot: 1, place: 0, pack: 1, identity: { producerName: "B" } }, { lot: 2, place: 0, pack: 2, identity: { producerName: "A", wineName: "Z" } },
      { lot: 3, place: 0, pack: 3, identity: { producerName: "A", vintageYear: 2021 } }, { lot: 4, place: 0, pack: 4, identity: { producerName: "A", vintageYear: 2019 } }]));
    expect(made.targets.filter(target => target.disposition === "planned").map(target => target.lotId)).toEqual([4, 3, 2, 1].map(id));
  });
  it("keeps every lot of one package at one place in the same part when they fit in one", () => {
    const rows = [...Array.from({ length: 95 }, (_, i) => ({ lot: 1000 + i, place: 3, pack: i })),
      ...Array.from({ length: 12 }, (_, i) => ({ lot: 3000 + i, place: 2, pack: 300 })), ...Array.from({ length: 5 }, (_, i) => ({ lot: 4000 + i, place: 1, pack: 301 + i }))];
    const parts = partKeys(stock(rows));
    expect(parts.map(part => part.length)).toEqual([95, 17]);
    expect(rows.slice(95, 107).every(row => parts[1].includes(`lot:${id(row.lot)}:${id(502)}`))).toBe(true);
  });
  it("keeps one package together when a producer name was corrected between two deliveries", () => {
    const rows = [{ lot: 5000, place: 3, pack: 300, identity: { producerName: "Alpha" } }, { lot: 5001, place: 3, pack: 300, identity: { producerName: "Gamma" } },
      ...Array.from({ length: 99 }, (_, i) => ({ lot: 1000 + i, place: 3, pack: i, identity: { producerName: "Beta" } }))];
    const parts = partKeys(stock(rows)), both = rows.slice(0, 2).map(row => `lot:${id(row.lot)}:${id(503)}`);
    expect(parts.map(part => part.length)).toEqual([100, 1]);
    expect(both.every(key => parts[0].includes(key))).toBe(true);
    expect(partKeys(stock([...rows].reverse()))).toEqual(parts);
  });
  it("splits only a package with more lots at one place than one part holds", () => {
    const rows = [{ lot: 1, place: 3, pack: 1 }, ...Array.from({ length: 130 }, (_, i) => ({ lot: 1000 + i, place: 2, pack: 300 })), { lot: 2, place: 1, pack: 2 }];
    expect(partKeys(stock(rows)).map(part => part.length)).toEqual([1, 100, 31]);
  });
  it("still reads a plan saved in the earlier order, unchanged", () => {
    const made = plan(stock([{ lot: 9, place: 3, pack: 1 }, { lot: 1, place: 0, pack: 2 }]));
    const earlier = { ...made, targets: [...made.targets].sort((a, b) => a.key.localeCompare(b.key)) };
    expect(earlier.targets).not.toEqual(made.targets);
    expect(JSON.stringify(countPlanSchema.parse(JSON.parse(JSON.stringify(earlier))))).toBe(JSON.stringify(earlier));
  });
});

describe("a delivery with no bottles left", () => {
  const empty = (): StockWorkspace => { const data = stock([{ lot: 1, place: 0, pack: 1 }, { lot: 2, place: 0, pack: 1 }]);
    return { ...data, bottles: [], lots: data.lots.map(lot => ({ ...lot, packageCount: 0, materializedCount: 0 })) }; };
  const planned = (data: StockWorkspace, reversed: string[], countedToZero: string[]) =>
    createCountPlan(data, () => id(next++), "2026-12-15T06:00:00Z", { reversed: new Set(reversed), countedToZero: new Set(countedToZero) });
  const found = (made: ReturnType<typeof plan>) => Object.fromEntries(made.targets.map(target => [target.lotId, target.disposition]));

  it("can be counted again once it was counted to zero, and not when it was never set up", () => {
    const made = planned(empty(), [], [id(1)]);
    expect(found(made)).toEqual({ [id(1)]: "planned", [id(2)]: "unsupported" });
    expect(made.slices.map(slice => countSelectorKeys(slice.selector))).toEqual([[`lot:${id(1)}:${id(500)}`]]);
  });
  it("is left out when it was taken back or replaced, set up or not", () => {
    expect(found(planned(empty(), [id(2)], [id(1)]))).toEqual({ [id(1)]: "planned", [id(2)]: "excluded" });
    const drunk = empty(); drunk.lots[1].materializedCount = 2;
    expect(found(planned(drunk, [id(2)], []))[id(2)]).toBe("excluded");
  });
  it("stays in the count when a reversed delivery still shows bottles, so they can be counted down", () => {
    expect(found(planned(stock([{ lot: 1, place: 0, pack: 1 }]), [id(1)], []))[id(1)]).toBe("planned");
  });
  it("is treated as before when nothing is known about the deliveries", () => expect(found(plan(empty()))).toEqual({ [id(1)]: "unsupported", [id(2)]: "unsupported" }));
});
