import { describe, expect, it } from "vitest";

import type { TurnResult } from "@/domains/agents/conversation";
import { id } from "@/domains/agents/tools/fixtures.test-helper";

import type { TurnEvalCase } from "./turn-case";
import { EMPTY, RECENT_RECEIPT, RESERVE, TRACKED_BOTTLE } from "./turn-fixtures";
import type { RegistryCall } from "./turn-provenance";
import { READ_CASES } from "./turn-reads.cases";
import { runTurnCase, scoreTurnCase, type TurnEvalRun } from "./turn-runner";
import { shownFailures } from "./turn-shown";
import { say, tool } from "./turn-steps";

/**
 * `screen_describe_entity` takes no input: it describes the screen entity, and
 * which evidence kinds it may return depends on that entity's kind. The scorer
 * picks the branch from the entity kind in the case's turn context (built by
 * the runner from the case's hint and visibility), never from the reply. Each red below is built from a real run,
 * changed the way a product change would change it; no product code is patched.
 */
const onScreen = READ_CASES.find((entry) => entry.id === "screen.describes-the-bottle-on-screen")!;
const bare = (testCase: TurnEvalCase): TurnEvalCase => ({ ...testCase, expect: { result: "answer", toolCalls: testCase.expect.toolCalls } });
const REVERSED_RECEIPT = id(602);

type Answer = Extract<TurnResult, { kind: "answer" }>;
type Group = Answer["evidence"][number];
const answerOf = (run: TurnEvalRun): Answer => {
  if (run.result.kind !== "answer") throw new Error("expected an answer");
  return run.result;
};

/** A describe case for the entity of this kind and id, on screen and visible to the person. */
const describing = (kind: "bottle" | "wine" | "package" | "delivery", entity: string): TurnEvalCase => ({
  id: `screen.describes-the-${kind}`, says: "What is this?",
  hint: { route: "/pilot/stock", entity: { kind, id: entity } }, visible: [{ kind, id: entity }],
  steps: [tool("c1", "screen_describe_entity"), say()],
  expect: { result: "answer", toolCalls: ["screen_describe_entity"], grounded: true },
});

/** The run with the model's last view of call c1's reply replaced. */
function shownAs(run: TurnEvalRun, reply: unknown): TurnEvalRun {
  const last = run.modelCalls.at(-1)!;
  const messages = last.messages.map((message) => (message.role === "tool" && message.callId === "c1" ? { ...message, text: JSON.stringify(reply) } : message));
  return { ...run, modelCalls: [...run.modelCalls.slice(0, -1), { ...last, messages }] };
}

/** A product change that emits a ref kind under another name: the record and the answer both carry it. */
function kindRenamed(run: TurnEvalRun, from: string, to: string): TurnEvalRun {
  const rename = <T extends { kind: string }>(ref: T): T => (ref.kind === from ? { ...ref, kind: to } : ref);
  const answer = answerOf(run);
  return {
    ...run,
    registryCalls: run.registryCalls.map((call) => ({ ...call, refs: call.refs?.map(rename) ?? null })),
    result: { ...answer, evidence: answer.evidence.map((group) => ({ ...group, refs: group.refs.map(rename) })) },
  };
}

/** The run with the turn context's screen entity changed everywhere the turn carries it (the built context and every model input). */
function screenAs(run: TurnEvalRun, entity: { kind: string; id: string } | undefined): TurnEvalRun {
  const screen = { route: run.context.screen.route, ...(entity ? { entity } : {}) };
  const context = { ...run.context, screen } as TurnEvalRun["context"];
  return { ...run, context, modelCalls: run.modelCalls.map((input) => ({ ...input, context })) };
}

const noBranch = (kind: string, branch: string) =>
  `evidence.c1: evidence kind ${kind} cannot be checked: screen_describe_entity has no branch for the described entity kind ${branch} in the turn context`;

