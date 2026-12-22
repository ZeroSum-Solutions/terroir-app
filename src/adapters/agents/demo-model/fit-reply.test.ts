import { describe, expect, it } from "vitest";
import { fitReply } from "./fit-reply";

describe("fitReply", () => {
  it("cuts the answer and keeps the notes that say what is missing", () => {
    const reply = fitReply("a".repeat(50), ["1 more difference isn’t shown."], 45);
    expect(reply).toHaveLength(45);
    expect(reply).toMatch(/^a+…\n\n1 more difference isn’t shown\.$/);
  });
  it("never leaves half of a two-part character", () => {
    expect(fitReply("abc🍷def", [], 5)).toBe("abc…");
    expect(fitReply("abc🍷def", [], 6)).toBe("abc🍷…");
  });
});
