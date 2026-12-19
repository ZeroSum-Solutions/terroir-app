import { describe, expect, it } from "vitest";

import { MAX_NODES, jsonSnapshot } from "./json-value";

describe("round 6, item 1: every inspected key spends the node budget, hidden or not", () => {
  it("refuses a shared object with 500 hidden keys repeated 250 times, stopping at the budget", () => {
    let reads = 0;
    const hidden: Record<string, unknown> = {};
    for (let index = 0; index < 500; index += 1) Object.defineProperty(hidden, `h${index}`, { value: index, enumerable: false });
    const counted = new Proxy(hidden, { getOwnPropertyDescriptor(target, key) { reads += 1; return Reflect.getOwnPropertyDescriptor(target, key); } });
    expect(jsonSnapshot(Array.from({ length: 250 }, () => counted))).toBeNull();
    expect(reads).toBeLessThanOrEqual(MAX_NODES);
  });

  it("still skips hidden keys of a small object without copying them", () => {
    const value = Object.defineProperty({ shown: 1 }, "hidden", { value: 2, enumerable: false });
    expect(jsonSnapshot(value)?.value).toEqual({ shown: 1 });
  });
});
