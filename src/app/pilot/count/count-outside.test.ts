import { describe, expect, it } from "vitest";
import { countLotTargetKey } from "@/domains/custody/count-form";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";
import { stockFacts, type CountGroupLine, type StockFacts } from "./count-groups";
import { outsideSinceSent, resendWarning, sentCountStanding } from "./count-outside";

const LOT = id(30), RACK = id(31), OTHER = id(32);
type Sent = Extract<PhysicalRequest, { action: "count" }>;
const sent = (sealed: [lotId: string, expected: number, target: number][], openMl?: number): Sent => physicalRequestSchema.parse({ version: 1, actorUserId: id(90), scope, operationKey: id(47), action: "count",
  command: { version: 2, kind: "physical_count", ...scope, operationKey: id(47), sessionId: id(45),
    entries: openMl === undefined ? [] : [{ bottleId: bottle.bottleId, lotId: bottle.lotId, wineId: bottle.wineId, capturedCapacityMl: bottle.capturedCapacityMl, expectedVersion: bottle.stateVersion, expectedRemainingMl: bottle.remainingMl, expectedStatus: "open", targetRemainingMl: openMl, note: null }],
    sealedEntries: sealed.map(([lotId, expectedPackages, targetPackages]) => ({ lotId, custodyLocationId: RACK, expectedPostingVersion: 5, expectedPackages, targetPackages, note: null })) } }) as Sent;
const stock = (versions: Record<string, number>): StockFacts => ({ ...stockFacts({ bottles: [], lots: [] }),
  versions: new Map(Object.entries(versions).map(([key, version]) => [key === bottle.bottleId ? key : countLotTargetKey({ lotId: key, custodyLocationId: RACK }), version])) });

describe("what stock says about a sent count without an answer", () => {
  it("is moved as soon as one version is another than the count expects, even back at the same number", () => {
    expect(sentCountStanding(sent([[LOT, 4, 3], [OTHER, 2, 2]]), stock({ [LOT]: 7, [OTHER]: 5 }))).toBe("moved");
    expect(sentCountStanding(sent([[LOT, 4, 4]], 100), stock({ [LOT]: 5, [bottle.bottleId]: bottle.stateVersion + 1 }))).toBe("moved");
  });
  it("is untouched only when recording it would have moved something that didn't move", () => {
    expect(sentCountStanding(sent([[LOT, 4, 3]]), stock({ [LOT]: 5 }))).toBe("untouched");
    // An open bottle gets a new version with every count, also at the same ml.
    expect(sentCountStanding(sent([[LOT, 4, 4]], bottle.remainingMl), stock({ [LOT]: 5, [bottle.bottleId]: bottle.stateVersion }))).toBe("untouched");
  });
  it("proves nothing when every sealed number was as expected, or something counted isn't in the read", () => {
    expect(sentCountStanding(sent([[LOT, 4, 4]]), stock({ [LOT]: 5 }))).toBe("unknown");
    expect(sentCountStanding(sent([[LOT, 4, 3], [OTHER, 2, 1]]), stock({ [LOT]: 5 }))).toBe("unknown");
  });
});

describe("before a sent count goes out again", () => {
  const line = { key: `lot:${LOT}`, kind: "lot", wine: "Wine", location: "Rack", members: [{ key: `lot:${LOT}` }], outside: { packages: 1, deliveries: 1 }, outsideWas: 2 } as unknown as CountGroupLine;
  it("never offers to send unread stock's count, and never says a count is recorded", () => {
    expect(resendWarning(sent([[LOT, 4, 3]]), null, null)?.about).toBeNull();
    for (const version of [5, 9]) expect(resendWarning(sent([[LOT, 4, 3]]), stock({ [LOT]: version }), [line])?.message ?? "").not.toMatch(/(is|was|has been) recorded/);
  });
  it("lets it go at once when nothing outside changed or it can't be applied any more", () => {
    expect(resendWarning(sent([[LOT, 4, 3]]), stock({ [LOT]: 5 }), [])).toBeNull();
    expect(resendWarning(sent([[LOT, 4, 3]]), stock({ [LOT]: 6 }), [line])).toBeNull();
    expect(resendWarning(sent([[LOT, 4, 3]]), stock({ [LOT]: 6 }), null)).toBeNull();
  });
  it("asks when the numbers are gone from this device, because nothing says what they were entered against", () => {
    expect(resendWarning(sent([[LOT, 4, 3]]), stock({ [LOT]: 5 }), null)?.message).toContain("can’t tell whether bottles outside this count changed");
  });
});

describe("whether the bottles outside a sent count changed", () => {
  const lines = [{ key: `lot:${LOT}`, kind: "lot", members: [{ key: `lot:${LOT}`, id: LOT }, { key: `lot:${OTHER}`, id: OTHER }], outsideWas: null }] as unknown as CountGroupLine[];
  const lots = new Map([LOT, OTHER].map(lotId => [lotId, { packageId: id(16), receivedAt: undefined }])), seen = { [`lot:${LOT}`]: 0, [`lot:${OTHER}`]: 0 };
  it("is known only with a saved amount for every delivery, and with every delivery still in stock", () => {
    expect(outsideSinceSent(lines, { lots }, seen)).toEqual([]); expect(outsideSinceSent(lines, { lots }, {})).toBeNull();
    expect(outsideSinceSent(lines, { lots }, { [`lot:${LOT}`]: 0 })).toBeNull(); expect(outsideSinceSent(lines, { lots: new Map([[LOT, lots.get(LOT)!]]) }, seen)).toBeNull();
  });
});