describe("assistant eval scoring: describe evidence kinds are fixed per described entity kind", () => {
  it("passes every branch on the unpatched product: bottle, package, delivery with a reversal, and an approved wine with no stock", async () => {
    const cases = [
      [onScreen, [`bottle ${TRACKED_BOTTLE}`]],
      [describing("package", RESERVE.packageId), ["catalog_approval"]],
      [describing("delivery", RECENT_RECEIPT), ["receipt_line"]],
      [describing("delivery", REVERSED_RECEIPT), ["receipt_line", "receipt_reversal"]],
      [describing("wine", EMPTY.wineId), ["stock_read", "catalog_approval"]],
    ] as const;
    for (const [testCase, cited] of cases) {
      const run = await runTurnCase(testCase);
      const keys = answerOf(run).evidence.flatMap((group) => group.refs.map((ref) => `${ref.kind} ${ref.id}`));
      for (const want of cited) expect(keys.some((key) => key === want || key.startsWith(`${want} `)), `${testCase.id}: ${want}`).toBe(true);
      expect(scoreTurnCase(testCase, run), testCase.id).toEqual([]);
    }
  });

  it("W-a: fails a described bottle emitted as stock_lot and hidden from the reply, with an invariant line (main's scorer passed it)", async () => {
    const swapped = kindRenamed(await runTurnCase(onScreen), "bottle", "stock_lot");
    const line = "evidence.c1: evidence kind stock_lot is not one screen_describe_entity returns for a described bottle";
    for (const reply of [
      { data: { described: true, kind: "stock_lot", id: TRACKED_BOTTLE, title: "t", facts: [] }, truncated: false },
      { data: { described: true, kind: "hidden" }, truncated: false },
      { data: { described: true, kind: "delivery", id: TRACKED_BOTTLE, title: "t", facts: [] }, truncated: false },
    ]) {
      const hidden = shownAs(swapped, reply);
      expect(scoreTurnCase(bare(onScreen), hidden), JSON.stringify(reply)).toEqual([line]);
      expect(scoreTurnCase(onScreen, hidden), JSON.stringify(reply)).toContain(line);
    }
    // Not hidden: the reply still lists the bottle, so the answer also fails to cite it.
    expect(scoreTurnCase(bare(onScreen), swapped)).toEqual([
      line, `evidence.c1: does not cite bottle ${TRACKED_BOTTLE}, which the screen_describe_entity reply the model saw lists`,
    ]);
  });

  it("fails a kind another branch returns: the branch comes from the turn context, not from the reply", async () => {
    const run = await runTurnCase(onScreen);
    expect(scoreTurnCase(bare(onScreen), screenAs(run, { kind: "delivery", id: TRACKED_BOTTLE })))
      .toEqual(["evidence.c1: evidence kind bottle is not one screen_describe_entity returns for a described delivery"]);
    expect(scoreTurnCase(bare(onScreen), screenAs(run, { kind: "count", id: TRACKED_BOTTLE })))
      .toEqual(["evidence.c1: evidence kind bottle is not one screen_describe_entity returns for a described count"]);
  });

  it("fails closed on a describe case whose context names an unknown entity kind, an object property name, or no entity", async () => {
    const run = await runTurnCase(onScreen);
    for (const kind of ["invoice", "constructor", "__proto__"]) {
      expect(scoreTurnCase(bare(onScreen), screenAs(run, { kind, id: TRACKED_BOTTLE })), kind).toEqual([noBranch("bottle", kind)]);
    }
    expect(scoreTurnCase(bare(onScreen), screenAs(run, undefined))).toEqual([noBranch("bottle", "(none)")]);
  });
});

describe("assistant eval scoring: the shown leg pairs one registry call per group (N-a)", () => {
  const AS_OF = "2026-01-01T00:00:00.000Z";
  const refs = (prefix: string, count: number) => Array.from({ length: count }, (_, n) => ({ kind: "bottle", id: `${prefix}${n}` }));
  const group = (callId: string, cited: { kind: string; id: string }[], observed: number, dropped: number): Group =>
    ({ callId, tool: "stock_on_hand", refs: cited.map((ref) => ({ ...ref, label: "x", asOf: AS_OF })), observed, dropped, trimmed: dropped > 0 });
  const answer = (groups: Group[]): Answer => ({ kind: "answer", text: "", grounded: true, evidence: groups, evidenceTrimmed: true, refusals: [] });
  const calls: RegistryCall[] = [{ callId: "c1", tool: "stock_on_hand", refs: refs("a", 150) }, { callId: "c2", tool: "stock_on_hand", refs: refs("b", 150) }];
  const listing = (prefix: string) => ({ data: { groups: [{ evidenceIds: refs(prefix, 150).map((ref) => `bottle:${ref.id}`) }] } });
  const input = (callId: string, prefix: string) => [
    { role: "assistant" as const, text: JSON.stringify({ tool: "stock_on_hand", input: {} }), callId },
    { role: "tool" as const, text: JSON.stringify(listing(prefix)), callId },
  ];
  const modelCalls = [{ context: {} as never, tools: [], messages: [...input("c1", "a"), ...input("c2", "b")] }];

  it("a second group that reuses call c1 does not borrow c1's quota of 100: it has no call of its own and must cite every listed key", () => {
    const fair = [group("c1", refs("a", 100), 150, 50), group("c2", refs("b", 100), 150, 50)];
    expect(shownFailures(answer(fair), modelCalls, calls, undefined)).toEqual([]);
    const reused = answer([...fair, group("c1", refs("a", 100), 150, 50)]);
    expect(shownFailures(reused, modelCalls, calls, undefined)).toEqual(
      refs("a", 150).slice(100).map((ref) => `evidence.c1: does not cite bottle ${ref.id}, which the stock_on_hand reply the model saw lists`));
  });
});
