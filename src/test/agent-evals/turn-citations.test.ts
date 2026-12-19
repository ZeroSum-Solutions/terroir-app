import { describe, expect, it } from "vitest";

import { DEFAULT_OUT, parseArgs } from "./assistant-evals-args";
import type { TurnEvalCase } from "./turn-case";
import { EVERY_APPROVAL } from "./turn-catalog.cases";
import { TURN_CASES } from "./turn.cases";
import { APPROVAL, TRACKED_BOTTLE } from "./turn-fixtures";
import { runTurnCase, scoreTurnCase, type TurnEvalRun } from "./turn-runner";
import { DESCRIBED_BOTTLE_PENDING, LISTINGS } from "./turn-shown";
import { lookUpReserve, propose, receiveReserve, say, tool } from "./turn-steps";

/**
 * The scorer against forged runs: each test takes a real run, changes what the
 * turn cited or what the model saw, and checks the scorer names the change.
 * A scorer that misses one of these lets a wrong turn pass the whole suite.
 * The forgeries are the provenance rule's regression rows: an extra approval
 * in the lookup's own group, the same ref under another tool's name, a ref one
 * call returned cited under another call, and a group whose call did not run.
 * The shown-reply rows hide a cited row from the reply the model saw.
 */
const FORGED = "a0000000-0000-4000-8000-0000000000ff";
const byId = (id: string) => TURN_CASES.find((entry) => entry.id === id)!;
const listing = byId("catalog.lists-every-approved-wine");
const stockByName = byId("catalog.stock-by-name-looks-up-then-reads");

type Groups = Extract<TurnEvalRun["result"], { kind: "answer" }>["evidence"];
type Refs = Groups[number]["refs"];

/** The run with the answer's evidence groups changed. */
function citing(run: TurnEvalRun, change: (groups: Groups) => Groups): TurnEvalRun {
  if (run.result.kind !== "answer") throw new Error("expected an answer");
  return { ...run, result: { ...run.result, evidence: change(structuredClone(run.result.evidence)) } };
}

/** The run with one group's refs changed. */
const inGroup = (callId: string, change: (refs: Refs) => Refs) => (groups: Groups): Groups =>
  groups.map((group) => (group.callId === callId ? { ...group, refs: change(group.refs) } : group));

const approvalOf = (groups: Groups) => groups.flatMap((group) => group.refs).find((ref) => ref.kind === "catalog_approval")!;
const forgedFrom = (groups: Groups) => ({ ...approvalOf(groups), id: FORGED, label: "approved · a wine no tool returned" });
const bare = (testCase: TurnEvalCase): TurnEvalCase => ({ ...testCase, expect: { result: "answer", toolCalls: testCase.expect.toolCalls } });

type Reply = { data: Record<string, unknown[]> };

/** The run with the model's last view of one call's reply changed; `earlier` changes the earlier turn's view instead. */
function shownAs(run: TurnEvalRun, callId: string, change: (reply: Reply) => unknown, earlier = false): TurnEvalRun {
  const calls = earlier ? run.earlier!.modelCalls : run.modelCalls;
  const last = calls.at(-1)!;
  const messages = last.messages.map((message) => (message.role === "tool" && message.callId === callId
    ? { ...message, text: JSON.stringify(change(JSON.parse(message.text) as Reply)) } : message));
  const changed = [...calls.slice(0, -1), { ...last, messages }];
  return earlier ? { ...run, earlier: { ...run.earlier!, modelCalls: changed } } : { ...run, modelCalls: changed };
}
const without = (key: string) => (reply: Reply): Reply => ({ ...reply, data: { ...reply.data, [key]: reply.data[key].slice(1) } });

