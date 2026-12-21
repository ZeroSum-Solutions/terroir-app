import { describe, expect, it } from "vitest";

import { runTurn, type TurnContext, type TurnInput } from "@/domains/agents/conversation";
import type { ProposalWriter } from "@/domains/agents/ports";
import { countProposalViewSchema, type CountIntent, type CountProposalView, type CountProposalWriter } from "@/domains/agents/proposal";
import { countProposalView } from "@/domains/agents/proposal-view.test-helper";
import { COUNT_TOOL_CAPABILITIES, createReadToolRegistry } from "@/domains/agents/tools";
import { bottle, BUSINESS, fakePorts, id, identity, lot, OBSERVED, VENUE, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { createGuidedDemoModel, GUIDED_DEMO_HELP_TEXT } from "./index";

const AT = { businessId: BUSINESS, venueId: VENUE };
const RESERVE = identity(1, { producerName: "Domaine Alpha", wineName: "Reserve Barolo", vintageYear: 2020 });
const BLANC = identity(2, { producerName: "Domaine Beta", wineName: "Reserve Blanc", vintageYear: 2021 });
const RESERVE_LOT = { lotId: id(301), custodyLocationId: id(401) };
const OPEN_BOTTLE_ID = id(501);
const STOCK_SPEC = { name: "stock_on_hand", description: "stock", inputJsonSchema: {} };

function makeContext(overrides: { capabilities?: string[]; entity?: TurnContext["screen"]["entity"] } = {}): TurnContext {
  return {
    version: 1,
    actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: overrides.capabilities ?? [...COUNT_TOOL_CAPABILITIES], grantRevision: "g-1" },
    place: { ...AT, timezone: "UTC" },
    screen: { route: "/pilot/stock", ...(overrides.entity ? { entity: overrides.entity } : {}) },
    conversation: { id: id(90), turn: 1 },
    limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false },
    policyRevision: "p-1",
  };
}

function makeWriter() {
  const countCalls: { scope: { businessId: string; venueId: string }; intent: CountIntent }[] = [];
  const writer: ProposalWriter & CountProposalWriter = {
    async propose() { throw new Error("receive writer not expected"); },
    async proposeCount(scope, intent): Promise<CountProposalView> {
      countCalls.push({ scope, intent: structuredClone(intent) });
      const items = intent.items.map((item) => (item.kind === "bottle"
        ? { kind: "bottle" as const, bottleId: item.bottleId, lotId: RESERVE_LOT.lotId, wineName: RESERVE.wineName, locationLabel: "Rack 1",
          capturedCapacityMl: 750, expectedRemainingMl: 450, countedRemainingMl: item.countedRemainingMl, stateVersion: 1 }
        : { kind: "sealed" as const, lotId: item.lotId, custodyLocationId: item.custodyLocationId, wineName: RESERVE.wineName, locationLabel: "Rack 1",
          expectedPackages: 4, countedPackages: item.countedPackages, postingVersion: 1 }));
      const bottleCount = items.filter((item) => item.kind === "bottle").length;
      return countProposalViewSchema.parse(countProposalView({
        id: intent.proposalId, operationKey: intent.operationKey, businessId: scope.businessId, venueId: scope.venueId, items,
        summary: { itemCount: items.length, bottleCount, sealedCount: items.length - bottleCount, venueName: "Demo Venue", undoRestoresWithNewBottles: false },
      }));
    },
  };
  return { writer, countCalls };
}

function runDemoTurn(message: string, options: {
  stock?: FakeData["stock"]; unseenCount?: number; capabilities?: string[]; entity?: TurnContext["screen"]["entity"]; tools?: TurnInput["tools"];
} = {}) {
  const ports = fakePorts({ stock: options.stock, unseenCount: options.unseenCount });
  const tools = options.tools ?? createReadToolRegistry(ports.ports);
  const { writer, countCalls } = makeWriter();
  const result = runTurn({
    context: makeContext({ capabilities: options.capabilities, entity: options.entity }),
    message, history: [], model: createGuidedDemoModel(), tools, writer,
  });
  return { result, ports, countCalls };
}

