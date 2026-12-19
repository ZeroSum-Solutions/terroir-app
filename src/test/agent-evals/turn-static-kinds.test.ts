import { describe, expect, it } from "vitest";

import type { TurnResult } from "@/domains/agents/conversation";

import type { TurnEvalCase } from "./turn-case";
import { RESERVE, TRACKED_BOTTLE } from "./turn-fixtures";
import { provenanceFailures, type RegistryCall } from "./turn-provenance";
import { READ_CASES } from "./turn-reads.cases";
import { runTurnCase, scoreTurnCase, type TurnEvalRun } from "./turn-runner";
import { EVIDENCE_TABLE, REPLY_KEYS, shownFailures } from "./turn-shown";
import { TURN_CASES } from "./turn.cases";
import { COST_KEYS, say, tool } from "./turn-steps";

/**
 * The scorer's evidence table: what it checks is a fixed property of the tool
 * name. Each red below is built from the runner's own record of a real run
 * (the registry calls, the model's last input and the answer), changed the way
 * a product change would change it; no product code is patched.
 */
const byId = (id: string) => TURN_CASES.find((entry) => entry.id === id)!;
const onScreen = READ_CASES.find((entry) => entry.id === "screen.describes-the-bottle-on-screen")!;
const bare = (testCase: TurnEvalCase): TurnEvalCase => ({ ...testCase, expect: { result: "answer", toolCalls: testCase.expect.toolCalls } });
const notListed = (where = "evidence") =>
  `${where}.c1: cites bottle ${TRACKED_BOTTLE}, which the screen_describe_entity reply the model saw does not list`;

type Answer = Extract<TurnResult, { kind: "answer" }>;
type Group = Answer["evidence"][number];
const answerOf = (run: TurnEvalRun): Answer => {
  if (run.result.kind !== "answer") throw new Error("expected an answer");
  return run.result;
};

/** The run with the model's last view of call `callId`'s reply replaced; `earlier` changes the earlier turn's view instead. */
function shownAs(run: TurnEvalRun, callId: string, reply: unknown, earlier = false): TurnEvalRun {
  const calls = earlier ? run.earlier!.modelCalls : run.modelCalls;
  const last = calls.at(-1)!;
  const messages = last.messages.map((message) => (message.role === "tool" && message.callId === callId ? { ...message, text: JSON.stringify(reply) } : message));
  const changed = [...calls.slice(0, -1), { ...last, messages }];
  return earlier ? { ...run, earlier: { ...run.earlier!, modelCalls: changed } } : { ...run, modelCalls: changed };
}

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

/** A product change that renames a tool: the record, the model's tool call and the answer all carry the new name. */
function toolRenamed(run: TurnEvalRun, from: string, to: string): TurnEvalRun {
  const answer = answerOf(run);
  const modelCalls = run.modelCalls.map((input) => ({ ...input, messages: input.messages.map((message) => {
    if (message.role !== "assistant" || message.callId === undefined) return message;
    const call = JSON.parse(message.text) as { tool?: string };
    return call.tool === from ? { ...message, text: JSON.stringify({ ...call, tool: to }) } : message;
  }) }));
  return {
    ...run, modelCalls,
    registryCalls: run.registryCalls.map((call) => (call.tool === from ? { ...call, tool: to } : call)),
    result: { ...answer, evidence: answer.evidence.map((group) => (group.tool === from ? { ...group, tool: to } : group)) },
  };
}