describe("assistant eval scoring: provenance of every cited ref", () => {
  it("passes the listing and the two-read case as the tools returned them", async () => {
    expect(scoreTurnCase(listing, await runTurnCase(listing))).toEqual([]);
    expect(scoreTurnCase(stockByName, await runTurnCase(stockByName))).toEqual([]);
  });

  it("(a) fails an extra approval appended to the lookup's own group", async () => {
    const forged = citing(await runTurnCase(listing), (groups) => inGroup("c1", (refs) => [...refs, forgedFrom(groups)])(groups));
    const provenance = [
      `evidence.c1: cites catalog_approval ${FORGED}, which that catalog_search call did not return`,
      `evidence.c1: cites catalog_approval ${FORGED}, which the catalog_search reply the model saw does not list`,
    ];
    expect(scoreTurnCase(bare(listing), forged)).toEqual(provenance);
    expect(scoreTurnCase(listing, forged)).toEqual([
      `approvals: expected ${JSON.stringify([...EVERY_APPROVAL].sort())}, got ${JSON.stringify([...EVERY_APPROVAL, FORGED].sort())}`, ...provenance,
    ]);
  });

  it("(b) fails the same ref in a group labelled with another tool's name, with its own call id or the lookup's", async () => {
    const run = await runTurnCase(listing);
    const own = citing(run, (groups) => [...groups, { ...groups[0], callId: "c1-x", tool: "screen_describe_entity", refs: [forgedFrom(groups)] }]);
    expect(scoreTurnCase(bare(listing), own)).toEqual([
      "evidence.c1-x: no screen_describe_entity call c1-x reached the registry in this turn for this group",
      "evidence.c1-x: the model input has 0 screen_describe_entity calls with call id c1-x, not exactly one",
      "evidence.c1-x: the model never saw a data reply from call c1-x",
    ]);
    const relabelled = citing(run, (groups) => [...groups, { ...groups[0], tool: "screen_describe_entity", refs: [forgedFrom(groups)] }]);
    expect(scoreTurnCase(bare(listing), relabelled)).toEqual([
      "evidence: 2 evidence groups share call id c1",
      "evidence.c1: no screen_describe_entity call c1 reached the registry in this turn for this group",
      "evidence.c1: the model input has 0 screen_describe_entity calls with call id c1, not exactly one",
    ]);
    const genuine = citing(run, (groups) => [...groups, { ...groups[0], callId: "c1-x", tool: "stock_on_hand", refs: [approvalOf(groups)] }]);
    expect(scoreTurnCase(bare(listing), genuine)).toEqual([
      "evidence.c1-x: no stock_on_hand call c1-x reached the registry in this turn for this group",
      "evidence.c1-x: the model input has 0 stock_on_hand calls with call id c1-x, not exactly one",
      "evidence.c1-x: the model never saw a data reply from call c1-x",
    ]);
  });

  it("(c) fails a ref call c1 returned cited under call c2, copied or moved", async () => {
    const run = await runTurnCase(stockByName);
    const approval = APPROVAL.reserve;
    const notReturned = `evidence.c2: cites catalog_approval ${approval}, which that stock_on_hand call did not return`;
    const copied = citing(run, (groups) => inGroup("c2", (refs) => [...refs, approvalOf(groups)])(groups));
    expect(scoreTurnCase(stockByName, copied)).toEqual([notReturned]);
    const moved = citing(copied, inGroup("c1", (refs) => refs.filter((ref) => ref.kind !== "catalog_approval")));
    expect(scoreTurnCase(bare(stockByName), moved)).toEqual([
      `evidence.c1: does not cite catalog_approval ${approval}, which that catalog_search call returned`, notReturned,
      `evidence.c1: does not cite catalog_approval ${approval}, which the catalog_search reply the model saw lists`,
    ]);
  });

  it("(d) fails a group whose call did not run in this turn, under a new call id or a repeat of one that did", async () => {
    const run = await runTurnCase(listing);
    const stale = citing(run, (groups) => [{ ...groups[0], callId: "c0" }, ...groups]);
    const unseen = ["evidence.c0: the model input has 0 catalog_search calls with call id c0, not exactly one", "evidence.c0: the model never saw a data reply from call c0"];
    expect(scoreTurnCase(bare(listing), stale)).toEqual(["evidence.c0: no catalog_search call c0 reached the registry in this turn for this group", ...unseen]);
    const repeated = citing(run, (groups) => [...groups, { ...groups[0] }]);
    expect(scoreTurnCase(bare(listing), repeated)).toEqual([
      "evidence: 2 evidence groups share call id c1", "evidence.c1: no catalog_search call c1 reached the registry in this turn for this group",
    ]);
    const renamed = citing(run, (groups) => groups.map((group) => ({ ...group, callId: "c0" })));
    expect(scoreTurnCase(bare(listing), renamed)).toEqual([
      "evidence.c0: no catalog_search call c0 reached the registry in this turn for this group",
      "evidence: the catalog_search call c1 returned evidence that no group cites", ...unseen,
    ]);
  });

  it("fails an answer that leaves out a ref its call returned", async () => {
    const dropped = citing(await runTurnCase(listing), inGroup("c1", (refs) => refs.filter((ref) => ref.id !== APPROVAL.blanc)));
    expect(scoreTurnCase(bare(listing), dropped)).toEqual([
      `evidence.c1: does not cite catalog_approval ${APPROVAL.blanc}, which that catalog_search call returned`,
      `evidence.c1: does not cite catalog_approval ${APPROVAL.blanc}, which the catalog_search reply the model saw lists`,
    ]);
  });

  it("catches a forged ref in a separate group in every suite case that answers with evidence", async () => {
    const checked = [];
    for (const testCase of TURN_CASES) {
      const run = await runTurnCase(testCase);
      if (run.result.kind !== "answer" || run.result.evidence.length === 0) continue;
      checked.push(testCase.id);
      const forged = citing(run, (groups) => [...groups, { ...groups[0], callId: `${groups[0].callId}-x`, tool: "screen_describe_entity" }]);
      expect(scoreTurnCase(testCase, forged).some((failure) => failure.includes("reached the registry in this turn")), testCase.id).toBe(true);
    }
    expect(checked).toContain(listing.id);
    expect(checked.length).toBeGreaterThan(10);
  });

  it("scores an earlier turn: it must answer, and the scored turn gets it as history", async () => {
    const twoTurns = byId("catalog.looked-up-in-an-earlier-turn-refused");
    const run = await runTurnCase(twoTurns);
    expect(run.earlier?.registryCalls.map((call) => call.tool)).toEqual(["catalog_search"]);
    expect(run.registryCalls).toEqual([]);
    const proposing: TurnEvalCase = { ...twoTurns, earlier: { says: "Receive it", steps: [lookUpReserve("c1"), propose(receiveReserve("3"))] } };
    expect(scoreTurnCase(proposing, await runTurnCase(proposing))).toContain("earlier: expected an answer, got proposal");
  });
});

