import { describe, expect, it } from "vitest";

import type { ProposalWriter } from "../ports";
import {
  ProposalError, countProposalViewSchema, type CountIntent, type CountProposalView, type CountProposalWriter,
} from "../proposal";
import { countProposalView, proposalView } from "../proposal-view.test-helper";
import { createReadToolRegistry } from "../tools";
import { COUNT_TOOL_CAPABILITIES } from "../tools/count-proposal";
import { bottle, fakePorts, id, identity, lot } from "../tools/fixtures.test-helper";
import { deriveTurnIdentity } from "./ids";
import type { ModelToolSpec, TurnContext, TurnInput, TurnTools } from "./ports";
import { turnResultMessage } from "./messages";
import { COUNT_BASIS_TOOLS, countProposalText } from "./propose-count-step";
import { runTurn } from "./run-turn";
import { BUSINESS, CONVERSATION, MEMBER, OTHER_BUSINESS, OTHER_VENUE, scriptedModel, toolsRunning, USER, VENUE } from "./turn-fakes.test-helper";

/**
 * An exact count proposed from a chat turn (0172) holds the receive path's
 * guarantees: identity and scope from the context, every capability the count
 * needs, only items a read returned in this turn, a reply built from the
 * stored view, and one proposal per turn. The read tools are the real
 * registry over synthetic stock; the writer is a fake that records each call.
 */
const at = { businessId: BUSINESS, venueId: VENUE };
const RESERVE = identity(1, { wineName: "Synthetic Reserve" });
const BLANC = identity(2, { wineName: "Synthetic Blanc" });
const OPEN_BOTTLE = id(501);
const RESERVE_LOT = { lotId: id(301), custodyLocationId: id(401) };
const BLANC_LOT = { lotId: id(302), custodyLocationId: id(402) };
const COUNTER = [...COUNT_TOOL_CAPABILITIES];
const COUNT_NOT_LOOKED_UP = { kind: "refused", reason: "intent_ids_not_looked_up", proposalKind: "count.commit" };

function context(capabilities: string[] = COUNTER): TurnContext {
  return {
    version: 1,
    actor: { userId: USER, memberId: MEMBER, role: "staff", capabilities, grantRevision: "g-1" },
    place: { ...at, timezone: "UTC" },
    screen: { route: "/pilot/stock" },
    conversation: { id: CONVERSATION, turn: 1 },
    limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false },
    policyRevision: "p-1",
  };
}

const stockTools = (): TurnTools => createReadToolRegistry(fakePorts({ stock: {
  lots: [lot(1, 1, 4, RESERVE, at), lot(2, 2, 2, BLANC, at)],
  bottles: [bottle(1, 1, 1, "open", 450, RESERVE, at)],
} }).ports);

const STOCK_SPEC: ModelToolSpec = { name: "stock_on_hand", description: "Synthetic stock read.", inputJsonSchema: { type: "object" } };

/** A stock read of the reserve only: it cites the open bottle and the reserve lot at rack 1, never the blanc lot. */
const readReserve = { kind: "tool", callId: "c1", name: "stock_on_hand", input: { packageId: RESERVE.packageId } };
const readAll = { kind: "tool", callId: "c1", name: "stock_on_hand", input: {} };
const bottleItem = (ml = 300) => ({ kind: "bottle", bottleId: OPEN_BOTTLE, countedRemainingMl: ml });
const sealedItem = (lotRef = RESERVE_LOT, packages = 3) => ({ kind: "sealed", ...lotRef, countedPackages: packages });
const count = (items: unknown[], extra: Record<string, unknown> = {}) => ({ kind: "propose", intent: { kind: "count.commit", items, ...extra } });

type Call = { scope: { businessId: string; venueId: string }; intent: CountIntent; role: string };
type ViewPatch = (view: CountProposalView) => CountProposalView;

/** The stored view a count writer returns: the basis is the intent's items; `patch` changes what was stored. */
function storedView(scope: Call["scope"], intent: CountIntent): CountProposalView {
  const items = intent.items.map((item) => (item.kind === "bottle"
    ? { kind: "bottle", bottleId: item.bottleId, lotId: RESERVE_LOT.lotId, wineName: "Synthetic Reserve", locationLabel: "Rack 1",
      capturedCapacityMl: 750, expectedRemainingMl: 450, countedRemainingMl: item.countedRemainingMl, stateVersion: 1 }
    : { kind: "sealed", lotId: item.lotId, custodyLocationId: item.custodyLocationId, wineName: "Synthetic Reserve", locationLabel: "Rack 1",
      expectedPackages: 4, countedPackages: item.countedPackages, postingVersion: 1 }));
  const bottles = items.filter((item) => item.kind === "bottle").length;
  return countProposalViewSchema.parse(countProposalView({
    id: intent.proposalId, operationKey: intent.operationKey, businessId: scope.businessId, venueId: scope.venueId, items,
    summary: { itemCount: items.length, bottleCount: bottles, sealedCount: items.length - bottles, venueName: "Synthetic Venue",
      undoRestoresWithNewBottles: false },
  }));
}