describe("createGuidedDemoModel: stock reads", () => {
  it("grounds answers in live stock quantities, scope, coverage, and asOf; changing stock changes the answer", async () => {
    const before = await runDemoTurn("What's in stock?", {
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" })], bottles: [bottle(1, 1, 1, "open", 450, RESERVE, { locationLabel: "Bin A" })] },
    }).result;
    const after = await runDemoTurn("What's in stock?", {
      stock: { lots: [lot(1, 1, 9, RESERVE, { locationLabel: "Bin A" })], bottles: [] },
    }).result;

    expect(before.kind).toBe("answer");
    expect(after.kind).toBe("answer");
    if (before.kind !== "answer" || after.kind !== "answer") return;
    expect(before.grounded).toBe(true);
    expect(before.text).toContain("4 sealed packages");
    expect(before.text).toContain("1 open bottle (450 ml remaining)");
    expect(before.text).toContain("Bin A");
    expect(before.text).toContain("active_places");
    expect(before.text).toContain("coverage: complete");
    expect(before.text).toContain(OBSERVED);

    expect(after.text).toContain("9 sealed packages");
    expect(after.text).not.toContain("4 sealed packages");
    expect(after.text).toContain("0 open bottles");
  });

  it("filters by place query (e.g. 'in bin') and reports uncounted bottles outside visible places", async () => {
    const done = await runDemoTurn("What's in Bin A?", {
      stock: { lots: [lot(1, 1, 3, RESERVE, { locationLabel: "Bin A" }), lot(2, 2, 7, BLANC, { locationLabel: "Rack 2" })] },
      unseenCount: 2,
    }).result;
    expect(done.kind).toBe("answer");
    if (done.kind !== "answer") return;
    expect(done.grounded).toBe(true);
    expect(done.text).toContain("Reserve Barolo");
    expect(done.text).toContain("3 sealed packages");
    expect(done.text).not.toContain("Reserve Blanc");
    expect(done.text).toContain("2 tracked bottles");
    expect(done.text).toContain("lower_bound");
  });

  it("reports partial coverage as lower_bound without inventing exact totals", async () => {
    const model = createGuidedDemoModel();
    const partialPayload = {
      data: {
        asOf: OBSERVED, coverageScope: "active_places",
        groups: [{
          coverage: "partial", packageId: RESERVE.packageId, wineId: RESERVE.wineId, wine: "Domaine Alpha Reserve Barolo 2020, 750 ml",
          locationId: id(401), place: "Bin A", evidenceIds: [`stock_lot:${id(301)}@${id(401)}`],
          sealedPackagesAtLeast: 12, reason: "More records exist than this answer can cite.",
        }],
      },
      truncated: true,
    };
    const step = await model.next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "Show stock" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify(partialPayload) },
      ],
    });
    expect(step.kind).toBe("say");
    if (step.kind !== "say") return;
    expect(step.text).toContain("at least 12 sealed packages");
    expect(step.text).toContain("lower_bound");
    expect(step.text).not.toContain("Totals at active places");
  });

  it("handles empty stock, missing permission, and refused tool output plainly", async () => {
    const empty = await runDemoTurn("What's here?", { stock: { lots: [], bottles: [] } }).result;
    expect(empty.kind).toBe("answer");
    if (empty.kind === "answer") {
      expect(empty.text).toContain("No stock was found at active places");
      expect(empty.text).toContain(OBSERVED);
    }

    const noPerm = await runDemoTurn("What's in stock?", { capabilities: [] }).result;
    expect(noPerm.kind).toBe("answer");
    if (noPerm.kind === "answer") {
      expect(noPerm.grounded).toBe(false);
      expect(noPerm.text).toContain("not assigned to you");
    }

    const refusedStep = await createGuidedDemoModel().next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "What's in stock?" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify({ refused: "forbidden", note: "No access" }) },
      ],
    });
    expect(refusedStep).toEqual({ kind: "say", text: "Stock lookup was refused (forbidden): No access. Nothing was read." });
  });

  it("bounds 100 stock groups under the reply limit and discloses how many groups were omitted", async () => {
    const groups = Array.from({ length: 100 }, (_, i) => ({
      coverage: "complete" as const, packageId: id(1000 + i), wineId: id(2000 + i),
      wine: `Domaine Vineyard Cuvee Number ${i + 1} Grand Reserve 2020, 750 ml`,
      locationId: id(3000 + i), place: `Cellar Rack ${i + 1}`,
      evidenceIds: [`stock_lot:${id(4000 + i)}@${id(3000 + i)}`],
      sealedPackages: 3, openBottles: 1, openRemainingMl: 500,
    }));
    const payload = {
      data: {
        asOf: OBSERVED, coverageScope: "active_places", groups,
        totalsAtActivePlaces: { sealedPackages: 300, openBottles: 100, openRemainingMl: 50000, groups: 100 },
      },
      truncated: false,
    };
    const step = await createGuidedDemoModel().next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "What's in stock?" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify(payload) },
      ],
    });
    expect(step.kind).toBe("say");
    if (step.kind !== "say") return;
    expect(step.text.length).toBeLessThanOrEqual(6500);
    expect(step.text.length).toBeLessThanOrEqual(7500);
    expect(step.text).toContain("75 more groups omitted");
    expect(step.text).toContain("showing 25 of 100");
    expect(step.text).toContain("Coverage: complete for active_places");
  });
});