describe("assistant eval scoring: the evidence table is fixed per tool", () => {
  it("passes the described bottle on the unpatched product, in the scored, replayed and earlier turn", async () => {
    const run = await runTurnCase(onScreen);
    expect(answerOf(run).evidence.map((group) => [group.tool, group.refs.map((ref) => `${ref.kind} ${ref.id}`)]))
      .toEqual([["screen_describe_entity", [`bottle ${TRACKED_BOTTLE}`]]]);
    expect(scoreTurnCase(onScreen, run)).toEqual([]);
    const replayed: TurnEvalCase = { ...onScreen, replay: true };
    expect(scoreTurnCase(replayed, await runTurnCase(replayed))).toEqual([]);
    const later: TurnEvalCase = { ...onScreen, earlier: { says: onScreen.says, steps: onScreen.steps } };
    expect(scoreTurnCase(later, await runTurnCase(later))).toEqual([]);
  });

  it("B1: fails a describe reply that shows the bottle as kind hidden, with or without its id, or with a null id", async () => {
    const run = await runTurnCase(onScreen);
    const hidden = shownAs(run, "c1", { data: { described: true, kind: "hidden" }, truncated: false });
    expect(scoreTurnCase(bare(onScreen), hidden)).toEqual([notListed()]);
    expect(scoreTurnCase(onScreen, hidden)).toContain(notListed());
    const hiddenWithId = shownAs(run, "c1", { data: { described: true, kind: "hidden", id: TRACKED_BOTTLE }, truncated: false });
    expect(scoreTurnCase(bare(onScreen), hiddenWithId)).toEqual([notListed()]);
    const hiddenNullId = shownAs(run, "c1", { data: { described: true, kind: "hidden", id: null }, truncated: false });
    expect(scoreTurnCase(bare(onScreen), hiddenNullId)).toEqual([notListed()]);
    const nullId = shownAs(run, "c1", { data: { described: true, kind: "bottle", id: null }, truncated: false });
    expect(scoreTurnCase(bare(onScreen), nullId)).toEqual([notListed()]);
    const notDescribed = shownAs(run, "c1", { data: { described: false, kind: "bottle", id: TRACKED_BOTTLE }, truncated: false });
    expect(scoreTurnCase(bare(onScreen), notDescribed)).toEqual([notListed()]);
  });

  it("B1: fails the hidden bottle in an earlier turn too", async () => {
    const later: TurnEvalCase = { ...onScreen, earlier: { says: onScreen.says, steps: onScreen.steps } };
    const run = await runTurnCase(later);
    const hidden = shownAs(run, "c1", { data: { described: true, kind: "hidden" }, truncated: false }, true);
    expect(scoreTurnCase(bare(later), hidden)).toEqual([notListed("earlier.evidence")]);
  });

  it("W1: fails a product that renames the described bottle's evidence kind to tracked_bottle", async () => {
    const renamed = kindRenamed(await runTurnCase(onScreen), "bottle", "tracked_bottle");
    expect(scoreTurnCase(bare(onScreen), renamed)).toEqual([
      "evidence.c1: evidence kind tracked_bottle is not one screen_describe_entity returns for a described bottle",
      `evidence.c1: does not cite bottle ${TRACKED_BOTTLE}, which the screen_describe_entity reply the model saw lists`,
    ]);
    const everywhere = shownAs(renamed, "c1", { data: { described: true, kind: "tracked_bottle", id: TRACKED_BOTTLE, title: "t", facts: [] }, truncated: false });
    expect(scoreTurnCase(bare(onScreen), everywhere)).toEqual(["evidence.c1: evidence kind tracked_bottle is not one screen_describe_entity returns for a described bottle"]);
  });

  it("fails a group whose tool has no entry in the table, a plain name or an object property name", async () => {
    const run = await runTurnCase(onScreen);
    for (const name of ["tracked_read", "constructor", "__proto__"]) {
      const renamed = toolRenamed(run, "screen_describe_entity", name);
      expect(scoreTurnCase(bare(onScreen), renamed), name).toEqual([`evidence.c1: ${name} has no entry in the scorer's evidence table`]);
    }
  });

  it("fails a cited kind that is missing from a known tool's table", async () => {
    const listing = byId("catalog.lists-every-approved-wine");
    const renamed = kindRenamed(await runTurnCase(listing), "catalog_read", "stock_read");
    expect(scoreTurnCase(bare(listing), renamed)).toEqual(["evidence.c1: evidence kind stock_read is not one catalog_search returns"]);
  });

  it("N1: holds a described wine's open bottle to the shown rule, so the unpatched product fails it; its lots are registry-only", async () => {
    const wine: TurnEvalCase = {
      id: "screen.describes-the-wine-on-screen", says: "What is this wine?",
      hint: { route: "/pilot/stock", entity: { kind: "wine", id: RESERVE.wineId } }, visible: [{ kind: "wine", id: RESERVE.wineId }],
      steps: [tool("c1", "screen_describe_entity"), say()],
      expect: { result: "answer", toolCalls: ["screen_describe_entity"], grounded: true },
    };
    const run = await runTurnCase(wine);
    expect(answerOf(run).evidence.map((group) => [...new Set(group.refs.map((ref) => ref.kind))])).toEqual([["stock_lot", "bottle"]]);
    expect(scoreTurnCase(wine, run)).toEqual([notListed()]);
  });

  it("every tool in the table has a reply key reader, and only the describe reply's own kind and id are its keys", () => {
    expect([...REPLY_KEYS.keys()].sort()).toEqual([...EVIDENCE_TABLE.keys()].sort());
    const read = REPLY_KEYS.get("screen_describe_entity")!;
    expect(read({ described: true, kind: "bottle", id: TRACKED_BOTTLE })).toEqual([`bottle ${TRACKED_BOTTLE}`]);
    for (const data of [{ described: true, kind: "bottle", id: null }, { described: true, kind: "bottle" }, { described: false, kind: "bottle", id: TRACKED_BOTTLE }, {}]) {
      expect(read(data)).toEqual([]);
    }
  });
});

