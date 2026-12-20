import { describe, expect, it } from "vitest";

import { assembleBottles, lotSlots, materializedByLot, representativeCopies, type SummaryBottle } from "./summary-assembly";

const b = (bottleId: string, status: SummaryBottle["status"], lotId = "l1", locationId = "p1"): SummaryBottle => ({ bottleId, lotId, locationId, status });
const lots = [{ lotId: "l1", locationId: "p1", packageCount: 3 }, { lotId: "l2", locationId: "p1", packageCount: 0 }];

describe("summary assembly", () => {
  it("keys lots by place and refuses a second balance for one lot at one place", () => {
    expect(lotSlots(lots)).toEqual(new Map([["l1@p1", 3], ["l2@p1", 0]]));
    expect(() => lotSlots([...lots, { lotId: "l1", locationId: "p1", packageCount: 1 }])).toThrow("stock_cursor_invalid");
  });

  it("counts tracked bottles per lot from open bottles and group sizes", () => {
    const counts = materializedByLot([b("a", "open"), b("b", "open", "l2")],
      [{ bottles: 4, representative: b("c", "sealed") }, { bottles: 2, representative: b("d", "closed", "l2") }]);
    expect(counts).toEqual(new Map([["l1", 5], ["l2", 3]]));
  });

  it("keeps one representative for a closed group, or a sealed group within its lot's balance", () => {
    const slots = lotSlots(lots);
    expect(representativeCopies({ bottles: 9, representative: b("c", "closed") }, slots)).toBe(1);
    expect(representativeCopies({ bottles: 3, representative: b("c", "sealed") }, slots)).toBe(1);
    expect(representativeCopies({ bottles: 1, representative: b("c", "sealed", "l9") }, slots)).toBe(1);
  });

  it("gives a sealed group larger than its lot's balance one copy more than the balance", () => {
    const slots = lotSlots(lots);
    expect(representativeCopies({ bottles: 4, representative: b("c", "sealed") }, slots)).toBe(4);
    expect(representativeCopies({ bottles: 7, representative: b("c", "sealed") }, slots)).toBe(4);
    expect(representativeCopies({ bottles: 1, representative: b("c", "sealed", "l2") }, slots)).toBe(1);
    expect(representativeCopies({ bottles: 5, representative: b("c", "sealed", "l2") }, slots)).toBe(1);
  });

  it("refuses an empty group and an open group", () => {
    const slots = lotSlots(lots);
    expect(() => representativeCopies({ bottles: 0, representative: b("c", "sealed") }, slots)).toThrow("stock_cursor_invalid");
    expect(() => representativeCopies({ bottles: 2, representative: b("c", "open") }, slots)).toThrow("stock_cursor_invalid");
  });

  it("orders open bottles and representatives by bottle id, copies together", () => {
    const sealed = b("m", "sealed");
    const bottles = assembleBottles(lots, [b("z", "open"), b("a", "open")],
      [{ bottles: 5, representative: sealed }, { bottles: 1, representative: b("k", "closed") }]);
    expect(bottles.map((row) => row.bottleId)).toEqual(["a", "k", "m", "m", "m", "m", "z"]);
    expect(bottles[2]).toBe(sealed);
  });

  it("refuses a bottle row that is not open where only open bottles belong", () => {
    expect(() => assembleBottles(lots, [b("a", "sealed")], [])).toThrow("stock_cursor_invalid");
  });
});