describe("createGuidedDemoModel: count proposals and help", () => {
  it("calls stock_on_hand first and proposes only the returned sealed lot", async () => {
    const { result, ports, countCalls } = runDemoTurn("I counted 6 bottles of Reserve Barolo", {
      stock: {
        lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" }), lot(2, 2, 2, BLANC, { locationLabel: "Rack 2" })],
        bottles: [bottle(1, 1, 1, "open", 450, RESERVE, { locationLabel: "Bin A" })],
      },
    });
    expect((await result).kind).toBe("proposal");
    expect(ports.calls.some((call) => call.port === "stock")).toBe(true);
    expect(countCalls).toHaveLength(1);
    expect(countCalls[0].intent.items).toEqual([
      { kind: "sealed", lotId: RESERVE_LOT.lotId, custodyLocationId: RESERVE_LOT.custodyLocationId, countedPackages: 6 },
    ]);
  });

  it("supports open bottle ml counts and screen-selected entity disambiguation", async () => {
    const { result, countCalls } = runDemoTurn("I counted 300 ml", {
      stock: {
        lots: [lot(1, 1, 4, RESERVE), lot(2, 2, 2, BLANC)],
        bottles: [bottle(1, 1, 1, "open", 450, RESERVE), bottle(2, 2, 2, "open", 500, BLANC)],
      },
      entity: { kind: "bottle", id: OPEN_BOTTLE_ID },
    });
    expect((await result).kind).toBe("proposal");
    expect(countCalls).toHaveLength(1);
    expect(countCalls[0].intent.items).toEqual([{ kind: "bottle", bottleId: OPEN_BOTTLE_ID, countedRemainingMl: 300 }]);
  });

  it("asks for clarification when ambiguous and proposes once narrowed by place", async () => {
    const ambiguous = runDemoTurn("I counted 5 bottles of Reserve", {
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" }), lot(2, 2, 2, BLANC, { locationLabel: "Rack 2" })] },
    });
    const done = await ambiguous.result;
    expect(done.kind).toBe("answer");
    expect(ambiguous.countCalls).toHaveLength(0);
    if (done.kind === "answer") {
      expect(done.text).toContain("Multiple items match");
      expect(done.text).toContain("Reserve Barolo");
      expect(done.text).toContain("Reserve Blanc");
    }

    const narrowed = runDemoTurn("I counted 5 bottles of Reserve Barolo in Bin A", {
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" }), lot(3, 2, 2, RESERVE, { locationLabel: "Rack 2" })] },
    });
    expect((await narrowed.result).kind).toBe("proposal");
    expect(narrowed.countCalls[0].intent.items).toEqual([
      { kind: "sealed", lotId: RESERVE_LOT.lotId, custodyLocationId: RESERVE_LOT.custodyLocationId, countedPackages: 5 },
    ]);
  });

  it("never proposes when no item matches or when the count quantity is invalid", async () => {
    const missing = runDemoTurn("I counted 4 bottles of Unknown Cuvee", {
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" })] },
    });
    const missingDone = await missing.result;
    expect(missingDone.kind).toBe("answer");
    expect(missing.countCalls).toHaveLength(0);
    if (missingDone.kind === "answer") expect(missingDone.text).toContain("No matching sealed lot");

    const invalid = runDemoTurn("I counted -2 bottles of Reserve Barolo", {
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" })] },
    });
    expect((await invalid.result).kind).toBe("answer");
    expect(invalid.countCalls).toHaveLength(0);
  });

  it("does not propose on a truncated or partial stock read even when only 1 candidate is visible", async () => {
    const model = createGuidedDemoModel();
    const baseGroup = {
      packageId: RESERVE.packageId, wineId: RESERVE.wineId, wine: "Domaine Alpha Reserve Barolo 2020, 750 ml",
      locationId: RESERVE_LOT.custodyLocationId, place: "Bin A",
      evidenceIds: [`stock_lot:${RESERVE_LOT.lotId}@${RESERVE_LOT.custodyLocationId}`],
    };
    const ask = (payload: unknown) => model.next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "I counted 6 bottles of Reserve Barolo" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify(payload) },
      ],
    });
    const truncatedStep = await ask({
      data: { asOf: OBSERVED, coverageScope: "active_places", groups: [{ ...baseGroup, coverage: "complete", sealedPackages: 4, openBottles: 0, openRemainingMl: 0 }] },
      truncated: true,
    });
    expect(truncatedStep.kind).toBe("say");
    if (truncatedStep.kind === "say") {
      expect(truncatedStep.text).toContain("truncated or incomplete");
      expect(truncatedStep.text).toContain("Reserve Barolo");
      expect(truncatedStep.text).toMatch(/specify or narrow/i);
    }
    const partialStep = await ask({
      data: { asOf: OBSERVED, coverageScope: "active_places", groups: [{ ...baseGroup, coverage: "partial", sealedPackagesAtLeast: 4, reason: "More records exist than this answer can cite." }] },
      truncated: false,
    });
    expect(partialStep.kind).toBe("say");
  });

  it("refuses with a say step and never proposes when actor lacks can_count", async () => {
    const { result, countCalls } = runDemoTurn("I counted 4 bottles of Reserve Barolo", {
      capabilities: ["can_view_catalog"],
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" })] },
    });
    const done = await result;
    expect(done.kind).toBe("answer");
    expect(countCalls).toHaveLength(0);
    if (done.kind === "answer") expect(done.text).toContain("Counting is not assigned to you here");
  });

  it("returns the keyless guided demo help message on fallback queries", async () => {
    const { result, countCalls } = runDemoTurn("What can you do?");
    const done = await result;
    expect(done.kind).toBe("answer");
    expect(countCalls).toHaveLength(0);
    if (done.kind === "answer") {
      expect(done.grounded).toBe(false);
      expect(done.text).toBe(GUIDED_DEMO_HELP_TEXT);
    }
  });
});