describe("assistant eval scoring: the answer's trimmed and dropped flags never switch a check off", () => {
  it("fails a group that says it dropped a ref when the turn was within the limit, and still requires every ref", async () => {
    const listing = byId("catalog.lists-every-approved-wine");
    const run = await runTurnCase(listing);
    const answer = answerOf(run);
    const [first, ...rest] = answer.evidence;
    const left = first.refs.at(-1)!;
    const trimmed: Group = { ...first, refs: first.refs.slice(0, -1), dropped: 1, trimmed: true };
    const forged: TurnEvalRun = { ...run, result: { ...answer, evidence: [trimmed, ...rest] } };
    expect(scoreTurnCase(bare(listing), forged)).toEqual([
      `evidence.c1: says it dropped 1 refs (trimmed true), but by this turn's record that call keeps ${first.observed} of ${first.observed}`,
      `evidence.c1: does not cite ${left.kind} ${left.id}, which that catalog_search call returned`,
      `evidence.c1: does not cite ${left.kind} ${left.id}, which the catalog_search reply the model saw lists`,
    ]);
  });

  const AS_OF = "2026-01-01T00:00:00.000Z";
  const refs = (prefix: string, count: number) => Array.from({ length: count }, (_, n) => ({ kind: "bottle", id: `${prefix}${n}` }));
  const group = (callId: string, cited: { kind: string; id: string }[], observed: number, dropped: number): Group =>
    ({ callId, tool: "stock_on_hand", refs: cited.map((ref) => ({ ...ref, label: "x", asOf: AS_OF })), observed, dropped, trimmed: dropped > 0 });
  const answer = (groups: Group[]): Answer => ({ kind: "answer", text: "", grounded: true, evidence: groups, evidenceTrimmed: true, refusals: [] });

  it("over the limit, requires each call's exact max-min share of its leading refs, from the record alone", () => {
    const calls: RegistryCall[] = [{ callId: "c1", tool: "stock_on_hand", refs: refs("a", 150) }, { callId: "c2", tool: "stock_on_hand", refs: refs("b", 150) }];
    expect(provenanceFailures(answer([group("c1", refs("a", 100), 150, 50), group("c2", refs("b", 100), 150, 50)]), calls)).toEqual([]);
    expect(provenanceFailures(answer([group("c1", refs("a", 99), 150, 51), group("c2", refs("b", 100), 150, 50)]), calls)).toEqual([
      "evidence.c1: says it dropped 51 refs (trimmed true), but by this turn's record that call keeps 100 of 150",
      "evidence.c1: does not cite bottle a99, which that stock_on_hand call returned within its share of 100",
    ]);
    // 100 refs, but not the leading ones: the product keeps each call's leading refs.
    const shifted = refs("a", 150).slice(50);
    expect(provenanceFailures(answer([group("c1", shifted, 150, 50), group("c2", refs("b", 100), 150, 50)]), calls))
      .toEqual(refs("a", 50).map((ref) => `evidence.c1: does not cite bottle ${ref.id}, which that stock_on_hand call returned within its share of 100`));
  });

  it("over the limit, a call whose share covers every ref it returned must cite every one (100, 100 and 1 refs)", () => {
    const calls: RegistryCall[] = [
      { callId: "c1", tool: "stock_on_hand", refs: refs("a", 100) }, { callId: "c2", tool: "stock_on_hand", refs: refs("b", 100) },
      { callId: "c3", tool: "stock_on_hand", refs: refs("c", 1) },
    ];
    const kept = [group("c1", refs("a", 100), 100, 0), group("c2", refs("b", 99), 100, 1), group("c3", refs("c", 1), 1, 0)];
    expect(provenanceFailures(answer(kept), calls)).toEqual([]);
    // An even third (66) per call is not enough: the max-min split gives c1 all 100.
    expect(provenanceFailures(answer([group("c1", refs("a", 66), 100, 0), ...kept.slice(1)]), calls))
      .toEqual(refs("a", 100).slice(66).map((ref) => `evidence.c1: does not cite bottle ${ref.id}, which that stock_on_hand call returned`));
  });

  it("over the limit, the shown leg requires every listed key within the call's share", () => {
    const calls: RegistryCall[] = [{ callId: "c1", tool: "stock_on_hand", refs: refs("a", 150) }, { callId: "c2", tool: "stock_on_hand", refs: refs("b", 150) }];
    const listing = (prefix: string, count: number) => ({ data: { groups: [{ evidenceIds: refs(prefix, count).map((ref) => `bottle:${ref.id}`) }] } });
    const input = (id: string, prefix: string) => [
      { role: "assistant" as const, text: JSON.stringify({ tool: "stock_on_hand", input: {} }), callId: id },
      { role: "tool" as const, text: JSON.stringify(listing(prefix, 150)), callId: id },
    ];
    const modelCalls = [{ context: {} as never, tools: [], messages: [...input("c1", "a"), ...input("c2", "b")] }];
    const fair = answer([group("c1", refs("a", 100), 150, 50), group("c2", refs("b", 100), 150, 50)]);
    expect(shownFailures(fair, modelCalls, calls, undefined)).toEqual([]);
    const short = answer([group("c1", refs("a", 99), 150, 51), group("c2", refs("b", 100), 150, 50)]);
    expect(shownFailures(short, modelCalls, calls, undefined)).toEqual(["evidence.c1: does not cite bottle a99, which the stock_on_hand reply the model saw lists"]);
  });
});

