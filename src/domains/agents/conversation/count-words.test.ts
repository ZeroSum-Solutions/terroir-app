import { describe, expect, it } from "vitest";

import { countProposalView } from "../proposal-view.test-helper";
import type { CountProposalView } from "../proposal";
import { countDifference, countItemTag, countedThings } from "./count-words";
import { endedText } from "./propose-count-step";

const [bottle, sealed] = (countProposalView() as CountProposalView).items;

describe("count wording", () => {
  it("never calls a sealed entry a wine or a bottle", () => {
    const things = (bottleCount: number, sealedCount: number) => countedThings({ bottleCount, sealedCount, itemCount: bottleCount + sealedCount, venueName: null, undoRestoresWithNewBottles: false });
    expect(things(1, 1)).toBe("1 open bottle and sealed stock");
    expect(things(2, 3)).toBe("2 open bottles and sealed stock (3 entries)");
    expect(things(0, 1)).toBe("sealed stock");
  });

  it("always says which bottle or delivery was counted", () => {
    if (bottle.kind !== "bottle" || sealed.kind !== "sealed") throw new Error("fixture order changed");
    expect(countItemTag({ ...bottle, bottleId: "20000000-0000-4000-8000-0000000abcde", capturedCapacityMl: 1500 })).toBe("open bottle 0abcde, holds 1,500 ml");
    expect(countItemTag({ ...sealed, lotId: "20000000-0000-4000-8000-0000000def45" })).toBe("sealed, delivery 0def45");
  });

  it("gives a difference its direction", () => {
    if (bottle.kind !== "bottle" || sealed.kind !== "sealed") throw new Error("fixture order changed");
    expect(countDifference({ ...bottle, expectedRemainingMl: 1500, countedRemainingMl: 300 })).toBe("1,200 ml less");
    expect(countDifference({ ...sealed, expectedPackages: 3, countedPackages: 4 })).toBe("1 more");
    expect(countDifference({ ...sealed, expectedPackages: 3, countedPackages: 3 })).toBe("no difference");
  });

  it("blames stock for an outdated count, and the wine or draft for an outdated delivery", () => {
    expect(endedText("stale")).toContain("Stock changed before it was confirmed");
    expect(endedText("stale", "The wine or its draft")).toContain("The wine or its draft changed before it was confirmed");
  });
});