function countWriter(options: { patch?: ViewPatch; error?: Error; raw?: (call: Call) => unknown } = {}) {
  const calls: Call[] = [];
  const receives: unknown[] = [];
  const writer: ProposalWriter & CountProposalWriter = {
    async propose(_scope, draft) { receives.push(draft); throw new Error("the receive writer is not part of a count"); },
    async proposeCount(scope, intent, role) {
      const call = { scope: { ...scope }, intent: structuredClone(intent), role };
      calls.push(call);
      if (options.error) throw options.error;
      if (options.raw) return options.raw(call) as CountProposalView;
      const view = storedView(scope, intent);
      return options.patch ? options.patch(view) : view;
    },
  };
  return { writer, calls, receives };
}

function turn(script: unknown[], options: { capabilities?: string[]; tools?: TurnTools; writer?: TurnInput["writer"]; message?: string } = {}) {
  const fake = countWriter();
  const model = scriptedModel(script);
  const result = runTurn({ context: context(options.capabilities), message: options.message ?? "Count the reserve", history: [], model,
    tools: options.tools ?? stockTools(), writer: options.writer ?? fake.writer });
  return { result, model, ...fake };
}

describe("a chat turn proposes an exact count", () => {
  it("accepts a count of items the stock read returned, with the turn's own identity and place", async () => {
    const { result, calls, receives } = turn([readReserve, count([bottleItem(300), sealedItem(RESERVE_LOT, 3)])]);
    const done = await result;
    const identity = await deriveTurnIdentity(context());
    expect(done).toMatchObject({ kind: "proposal", proposal: { kind: "count.commit", id: identity.proposalId, status: "pending" } });
    expect(calls).toHaveLength(1);
    expect(receives).toHaveLength(0);
    expect(calls[0]).toMatchObject({ scope: at, role: "count_agent",
      intent: { proposalId: identity.proposalId, operationKey: identity.operationKey, items: [bottleItem(300), sealedItem(RESERVE_LOT, 3)] } });
  });

  it("keeps receiving and counting apart: any other kind is still invalid", async () => {
    for (const kind of ["count.begin", "count", "receive.count", "COUNT.COMMIT"]) {
      const { result, calls } = turn([readReserve, { kind: "propose", intent: { kind, items: [bottleItem()] } }]);
      expect(await result, kind).toEqual({ kind: "refused", reason: "intent_invalid" });
      expect(calls, kind).toHaveLength(0);
    }
  });

  it("takes the quantity from the model only within the schema: no negative, fractional or oversized count", async () => {
    for (const item of [bottleItem(-1), bottleItem(12.5), sealedItem(RESERVE_LOT, -2), sealedItem(RESERVE_LOT, 1.5), sealedItem(RESERVE_LOT, 1001)]) {
      const { result, calls } = turn([readReserve, count([item])]);
      expect(await result, JSON.stringify(item)).toEqual({ kind: "refused", reason: "intent_invalid", proposalKind: "count.commit" });
      expect(calls).toHaveLength(0);
    }
    const twice = turn([readReserve, count([bottleItem(100), bottleItem(200)])]);
    expect(await twice.result).toEqual({ kind: "refused", reason: "intent_invalid", proposalKind: "count.commit" });
  });
});

describe("count identity and scope come only from the context", () => {
  it.each(["proposalId", "operationKey"])("refuses a count that names its own %s", async (key) => {
    const { result, calls } = turn([readReserve, count([bottleItem()], { [key]: id(777) })]);
    expect(await result).toEqual({ kind: "refused", reason: "intent_identity_supplied" });
    expect(calls).toHaveLength(0);
  });

  it.each([["businessId", OTHER_BUSINESS], ["venueId", OTHER_VENUE], ["venueId", 7]])("refuses a count pointed at another %s", async (key, value) => {
    const { result, calls } = turn([readReserve, count([bottleItem()], { [key]: value })]);
    expect(await result).toEqual({ kind: "refused", reason: "scope_mismatch" });
    expect(calls).toHaveLength(0);
  });

  it("accepts the context's own place in any case, and still writes the canonical scope", async () => {
    const { result, calls } = turn([readReserve, count([bottleItem()], { businessId: BUSINESS.toUpperCase(), venueId: VENUE.toUpperCase() })]);
    expect((await result).kind).toBe("proposal");
    expect(calls[0].scope).toEqual(at);
  });
});

