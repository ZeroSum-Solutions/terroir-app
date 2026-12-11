import { describe, expect, it } from "vitest";
import { countTails } from "./count-observation-fields";

describe("countTails", () => {
  const a = "00000000-0000-0000-0000-000000000100", b = "00000000-0000-0000-0000-000100000100";
  it("keeps 8-character tails when names differ or tails are unique", () => {
    expect([...countTails([{ key: "a", name: "W|P", parts: [a] }, { key: "b", name: "W|Q", parts: [b] }]).values()]).toEqual(["…00000100", "…00000100"]);
  });
  it("lengthens only the colliding group until every tail is unique, independent of order", () => {
    const rows = [{ key: "a", name: "W|P", parts: [a] }, { key: "b", name: "W|P", parts: [b] }, { key: "c", name: "X|P", parts: [a] }];
    const one = countTails(rows), two = countTails([...rows].reverse());
    expect(one.get("a")).not.toBe(one.get("b")); expect(one.get("a")!.length).toBeGreaterThan(9); expect(one.get("c")).toBe("…00000100");
    for (const key of ["a", "b", "c"]) expect(two.get(key)).toBe(one.get(key));
  });
  it("handles lot and location pairs that collide only as a pair", () => {
    const tails = countTails([{ key: "x", name: "W|P", parts: [a, a] }, { key: "y", name: "W|P", parts: [a, b] }]);
    expect(tails.get("x")).not.toBe(tails.get("y"));
  });
});