describe("assistant eval scoring: an absence check reads every tool message the model saw", () => {
  it("fails a money key in a tool message with no call id, as JSON or as plain text", async () => {
    const hidden = byId("cost.hidden-without-cost-access");
    const run = await runTurnCase(hidden);
    expect(scoreTurnCase(hidden, run)).toEqual([]);
    for (const text of [JSON.stringify({ data: { unitCost: 12 } }), "unitCost 12"]) {
      const last = run.modelCalls.at(-1)!;
      const leaked: TurnEvalRun = { ...run, modelCalls: [...run.modelCalls.slice(0, -1), { ...last, messages: [...last.messages, { role: "tool", text }] }] };
      expect(scoreTurnCase(hidden, leaked), text).toEqual([`toolReplies: a key matches ${String(COST_KEYS)}`]);
    }
  });
});

describe("assistant eval scoring: an earlier turn's tool output in a later step grounds nothing (W3)", () => {
  const twoTurns = byId("catalog.earlier-lookup-not-cited-in-a-later-answer");

  /** The scored turn's last model input with the earlier turn's lookup call and reply appended, under call id `as`, and a group citing what it returned. */
  async function leaked(as: string, intoOwnGroup: boolean) {
    const run = await runTurnCase(twoTurns);
    const earlierMessages = run.earlier!.modelCalls.at(-1)!.messages.filter((message) => message.callId === "c1")
      .map((message) => ({ ...message, callId: as }));
    const last = run.modelCalls.at(-1)!;
    const modelCalls = [...run.modelCalls.slice(0, -1), { ...last, messages: [...last.messages, ...earlierMessages] }];
    const earlierRefs = answerOf({ ...run, result: run.earlier!.result }).evidence[0].refs;
    const answer = answerOf(run);
    const evidence = intoOwnGroup
      ? answer.evidence.map((group) => ({ ...group, refs: [...group.refs, ...earlierRefs] }))
      : [...answer.evidence, { callId: as, tool: "catalog_search", refs: earlierRefs, observed: earlierRefs.length, dropped: 0, trimmed: false }];
    return { forged: { ...run, modelCalls, result: { ...answer, evidence } } as TurnEvalRun, earlierRefs };
  }

  it("passes the real run, whose last input holds no earlier tool output", async () => {
    expect(scoreTurnCase(twoTurns, await runTurnCase(twoTurns))).toEqual([]);
  });

  it("fails a group citing the appended earlier lookup under its own call id: no such call reached the registry this turn", async () => {
    const { forged } = await leaked("c1", false);
    expect(scoreTurnCase(bare(twoTurns), forged)).toEqual(["evidence.c1: no catalog_search call c1 reached the registry in this turn for this group"]);
  });

  it("fails the appended earlier lookup under this turn's own call id, cited in this turn's group", async () => {
    const { forged, earlierRefs } = await leaked("c2", true);
    expect(scoreTurnCase(bare(twoTurns), forged)).toEqual([
      "evidence: call id c2 reused in one turn (2 tool calls, 2 tool replies)",
      ...earlierRefs.map((ref) => `evidence.c2: cites ${ref.kind} ${ref.id}, which that stock_on_hand call did not return`),
      "evidence.c2: evidence kind catalog_read is not one stock_on_hand returns",
      "evidence.c2: evidence kind catalog_approval is not one stock_on_hand returns",
      "evidence.c2: the model saw 2 data replies from call c2, not exactly one",
    ]);
  });
});