describe("count capability", () => {
  it.each([
    ["no grant", [], ["can_count", "can_view_catalog"], "Counting and looking up wines are not assigned to you here, so no count was prepared."],
    ["catalog only", ["can_view_catalog", "can_receive"], ["can_count"], "Counting is not assigned to you here, so no count was prepared."],
    ["count without the catalog", ["can_count"], ["can_view_catalog"], "Looking up wines is not assigned to you here, so no count was prepared."],
  ])("refuses a count with %s, before the writer, naming the missing permission", async (_label, capabilities, missing, sentence) => {
    const { result, calls } = turn([readReserve, count([bottleItem()])], { capabilities });
    const done = await result;
    expect(done).toEqual({ kind: "refused", reason: "capability_missing", proposalKind: "count.commit", missingCapabilities: missing });
    expect(turnResultMessage(done)).toBe(sentence);
    expect(turnResultMessage(done)).not.toMatch(/receiv/i);
    expect(calls).toHaveLength(0);
  });
});

describe("count ids must come from a read in this turn", () => {
  it("refuses a real lot the read did not return, and a read lot paired with another place", async () => {
    for (const lotRef of [BLANC_LOT, { lotId: RESERVE_LOT.lotId, custodyLocationId: BLANC_LOT.custodyLocationId }]) {
      const { result, calls } = turn([readReserve, count([sealedItem(lotRef)])]);
      expect(await result).toEqual(COUNT_NOT_LOOKED_UP);
      expect(calls).toHaveLength(0);
    }
    const all = turn([readAll, count([sealedItem(BLANC_LOT)])]);
    expect((await all.result).kind).toBe("proposal");
  });

  it("refuses every item when one of them was not read", async () => {
    const { result, calls } = turn([readReserve, count([bottleItem(), sealedItem(BLANC_LOT)])]);
    expect(await result).toEqual(COUNT_NOT_LOOKED_UP);
    expect(calls).toHaveLength(0);
  });

  it("refuses ids from the person's words when no tool returned them", async () => {
    const { result, calls } = turn([count([bottleItem()])], { message: `Count bottle ${OPEN_BOTTLE}, it has 300 ml left` });
    expect(await result).toEqual(COUNT_NOT_LOOKED_UP);
    expect(calls).toHaveLength(0);
  });

  it("refuses an id a tool only echoed from its own input, and accepts one it returned", async () => {
    const echo = toolsRunning((_context, _name, input) => ({
      data: { evidenceIds: [`bottle:${(input as { bottleId: string }).bottleId}`, `stock_lot:${RESERVE_LOT.lotId}@${RESERVE_LOT.custodyLocationId}`] },
      evidence: [], truncated: false,
    }), () => [STOCK_SPEC]);
    const look = { kind: "tool", callId: "c1", name: "stock_on_hand", input: { bottleId: OPEN_BOTTLE } };
    const echoed = turn([look, count([bottleItem()])], { tools: echo });
    expect(await echoed.result).toEqual(COUNT_NOT_LOOKED_UP);
    const returned = turn([look, count([sealedItem()])], { tools: echo });
    expect((await returned.result).kind).toBe("proposal");
  });

  it("reads ids only from a cited list: an id in free text is not a returned item", async () => {
    const chatty = toolsRunning(() => ({ data: { note: `bottle:${OPEN_BOTTLE}`, bottleId: OPEN_BOTTLE }, evidence: [], truncated: false }));
    const { result, calls } = turn([{ kind: "tool", callId: "c1", name: "catalog.find", input: {} }, count([bottleItem()])], { tools: chatty });
    expect(await result).toEqual(COUNT_NOT_LOOKED_UP);
    expect(calls).toHaveLength(0);
  });

  it("takes count items only from the stock read: the same ids from any other tool are refused", async () => {
    expect(COUNT_BASIS_TOOLS).toEqual(["stock_on_hand"]);
    const registered = stockTools().list(context()).map((spec) => spec.name);
    for (const name of COUNT_BASIS_TOOLS) expect(registered).toContain(name);
    const cites = { data: { evidenceIds: [`bottle:${OPEN_BOTTLE}`, `stock_lot:${RESERVE_LOT.lotId}@${RESERVE_LOT.custodyLocationId}`] }, evidence: [],
      truncated: false };
    const specs = ["bottle_history", "describe_entity", "catalog.find"].map((name) => ({ ...STOCK_SPEC, name }));
    for (const name of specs.map((spec) => spec.name)) {
      const other = turn([{ kind: "tool", callId: "c1", name, input: {} }, count([bottleItem(), sealedItem()])],
        { tools: toolsRunning(() => cites, () => specs) });
      expect(await other.result, name).toEqual(COUNT_NOT_LOOKED_UP);
      expect(other.calls, name).toHaveLength(0);
    }
    const stock = turn([{ kind: "tool", callId: "c1", name: "stock_on_hand", input: {} }, count([bottleItem(), sealedItem()])],
      { tools: toolsRunning(() => cites, () => [STOCK_SPEC]) });
    expect((await stock.result).kind).toBe("proposal");
  });

  it("does not let count ids stand in for a receiving pair", async () => {
    const { result } = turn([readReserve, { kind: "propose", intent: { kind: "receive.commit", approvalId: id(601), packageId: RESERVE.packageId,
      packageCount: "2", sourceRef: "DEL-2" } }], { capabilities: ["can_receive", "can_view_catalog"] });
    expect(await result).toEqual({ kind: "refused", reason: "intent_ids_not_looked_up" });
  });
});

