import { describe, expect, it } from "vitest";

import { countProposalView } from "../proposal-view.test-helper";
import type { CountProposalView } from "../proposal";
import { countDifference, countItemCode, countedThings } from "./count-words";
import { endedText } from "./propose-count-step";

const [bottle, sealed] = (countProposalView() as CountProposalView).items;

describe("count wording", () => {
  it("never calls a sealed entry a wine or a bottle", () => {
    const things = (bottleCount: number, sealedCount: number) => countedThings({ bottleCount, sealedCount, itemCount: bottleCount + sealedCount, venueName: null, undoRestoresWithNewBottles: false });
    expect(things(1, 1)).toBe("1 open bottle and sealed stock");
    expect(things(2, 3)).toBe("2 open bottles and sealed stock (3 entries)");
    expect(things(0, 1)).toBe("sealed stock");
  });

  it("adds a code only to items that would read the same", () => {
    if (bottle.kind !== "bottle") throw new Error("fixture order changed");
    const twin = { ...bottle, bottleId: "20000000-0000-4000-8000-0000000abcde" };
    expect(countItemCode(bottle, [bottle, sealed])).toBeNull();
    expect(countItemCode(twin, [bottle, twin, sealed])).toBe("0abcde");
    expect(countItemCode(bottle, [bottle, twin, sealed])).toBe(bottle.bottleId.slice(-6));
    expect(countItemCode(sealed, [bottle, twin, sealed])).toBeNull();
  });

  it("gives a difference its direction", () => {
    if (bottle.kind !== "bottle" || sealed.kind !== "sealed") throw new Error("fixture order changed");
    expect(countDifference({ ...bottle, expectedRemainingMl: 1500, countedRemainingMl: 300 })).toBe("1,200 ml less");
    expect(countDifference({ ...sealed, expectedPackages: 3, countedPackages: 4 })).toBe("1 more");
    expect(countDifference({ ...sealed, expectedPackages: 3, countedPackages: 3 })).toBe("no difference");
  });

  it("blames stock for an outdated count, and the wine or draft for an outdated delivery", () => {
    expect(endedText("stale")).toContain("Stock or counts changed before it was confirmed");
    expect(endedText("stale", "The wine or its draft")).toContain("The wine or its draft changed before it was confirmed");
  });
});