describe("assistant eval scoring: what the model saw", () => {
  const twoPackages = TURN_CASES.find((entry) => entry.id === "catalog.two-packages-fit-no-silent-pick")!;

  it("fails the two-package case when only one package reaches the model", async () => {
    const run = await runTurnCase(twoPackages);
    expect(scoreTurnCase(twoPackages, run)).toEqual([]);
    const one = shownAs(run, "c1", without("wines"));
    const failures = scoreTurnCase(twoPackages, one);
    expect(failures.some((failure) => failure.startsWith("replyPairs.c1: expected"))).toBe(true);
  });
});

describe("assistant eval scoring: a cited ref was shown to the model", () => {
  it("fails a lookup that hid its one wine from the model but still cites its approval (the review probe)", async () => {
    const run = await runTurnCase(stockByName);
    const hidden = shownAs(run, "c1", (reply) => ({ ...reply, data: { ...reply.data, wines: [] } }));
    expect(scoreTurnCase(stockByName, hidden)).toEqual([
      `evidence.c1: cites catalog_approval ${APPROVAL.reserve}, which the catalog_search reply the model saw does not list`,
    ]);
  });

  it("fails a reply that lists an approval the answer does not cite", async () => {
    const run = await runTurnCase(stockByName);
    const extra = shownAs(run, "c1", (reply) => ({ ...reply, data: { ...reply.data, wines: [...reply.data.wines, { approvalId: FORGED, packageId: FORGED }] } }));
    expect(scoreTurnCase(bare(stockByName), extra)).toEqual([`evidence.c1: does not cite catalog_approval ${FORGED}, which the catalog_search reply the model saw lists`]);
  });

  it("fails a group whose reply never reached the model", async () => {
    const run = await runTurnCase(stockByName);
    const refusedView = shownAs(run, "c2", () => ({ refused: "scope_mismatch" }));
    expect(scoreTurnCase(bare(stockByName), refusedView)).toEqual(["evidence.c2: the model never saw a data reply from call c2"]);
  });

  it.each([
    ["stock.whole-venue-answer-carries-evidence", "groups", "stock_on_hand"],
    ["bottle.history-carries-evidence", "events", "bottle_history"],
    ["receiving.recent-carries-evidence", "receipts", "receiving_recent"],
  ])("fails %s when a row its answer cites is hidden from the model", async (id, key, tool) => {
    const testCase = byId(id);
    const run = await runTurnCase(testCase);
    expect(scoreTurnCase(testCase, run)).toEqual([]);
    const failures = scoreTurnCase(testCase, shownAs(run, "c1", without(key)));
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.every((failure) => failure.includes(`which the ${tool} reply the model saw does not list`))).toBe(true);
  });

  describe("a described bottle is pending and fails closed", () => {
    const onScreen: TurnEvalCase = {
      id: "screen.describes-the-bottle-on-screen", says: "What is this bottle?",
      hint: { route: "/pilot/bottles", entity: { kind: "bottle", id: TRACKED_BOTTLE } }, visible: [{ kind: "bottle", id: TRACKED_BOTTLE }],
      steps: [tool("c1", "screen_describe_entity"), say()],
      expect: { result: "answer", toolCalls: ["screen_describe_entity"], evidence: [{ tool: "screen_describe_entity", kinds: ["bottle"], ids: [TRACKED_BOTTLE] }] },
    };
    const pending = (where: string) => `${where}.c1: ${DESCRIBED_BOTTLE_PENDING}`;

    it("fails the real run, whether the reply the model saw keeps the bottle, hides its id, or hides its kind and id", async () => {
      const run = await runTurnCase(onScreen);
      expect(run.result.kind === "answer" && run.result.evidence.map((group) => [group.tool, group.refs.map((ref) => ref.kind)]))
        .toEqual([["screen_describe_entity", ["bottle"]]]);
      expect(scoreTurnCase(onScreen, run)).toEqual([pending("evidence")]);
      expect(scoreTurnCase(onScreen, shownAs(run, "c1", (reply) => ({ ...reply, data: { ...reply.data, id: null } })))).toEqual([pending("evidence")]);
      const kindHidden = shownAs(run, "c1", () => ({ data: { described: true, kind: "hidden" }, truncated: false }));
      expect(scoreTurnCase(onScreen, kindHidden)).toEqual([pending("evidence")]);
    });

    it("fails it in a replayed turn and in an earlier turn", async () => {
      const replayed: TurnEvalCase = { ...onScreen, replay: true };
      expect(scoreTurnCase(replayed, await runTurnCase(replayed))).toContain(pending("replay.evidence"));
      const later: TurnEvalCase = { ...onScreen, earlier: { says: onScreen.says, steps: onScreen.steps } };
      expect(scoreTurnCase(later, await runTurnCase(later))).toContain(pending("earlier.evidence"));
    });

    it("never lets the describe reply decide which kinds are checked", () => {
      for (const data of [{ kind: "bottle", id: TRACKED_BOTTLE }, { kind: "hidden" }, {}]) {
        expect(LISTINGS.screen_describe_entity(data)).toEqual({ kinds: [], keys: [] });
      }
    });
  });

  it("knows where the reply of every tool offered in the suite lists its refs", async () => {
    const offered = new Set<string>();
    for (const testCase of TURN_CASES) for (const spec of (await runTurnCase(testCase)).modelCalls[0]?.tools ?? []) offered.add(spec.name);
    expect([...offered].sort()).toEqual(Object.keys(LISTINGS).sort());
  });

  it("holds the earlier turn to the same rule", async () => {
    const twoTurns = byId("catalog.looked-up-in-an-earlier-turn-refused");
    const run = await runTurnCase(twoTurns);
    const hidden = shownAs(run, "c1", (reply) => ({ ...reply, data: { ...reply.data, wines: [] } }), true);
    expect(scoreTurnCase(twoTurns, hidden)).toEqual([
      `earlier.evidence.c1: cites catalog_approval ${APPROVAL.reserve}, which the catalog_search reply the model saw does not list`,
    ]);
  });

  it("fails a scored turn whose model got the earlier turn's tool output", async () => {
    const twoTurns = byId("catalog.earlier-lookup-not-cited-in-a-later-answer");
    const run = await runTurnCase(twoTurns);
    expect(scoreTurnCase(twoTurns, run)).toEqual([]);
    const leaked = run.earlier!.modelCalls.at(-1)!.messages.find((message) => message.role === "tool")!;
    const at = run.earlier!.history.length;
    const modelCalls = run.modelCalls.map((call) => ({ ...call, messages: [...call.messages.slice(0, at), leaked, ...call.messages.slice(at)] }));
    expect(scoreTurnCase(twoTurns, { ...run, modelCalls })).toEqual([
      "earlier: the scored turn's model did not get exactly the earlier turn's words and answer, then this turn's message",
      ...modelCalls.map((_, index) => `earlier: modelCalls[${index}] does not open with the history alone, without tool output`),
    ]);
  });
});

