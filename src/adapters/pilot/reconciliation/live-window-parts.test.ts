import { describe, expect, it } from "vitest";

import { COUNT_PARTS_MAX_SPAN_MICROS, groupCountParts } from "./live-window-parts";

const T = BigInt(1_000_000_000_000_000);
const part = (name: string, before: bigint, ...items: string[]) => ({ name, cutoffMicros: T - before, items: new Set(items) });
const quiet = () => false;
const names = (groups: { parts: { name: string }[]; endedBy: string | null }[]) =>
  groups.map((group) => [group.parts.map((p) => p.name).join("+"), group.endedBy]);

describe("groupCountParts", () => {
  it("joins two parts at exactly the longest span and not one microsecond beyond it", () => {
    const one = BigInt(1);
    expect(COUNT_PARTS_MAX_SPAN_MICROS).toBe(BigInt(6 * 3600 * 1_000_000));
    expect(names(groupCountParts([part("late", BigInt(0), "a"), part("early", COUNT_PARTS_MAX_SPAN_MICROS, "b")], quiet)))
      .toEqual([["late+early", null]]);
    expect(names(groupCountParts([part("late", BigInt(0), "a"), part("early", COUNT_PARTS_MAX_SPAN_MICROS + one, "b")], quiet)))
      .toEqual([["late", "span"], ["early", null]]);
  });

  it("measures the span from the newest part, so a chain of parts cannot stretch it", () => {
    const step = COUNT_PARTS_MAX_SPAN_MICROS * BigInt(2) / BigInt(3);
    expect(names(groupCountParts([part("3", BigInt(0), "a"), part("2", step, "b"), part("1", step * BigInt(2), "c")], quiet)))
      .toEqual([["3+2", "span"], ["1", null]]);
  });

  it("starts a new count when any item was counted again", () => {
    expect(names(groupCountParts([part("late", BigInt(0), "a", "b"), part("early", BigInt(60), "b", "c")], quiet)))
      .toEqual([["late", "recount"], ["early", null]]);
  });

  it("does not join parts when stock changed between them, asking only about that gap", () => {
    const asked: [bigint, bigint][] = [];
    const groups = groupCountParts([part("early", BigInt(60), "b"), part("late", BigInt(0), "a")], (after, through) => {
      asked.push([after, through]);
      return true;
    });
    expect(names(groups)).toEqual([["late", "activity"], ["early", null]]);
    expect(asked).toEqual([[T - BigInt(60), T]]);
  });

  it("returns nothing for a wine that was never counted", () => {
    expect(groupCountParts([], quiet)).toEqual([]);
  });
});
