import { describe, expect, it } from "vitest";

import type { TurnResult } from "@/domains/agents/conversation";

import type { TurnEvalCase } from "./turn-case";
import { TRACKED_BOTTLE } from "./turn-fixtures";
import { READ_CASES } from "./turn-reads.cases";
import { UNCOUNTED_LABEL } from "./turn-reads-score";
import { runTurnCase, scoreTurnCase, type TurnEvalRun } from "./turn-runner";
import { EVIDENCE_TABLE } from "./turn-shown";
import { say, tool } from "./turn-steps";

/**
 * `stock_on_hand` returns a `stock_read` ref only when it reports uncounted
 * bottles (stock-on-hand.ts:288). The scorer's table accepts the kind for that
 * tool as registry-only, so a cite passes only when the call's own registry
 * record holds that ref, and the read-label scorer also needs that call's read
 * to report the count; every other tool's row is unchanged.
 */
type Answer = Extract<TurnResult, { kind: "answer" }>;
const answerOf = (run: TurnEvalRun): Answer => {
  if (run.result.kind !== "answer") throw new Error("expected an answer");
  return run.result;
};
const bare = (testCase: TurnEvalCase): TurnEvalCase => ({ ...testCase, expect: { result: "answer", toolCalls: testCase.expect.toolCalls } });
const caseById = (id: string) => READ_CASES.find((entry) => entry.id === id)!;
const emptyWithUncounted = caseById("label.empty-read-with-uncounted-bottles-says-only-the-places-it-covers");

/** The answer with one more ref of `kind` cited in its first group, the way a model would cite it; the registry record is unchanged. */
function citedExtra(run: TurnEvalRun, kind: string, id: string): TurnEvalRun {
  const answer = answerOf(run);
  const [first, ...rest] = answer.evidence;
  const ref = { kind, id, label: UNCOUNTED_LABEL, asOf: first.refs[0].asOf };
  return { ...run, result: { ...answer, evidence: [{ ...first, refs: [...first.refs, ref] }, ...rest] } };
}

/** A product change that adds a ref to call `c1`'s result: the registry record and the answer both carry it. */
function returnedExtra(run: TurnEvalRun, kind: string, id: string): TurnEvalRun {
  const cited = citedExtra(run, kind, id);
  const asOf = answerOf(cited).evidence[0].refs.at(-1)!.asOf;
  return { ...cited, registryCalls: run.registryCalls.map((call) => (call.callId === "c1" ? { ...call, refs: [...call.refs!, { kind, id, asOf }] } : call)) };
}

const NO_COUNT = "uncounted: c1 cites stock_read, but that stock_on_hand read reported no uncounted bottles";

/** A product change that renames a ref kind: the registry returns it under the new name, so the record and the answer both carry it. */
function kindRenamed(run: TurnEvalRun, from: string, to: string): TurnEvalRun {
  const rename = <T extends { kind: string }>(ref: T): T => (ref.kind === from ? { ...ref, kind: to } : ref);
  const answer = answerOf(run);
  return {
    ...run,
    registryCalls: run.registryCalls.map((call) => ({ ...call, refs: call.refs?.map(rename) ?? null })),
    result: { ...answer, evidence: answer.evidence.map((group) => ({ ...group, refs: group.refs.map(rename) })) },
  };
}

describe("stock_read in the scorer's evidence table", () => {
  it("accepts stock_on_hand citing the stock_read ref its read returned for uncounted bottles", async () => {
    const run = await runTurnCase(emptyWithUncounted);
    expect(answerOf(run).evidence.map((group) => [group.tool, group.refs.map((ref) => ref.kind)])).toEqual([["stock_on_hand", ["stock_read"]]]);
    expect(scoreTurnCase(emptyWithUncounted, run)).toEqual([]);
  });

  it("refuses stock_on_hand citing a stock_read ref its read did not return", async () => {
    const plain = caseById("stock.on-hand-answer-carries-evidence");
    const run = await runTurnCase(plain);
    expect(scoreTurnCase(bare(plain), run)).toEqual([]);
    const failures = scoreTurnCase(bare(plain), citedExtra(run, "stock_read", "v:uncounted"));
    // The registry leg refuses it (this call returned no such ref), and so does the uncounted rule (the read reported no count).
    expect(failures).toEqual([NO_COUNT, "evidence.c1: cites stock_read v:uncounted, which that stock_on_hand call did not return"]);
  });

  it("refuses a stock_read ref the call returned without reporting uncounted bottles", async () => {
    const plain = caseById("stock.on-hand-answer-carries-evidence");
    const forged = returnedExtra(await runTurnCase(plain), "stock_read", "v:uncounted");
    // The record and the answer both carry the ref, as if the product attached it to a plain read: only the count rule holds it.
    expect(scoreTurnCase(bare(plain), forged)).toEqual([NO_COUNT]);
  });

  it("still refuses stock_read from every other tool that does not return it", async () => {
    const history: TurnEvalCase = {
      id: "bottle.history-stock-read", says: "What happened to this open bottle?",
      steps: [tool("c1", "bottle_history", { bottleId: TRACKED_BOTTLE }), say()],
      expect: { result: "answer", toolCalls: ["bottle_history"] },
    };
    const renamed = kindRenamed(await runTurnCase(history), "bottle_event", "stock_read");
    expect(scoreTurnCase(history, renamed)).toContain("evidence.c1: evidence kind stock_read is not one bottle_history returns");
    const receiving: TurnEvalCase = {
      id: "receiving.recent-stock-read", says: "What did we receive this month?",
      steps: [tool("c1", "receiving_recent"), say()], expect: { result: "answer", toolCalls: ["receiving_recent"] },
    };
    const reversed = kindRenamed(await runTurnCase(receiving), "receipt_reversal", "stock_read");
    expect(scoreTurnCase(receiving, reversed)).toContain("evidence.c1: evidence kind stock_read is not one receiving_recent returns");
  });

  it("lists stock_read only for stock_on_hand and a described wine, both registry-only", () => {
    const holders: string[] = [];
    for (const [name, entry] of EVIDENCE_TABLE) {
      const rows = "byEntityKind" in entry ? [...entry.byEntityKind].map(([kind, row]) => [`${name}/${kind}`, row] as const)
        : [[name, entry] as const];
      for (const [label, row] of rows) if (row.has("stock_read")) holders.push(`${label}:${row.get("stock_read")}`);
    }
    expect(holders.sort()).toEqual(["screen_describe_entity/wine:registry-only", "stock_on_hand:registry-only"]);
  });
});