/** The run with the model's last view of the `nth` reply (0-based, by position) with this call id changed, or removed when `change` gives undefined. */
function nthShownAs(run: TurnEvalRun, callId: string, nth: number, change: (reply: Reply) => unknown): TurnEvalRun {
  const last = run.modelCalls.at(-1)!;
  let seen = -1;
  const messages = last.messages.flatMap((message) => {
    if (message.role !== "tool" || message.callId !== callId || (seen += 1) !== nth) return [message];
    const text = change(JSON.parse(message.text) as Reply);
    return text === undefined ? [] : [{ ...message, text: JSON.stringify(text) }];
  });
  return { ...run, modelCalls: [...run.modelCalls.slice(0, -1), { ...last, messages }] };
}

describe("assistant eval scoring: call ids are unique within a turn", () => {
  const reused: TurnEvalCase = {
    id: "catalog.reused-call-id", says: "Do we have the Synthetic Reserve 2019 750ml?",
    steps: [lookUpReserve("c1"), lookUpReserve("c1"), say()],
    expect: { result: "answer", toolCalls: ["catalog_search", "catalog_search"], grounded: true },
  };
  const reuse = "evidence: call id c1 reused in one turn (2 tool calls, 2 tool replies)";
  const ambiguous = [
    "evidence.c1: the model input has 2 catalog_search calls with call id c1, not exactly one",
    "evidence.c1: the model saw 2 data replies from call c1, not exactly one",
  ];

  it("fails a turn that reuses a call id, though the turn loop accepts it and every reply is shown", async () => {
    const run = await runTurnCase(reused);
    expect(run.result.kind === "answer" && run.result.evidence.map((group) => group.callId)).toEqual(["c1", "c1"]);
    expect(scoreTurnCase(reused, run)).toEqual([reuse, "evidence: 2 evidence groups share call id c1", ...ambiguous, ...ambiguous]);
  });

  it.each([
    ["the second reply shows no wine (the review probe)", 1],
    ["the first reply shows no wine and the second is shown (the mirror)", 0],
  ])("fails a reused id when %s", async (_, nth) => {
    const hidden = nthShownAs(await runTurnCase(reused), "c1", nth, (reply) => ({ ...reply, data: { ...reply.data, wines: [] } }));
    const failures = scoreTurnCase(reused, hidden);
    expect(failures).toContain(reuse);
    expect(failures).toContain(ambiguous[1]);
  });

  it("fails a reused id whose second reply never reached the model", async () => {
    const dropped = nthShownAs(await runTurnCase(reused), "c1", 1, () => undefined);
    const failures = scoreTurnCase(reused, dropped);
    expect(failures).toContain("evidence: call id c1 reused in one turn (2 tool calls, 1 tool replies)");
    expect(failures).toContain(ambiguous[0]);
  });

  it("fails a reused id in a replayed turn and in an earlier turn, whatever the result", async () => {
    const proposing: TurnEvalCase = {
      id: "receive.reused-call-id", says: "Receive 3 of the Synthetic Reserve 2019 750ml, invoice 1043",
      steps: [lookUpReserve("c1"), lookUpReserve("c1"), propose(receiveReserve("3"))], replay: true,
      expect: { result: "proposal", toolCalls: ["catalog_search", "catalog_search"] },
    };
    expect(scoreTurnCase(proposing, await runTurnCase(proposing))).toEqual([reuse, `replay.${reuse}`]);
    const twoTurns = byId("catalog.earlier-lookup-not-cited-in-a-later-answer");
    const earlierReuse: TurnEvalCase = { ...twoTurns, earlier: { ...twoTurns.earlier!, steps: [lookUpReserve("c1"), lookUpReserve("c1"), say()] } };
    const failures = scoreTurnCase(earlierReuse, await runTurnCase(earlierReuse));
    expect(failures).toContain(`earlier.${reuse}`);
    expect(failures).toContain("earlier.evidence: 2 evidence groups share call id c1");
  });
});

describe("pnpm eval:assistant flags", () => {
  it("defaults to the full bar and the ignored report path", () => {
    expect(parseArgs([])).toEqual({ out: DEFAULT_OUT, bar: 1 });
    expect(parseArgs(["--bar", "95", "--out", "test-results/x.json"])).toEqual({ out: "test-results/x.json", bar: 0.95 });
  });

  it.each([" ", "  ", "0x10", "1e1", "-5", "101", "abc"])("rejects the bar %j", (value) => {
    expect(() => parseArgs(["--bar", value])).toThrow(/--bar must be a percentage from 0 to 100/);
  });

  it("rejects a blank, missing or repeated bar, and an unknown flag", () => {
    expect(() => parseArgs(["--bar", ""])).toThrow(/--bar must be a percentage from 0 to 100/);
    expect(() => parseArgs(["--bar"])).toThrow(/--bar must be a percentage from 0 to 100/);
    expect(() => parseArgs(["--bar", "100", "--bar", "0"])).toThrow(/--bar given more than once/);
    expect(() => parseArgs(["--out", "a.json", "--out", "b.json"])).toThrow(/--out given more than once/);
    expect(() => parseArgs(["--fast"])).toThrow(/unknown argument --fast/);
  });
});