describe("the count reply comes from the stored view", () => {
  it("states what was stored, not what was asked", async () => {
    const stored = countWriter({ patch: (view) => ({ ...view, summary: { ...view.summary, itemCount: 3, bottleCount: 1, sealedCount: 2 } }) });
    const { result } = turn([readReserve, count([bottleItem()])], { writer: stored.writer });
    const done = await result;
    if (done.kind !== "proposal" || done.proposal.kind !== "count.commit") throw new Error(`expected a count proposal, got ${done.kind}`);
    expect(done.text).toBe(countProposalText(done.proposal));
    expect(done.text).toBe("Here’s a count of 1 open bottle and sealed stock (2 entries) to check. Nothing in stock changes until you confirm it.");
  });

  it.each([
    [{ status: "executed" }, "This message already led to a count of 1 open bottle, and it was confirmed."],
    [{ status: "executed", undoState: "undone" }, "This message already led to a count of 1 open bottle. It was confirmed and then undone, so that count was reversed."],
    [{ status: "stale" }, "This message already led to a count of 1 open bottle. Stock or counts changed before it was confirmed, so it wasn’t saved."],
    [{ status: "rejected" }, "This message already led to a count of 1 open bottle. It was rejected, so stock didn’t change."],
    [{ status: "failed" }, "This message already led to a count of 1 open bottle. It couldn’t be saved, so stock didn’t change."],
  ] as const)("says a replayed proposal's stored state %j", async (state, text) => {
    const stored = countWriter({ patch: (view) => ({ ...view, ...state }) });
    const { result } = turn([readReserve, count([bottleItem()])], { writer: stored.writer });
    expect(await result).toMatchObject({ kind: "proposal", text });
  });
});

describe("one count per turn, and writer outcomes", () => {
  it("ends the turn at the first proposal", async () => {
    const { result, calls, model } = turn([readReserve, count([bottleItem()]), count([sealedItem()])]);
    expect((await result).kind).toBe("proposal");
    expect(calls).toHaveLength(1);
    expect(model.seen).toHaveLength(2);
  });

  it("maps a proposal refusal to refused and any other error to failed", async () => {
    const refusing = countWriter({ error: new ProposalError("AGENT_COUNT_ITEM_UNAVAILABLE") });
    expect(await turn([readReserve, count([bottleItem()])], { writer: refusing.writer }).result)
      .toEqual({ kind: "refused", reason: "AGENT_COUNT_ITEM_UNAVAILABLE", proposalKind: "count.commit" });
    const broken = countWriter({ error: new Error("network") });
    expect(await turn([readReserve, count([bottleItem()])], { writer: broken.writer }).result)
      .toEqual({ kind: "failed", reason: "proposal_unavailable" });
  });

  it.each([
    ["another id", (view: CountProposalView) => ({ ...view, id: id(778) })],
    ["another business", (view: CountProposalView) => ({ ...view, businessId: OTHER_BUSINESS })],
    ["another venue", (view: CountProposalView) => ({ ...view, venueId: OTHER_VENUE })],
    ["no venue", (view: CountProposalView) => ({ ...view, venueId: null })],
  ])("fails when the stored view names %s", async (_label, patch) => {
    const stored = countWriter({ patch });
    expect(await turn([readReserve, count([bottleItem()])], { writer: stored.writer }).result).toEqual({ kind: "failed", reason: "proposal_unavailable" });
  });

  it("fails when the writer answers a count with a receiving view", async () => {
    const stored = countWriter({ raw: (call) => proposalView({ id: call.intent.proposalId, businessId: BUSINESS, venueId: VENUE }) });
    expect(await turn([readReserve, count([bottleItem()])], { writer: stored.writer }).result).toEqual({ kind: "failed", reason: "proposal_unavailable" });
  });

  it("fails closed, writing nothing, when the writer has no count half", async () => {
    const receives: unknown[] = [];
    const receiveOnly: ProposalWriter = { async propose(_scope, draft) { receives.push(draft); throw new Error("not a count"); } };
    expect(await turn([readReserve, count([bottleItem()])], { writer: receiveOnly }).result).toEqual({ kind: "failed", reason: "proposal_unavailable" });
    expect(receives).toHaveLength(0);
  });
});
