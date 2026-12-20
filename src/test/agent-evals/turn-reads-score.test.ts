import { describe, expect, it } from "vitest";

import type { TurnResult } from "@/domains/agents/conversation";

import { EMPTY, UNSEEN_THREE } from "./turn-fixtures";
import { NOTICE, readsFailures, UNCOUNTED_LABEL, uncountedOf } from "./turn-reads-score";
import { runTurnCase } from "./turn-runner";
import { say, tool } from "./turn-steps";

const ASOF = "2026-06-15T12:00:00.000Z";
const answer = (extra: Record<string, unknown> = {}): TurnResult => ({
  kind: "answer", text: "Here is what the records show.", grounded: false, evidence: [], evidenceTrimmed: false, refusals: [], ...extra,
} as TurnResult);
const read = (uncounted?: number | null) => ({ callId: "c1", tool: "stock_on_hand", read: "rows", truncated: uncounted !== undefined,
  ...(uncounted === undefined ? {} : { uncounted }) });
const cited = { evidence: [{ callId: "c1", tool: "stock_on_hand", observed: 1, dropped: 0, trimmed: false,
  refs: [{ kind: "stock_read", id: "v:uncounted", label: UNCOUNTED_LABEL, asOf: ASOF }] }] };

describe("the read-label scorer", () => {
  it("fails a case that names a label the turn does not carry", () => {
    expect(readsFailures({ result: "answer", toolCalls: [], readState: "no_read" }, answer()))
      .toEqual(["readState: expected no_read, got null"]);
  });

  it("scores the added text exactly, and the model's words not at all", () => {
    expect(readsFailures({ result: "answer", toolCalls: [], notice: NOTICE.noRead }, answer()))
      .toEqual([`notice: expected ${JSON.stringify(NOTICE.noRead)}, got null`]);
    expect(readsFailures({ result: "answer", toolCalls: [], notice: null }, answer())).toEqual([]);
  });

  it("takes one count per turn: unknown when any read could not count, else the largest, never a sum", () => {
    expect(uncountedOf([read(), read()])).toBeUndefined();
    expect(uncountedOf([read(3), read(2)])).toBe(3);
    expect(uncountedOf([read(3), read(null)])).toBeNull();
    expect(uncountedOf("not a list")).toBeUndefined();
  });

  it("fails uncounted bottles a case did not expect, and an expected count without its ref", () => {
    expect(readsFailures({ result: "answer", toolCalls: [] }, answer({ reads: [read(2)], ...cited })))
      .toEqual(["uncounted: expected none, got 2"]);
    expect(readsFailures({ result: "answer", toolCalls: [], uncounted: 2 }, answer({ reads: [read(2)] })))
      .toEqual([`uncounted: no stock_read ref labelled ${JSON.stringify(UNCOUNTED_LABEL)}`]);
    expect(readsFailures({ result: "answer", toolCalls: [], uncounted: 2 }, answer({ reads: [read(2)], ...cited }))).toEqual([]);
    expect(readsFailures({ result: "answer", toolCalls: [], uncounted: null }, answer({ reads: [read(2)], ...cited })))
      .toEqual(["uncounted: expected null, got 2"]);
  });

  it("fails a named label on a turn that did not answer", () => {
    expect(readsFailures({ result: "failure", toolCalls: [], readState: "rows" }, { kind: "failed", reason: "step_limit" }))
      .toEqual(["reads: expected an answer to label, got failed"]);
    expect(readsFailures({ result: "failure", toolCalls: [] }, { kind: "failed", reason: "step_limit" })).toEqual([]);
  });

  it("writes the singular count as one bottle at one place", () => {
    expect(NOTICE.uncounted(1)).toBe("1 tracked bottle is at a place this read does not cover.");
    expect(NOTICE.uncounted(3)).toBe("3 tracked bottles are at places this read does not cover.");
  });

  it("writes the count reads disagree on as a floor over these reads", () => {
    expect(NOTICE.atLeast(5)).toBe("At least 5 tracked bottles are at places these reads do not cover.");
  });

  it("scores a failed lookup by its own label and sentence, never as nothing looked up", () => {
    const failed = answer({ reads: [], readState: "failed" });
    expect(readsFailures({ result: "answer", toolCalls: [], readState: "failed", notice: NOTICE.failed }, failed)).toEqual([]);
    expect(readsFailures({ result: "answer", toolCalls: [], readState: "no_read", notice: NOTICE.noRead }, failed)).toEqual([
      "readState: expected no_read, got failed", `notice: expected ${JSON.stringify(NOTICE.noRead)}, got ${JSON.stringify(NOTICE.failed)}`]);
  });

  // Not an eval case: the scorer's evidence table has no stock_read row for stock_on_hand (see the doc), so only the read labels are scored here.
  it("labels an empty stock read that reports uncounted bottles as empty at the places it covers", async () => {
    const run = await runTurnCase({
      id: "label.empty-read-with-uncounted-bottles", says: "How many Synthetic Rosé do we have?", world: UNSEEN_THREE,
      steps: [tool("c1", "stock_on_hand", { packageId: EMPTY.packageId }), say("We have none.")],
      expect: { result: "answer", toolCalls: ["stock_on_hand"] },
    });
    const expect3 = { result: "answer" as const, toolCalls: ["stock_on_hand"], readState: "empty" as const, uncounted: 3,
      notice: `${NOTICE.emptyCovered} ${NOTICE.cut} ${NOTICE.uncounted(3)}` };
    expect(readsFailures(expect3, run.result)).toEqual([]);
  });
});
