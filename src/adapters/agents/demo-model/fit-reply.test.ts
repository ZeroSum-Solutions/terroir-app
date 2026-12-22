import { describe, expect, it } from "vitest";
import { fitReply, replyLength } from "./fit-reply";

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
  it("measures a reply without charging for notes it doesn’t have", () => {
    for (const notes of [[], ["One note."], ["One note.", "Two."]]) expect(replyLength("answer", notes)).toBe(fitReply("answer", notes, 1_000).length);
  });
});
