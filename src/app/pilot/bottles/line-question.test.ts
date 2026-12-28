import { describe, expect, it } from "vitest";

import type { HistoryEntry, OwnBottle } from "@/domains/pilot/bottles/port";

import { uuid } from "./bottles-test-helpers";
import { undoOf } from "./line-question";

const bottle = { bottleId: uuid(1), capacityMl: 750, gone: null, canService: true, state: { status: "open", remainingMl: 500, version: 3 } } as unknown as OwnBottle;
const pour = (version: number) => ({ kind: "pour", version, amountMl: 100, operationKey: uuid(50 + version), undone: false }) as unknown as HistoryEntry;
const count = (version: number) => ({ kind: "count", version, remainingMl: 500 }) as unknown as HistoryEntry;

describe("what can be undone", () => {
  it("is a pour that no later count of the bottle came after", () => {
    expect(undoOf(pour(2), bottle, [pour(2), count(3)], true)).toBeNull();
    expect(undoOf(pour(3), bottle, [count(2), pour(3)], true)).toMatchObject({ kind: "undo", undoesKey: uuid(53) });
  });
  it("is nothing while there are lines that were not read, because a count can be among them", () => {
    expect(undoOf(pour(3), bottle, [pour(3)], false)).toBeNull();
  });
  it("is nothing without the right to it", () => {
    expect(undoOf(pour(3), { ...bottle, canService: false }, [pour(3)], true)).toBeNull();
  });
});
