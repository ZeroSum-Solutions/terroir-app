import { describe, expect, it } from "vitest";
import { correctorWords, countNotice, countOutcomeWords, type ReceiptCorrection } from "./receipt-corrections";

const note = { self: false, role: "manager", email: null, replacedBy: null, countedPackages: null, countKept: false } as ReceiptCorrection;

describe("words about a correction", () => {
  it("names a person by you, then their email, then their role", () => {
    expect(correctorWords({ ...note, self: true, email: "a@example.test" })).toBe("you");
    expect(correctorWords({ ...note, email: "a@example.test" })).toBe("a@example.test");
    expect(correctorWords(note)).toBe("a manager"); expect(correctorWords({ ...note, role: "custom" })).toBe("a team member");
  });
  it("says nothing about a count nobody made, and tells a count of zero from none", () => {
    expect(countOutcomeWords(note)).toBeNull(); expect(countOutcomeWords({ ...note, countedPackages: 0 })).toContain("counted at 0 packages");
  });
  it("tells apart the same wine, another wine, no wine chosen yet, and taking back", () => {
    expect(countNotice("replace", true)).toMatch(/stays at the number that was counted/); expect(countNotice("replace", false)).toMatch(/Count the right wine/);
    expect(countNotice("replace", null)).toMatch(/same wine and size/); expect(countNotice("reverse", null)).toMatch(/none of it stays in stock/);
  });
});
