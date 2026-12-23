import { describe, expect, it } from "vitest";

import { runTurn, type TurnContext, type TurnInput } from "@/domains/agents/conversation";
import type { ProposalWriter } from "@/domains/agents/ports";
import { countProposalViewSchema, type CountIntent, type CountProposalView, type CountProposalWriter } from "@/domains/agents/proposal";
import { countProposalView, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { COUNT_TOOL_CAPABILITIES, createReadToolRegistry, type ToolPorts } from "@/domains/agents/tools";
import { bottle, BUSINESS, catalogEntry, fakePorts, id, identity, lot, OBSERVED, VENUE, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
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
    actor: { userId: id(10), memberId: id(11), role: "staff", capabilities: overrides.capabilities ?? [...COUNT_TOOL_CAPABILITIES, "can_receive"], grantRevision: "g-1" },
    place: { ...AT, timezone: "UTC" }, screen: { route: "/pilot/stock", ...(overrides.entity ? { entity: overrides.entity } : {}) },
    conversation: { id: id(90), turn: 1 }, limits: { maxToolCalls: 4, maxRows: 50, canSeeCost: false }, policyRevision: "p-1",
  };
}

function makeWriter() {
  const countCalls: { scope: { businessId: string; venueId: string }; intent: CountIntent }[] = [];
  const receiveCalls: { scope: { businessId: string; venueId: string }; request: Parameters<ProposalWriter["propose"]>[1] }[] = [];
  const writer: ProposalWriter & CountProposalWriter = {
    async propose(scope, request) {
      receiveCalls.push({ scope, request: structuredClone(request) });
      return proposalView({ id: request.id, businessId: scope.businessId, venueId: scope.venueId });
    },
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
  return { writer, countCalls, receiveCalls };
}

function runDemoTurn(message: string, options: {
  stock?: FakeData["stock"]; catalog?: FakeData["catalog"]; unseenCount?: number; capabilities?: string[];
  entity?: TurnContext["screen"]["entity"]; tools?: TurnInput["tools"]; variance?: ToolPorts["variance"];
} = {}) {
  const ports = fakePorts({ stock: options.stock, catalog: options.catalog, unseenCount: options.unseenCount });
  if (options.variance) ports.ports.variance = options.variance;
  const tools = options.tools ?? createReadToolRegistry(ports.ports);
  const { writer, countCalls, receiveCalls } = makeWriter();
  const result = runTurn({
    context: makeContext({ capabilities: options.capabilities, entity: options.entity }),
    message, history: [], model: createGuidedDemoModel(), tools, writer,
  });
  return { result, ports, countCalls, receiveCalls };
}

describe("createGuidedDemoModel: stock reads", () => {
  it("grounds answers in live stock, in plain words by place; changing stock changes the answer", async () => {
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
    expect(before.text).toContain("4 sealed and 1 open, with 450 ml left in it.");
    expect(before.text).toMatch(/\nBin A\n- .*Reserve Barolo.*: 4 sealed, 1 open \(450 ml left\)$/);
    for (const code of ["active_places", "coverage", OBSERVED]) expect(before.text).not.toContain(code);
    expect(after.text).toContain(": 9 sealed");
    expect(after.text).not.toContain("4 sealed");
  });

  it("adds up one wine kept in two places, and never adds up a partial read", async () => {
    const stock = { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" }), lot(2, 2, 7, RESERVE, { locationLabel: "Rack 2" }), lot(3, 1, 9, BLANC, { locationLabel: "Bin A" })], bottles: [] };
    const one = await runDemoTurn("How many bottles of Barolo are left?", { stock }).result;
    if (one.kind !== "answer") throw new Error(one.kind);
    expect(one.text.split("\n")[0]).toBe("11 sealed in all.");
    const place = (at: number, label: string) => ({ packageId: RESERVE.packageId, wineId: RESERVE.wineId, wine: "Domaine Alpha Reserve Barolo 2020, 750 ml",
      locationId: id(at), place: label, evidenceIds: [`stock_lot:${id(301)}@${id(at)}`] });
    const whole = (at: number, label: string) => ({ ...place(at, label), coverage: "complete", sealedPackages: 4, openBottles: 0, openRemainingMl: 0 });
    const step = (truncated: boolean, partial: boolean) => createGuidedDemoModel().next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "How many bottles of Barolo are left?" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify({ truncated, data: { asOf: OBSERVED, coverageScope: "active_places", groups: [whole(401, "Bin A"),
          partial ? { ...place(402, "Rack 2"), coverage: "partial", sealedPackagesAtLeast: 7, reason: "More records exist than this answer can cite." } : whole(402, "Rack 2")] } }) },
      ],
    });
    for (const [truncated, partial] of [[true, false], [false, true]] as const) {
      const said = await step(truncated, partial);
      expect(said.kind === "say" && said.text).toContain("Bin A");
      expect(said.kind === "say" && said.text).not.toContain("in all");
    }
  });

  it("lists only open bottles when asked which are open, and ends the turn when an answer can't be read", async () => {
    const open = await runDemoTurn("Which bottles are open?", {
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" }), lot(2, 2, 7, BLANC, { locationLabel: "Rack 2" })], bottles: [bottle(1, 1, 1, "open", 450, RESERVE, { locationLabel: "Bin A" })] },
    }).result;
    if (open.kind !== "answer") throw new Error(open.kind);
    expect(open.text).toContain("Reserve Barolo"); expect(open.text).toContain("1 open (450 ml left)");
    expect(open.text).not.toContain("sealed"); expect(open.text).not.toContain("Reserve Blanc");
    const none = await runDemoTurn("Which bottles are open?", { stock: { lots: [lot(1, 1, 4, RESERVE)], bottles: [] } }).result;
    expect(none.kind === "answer" && none.text).toContain("No bottles are open here.");
    const unreadable = await createGuidedDemoModel().next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "What's in stock?" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify({ data: { surprise: true } }) },
      ],
    });
    expect(unreadable).toEqual({ kind: "say", text: "Stock couldn’t be read just now, so there’s nothing to show. Ask again in a moment." });
  });

  it("filters by place query, reports uncounted bottles, and handles partial coverage as lower_bound", async () => {
    const done = await runDemoTurn("What's in Bin A?", {
      stock: { lots: [lot(1, 1, 3, RESERVE, { locationLabel: "Bin A" }), lot(2, 2, 7, BLANC, { locationLabel: "Rack 2" })] },
      unseenCount: 2,
    }).result;
    expect(done.kind).toBe("answer");
    if (done.kind === "answer") {
      expect(done.text).toContain("Reserve Barolo");
      expect(done.text).not.toContain("Reserve Blanc");
      expect(done.text).toContain("2 more bottles are at places that aren’t covered here.");
    }
    const step = await createGuidedDemoModel().next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "Show stock" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify({
          data: { asOf: OBSERVED, coverageScope: "active_places", groups: [{
            coverage: "partial", packageId: RESERVE.packageId, wineId: RESERVE.wineId, wine: "Domaine Alpha Reserve Barolo 2020, 750 ml",
            locationId: id(401), place: "Bin A", evidenceIds: [`stock_lot:${id(301)}@${id(401)}`],
            sealedPackagesAtLeast: 12, reason: "More records exist than this answer can cite.",
          }] }, truncated: true,
        }) },
      ],
    });
    expect(step.kind).toBe("say");
    if (step.kind === "say") {
      expect(step.text).toContain("at least 12 sealed");
      expect(step.text).toContain("This isn’t everything");
    }
  });

  it("handles empty stock, missing permission, refused tool output, and bounds 100 stock groups", async () => {
    const empty = await runDemoTurn("What's here?", { stock: { lots: [], bottles: [] } }).result;
    expect(empty.kind === "answer" && empty.text.includes("There’s no stock on record here.")).toBe(true);
    const noPerm = await runDemoTurn("What's in stock?", { capabilities: [] }).result;
    expect(noPerm.kind === "answer" && !noPerm.grounded && noPerm.text.includes("not assigned to you")).toBe(true);

    const refusedStep = await createGuidedDemoModel().next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "What's in stock?" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify({ refused: "forbidden", note: "No access" }) },
      ],
    });
    expect(refusedStep).toEqual({ kind: "say", text: "Your account can’t look up stock here. Ask the restaurant’s owner if you need it." });
    for (const code of ["cost_hidden", "scope_mismatch", "invalid_context"]) {
      expect(await createGuidedDemoModel().next({
        context: makeContext(), tools: [STOCK_SPEC],
        messages: [
          { role: "user", text: "What's in stock?" },
          { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
          { role: "tool", callId: "guided-stock-1", text: JSON.stringify({ refused: code }) },
        ],
      }), code).toEqual({ kind: "say", text: "Looking up stock could not be completed for you here. Ask the restaurant’s owner if you need it." });
    }

    const groups = Array.from({ length: 100 }, (_, i) => ({
      coverage: "complete" as const, packageId: id(1000 + i), wineId: id(2000 + i),
      wine: `Domaine Vineyard Cuvee Number ${i + 1} Grand Reserve 2020, 750 ml`,
      locationId: id(3000 + i), place: `Cellar Rack ${i + 1}`, evidenceIds: [`stock_lot:${id(4000 + i)}@${id(3000 + i)}`],
      sealedPackages: 3, openBottles: 1, openRemainingMl: 500,
    }));
    const bounded = await createGuidedDemoModel().next({
      context: makeContext(), tools: [STOCK_SPEC],
      messages: [
        { role: "user", text: "What's in stock?" },
        { role: "assistant", callId: "guided-stock-1", text: JSON.stringify({ tool: "stock_on_hand", input: {} }) },
        { role: "tool", callId: "guided-stock-1", text: JSON.stringify({ data: { asOf: OBSERVED, coverageScope: "active_places", groups }, truncated: false }) },
      ],
    });
    expect(bounded.kind === "say" && bounded.text.length <= 6500 && bounded.text.includes("75 more lines aren’t shown.")).toBe(true);
  });
});

describe("createGuidedDemoModel: count proposals, variance, receiving, and help", () => {
  it("proposes exact counts for sealed lots and open bottles, clarifies ambiguity, and refuses truncated/missing/unauthorized counts", async () => {
    const sealed = runDemoTurn("I counted 6 bottles of Reserve Barolo", {
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" }), lot(2, 2, 2, BLANC, { locationLabel: "Rack 2" })] },
    });
    expect((await sealed.result).kind).toBe("proposal");
    expect(sealed.countCalls[0].intent.items).toEqual([
      { kind: "sealed", lotId: RESERVE_LOT.lotId, custodyLocationId: RESERVE_LOT.custodyLocationId, countedPackages: 6 },
    ]);

    const openBottle = runDemoTurn("I counted 300 ml", {
      stock: {
        lots: [lot(1, 1, 4, RESERVE), lot(2, 2, 2, BLANC)],
        bottles: [bottle(1, 1, 1, "open", 450, RESERVE), bottle(2, 2, 2, "open", 500, BLANC)],
      },
      entity: { kind: "bottle", id: OPEN_BOTTLE_ID },
    });
    expect((await openBottle.result).kind).toBe("proposal");
    expect(openBottle.countCalls[0].intent.items).toEqual([{ kind: "bottle", bottleId: OPEN_BOTTLE_ID, countedRemainingMl: 300 }]);

    const ambiguous = runDemoTurn("I counted 5 bottles of Reserve", {
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" }), lot(2, 2, 2, BLANC, { locationLabel: "Rack 2" })] },
    });
    const ambDone = await ambiguous.result;
    expect(ambDone.kind === "answer" && ambDone.text.includes("More than one matches. Which one did you count?")).toBe(true);
    expect(ambiguous.countCalls).toHaveLength(0);

    const noPerm = runDemoTurn("I counted 4 bottles of Reserve Barolo", {
      capabilities: ["can_view_catalog"],
      stock: { lots: [lot(1, 1, 4, RESERVE, { locationLabel: "Bin A" })] },
    });
    const noPermDone = await noPerm.result;
    expect(noPermDone.kind === "answer" && noPermDone.text.includes("Counting is not assigned to you here")).toBe(true);
    expect(noPerm.countCalls).toHaveLength(0);
  });

  it("routes variance questions through explain_variance and grounds the explanation", async () => {
    const variancePort: ToolPorts["variance"] = {
      async readVariance(scope) {
        return {
          businessId: scope.businessId, venueId: scope.venueId, status: "available", posIncluded: true,
          openingAt: "2026-06-15T08:00:00.000Z", cutoff: OBSERVED, observedAt: OBSERVED, unmappedCount: 0,
          packages: [{
            status: "available", businessId: scope.businessId, venueId: scope.venueId,
            packageId: RESERVE.packageId, wineId: RESERVE.wineId,
            label: "Domaine Alpha · Reserve Barolo · 2020 · 750 ml", vintageYear: 2020, packageVolumeMl: 750,
            openingMl: 6000, expectedMl: 5250, countedMl: 3000, varianceMl: -2250, attributedMl: -1500, unexplainedMl: -750,
            linkedCount: 1,
            candidates: [{ kind: "unmatched_pour", label: "Unlinked pour", attributedMl: -1500, evidenceIds: [id(701)] }],
            citations: [{ id: id(701), kind: "event", label: "Unlinked pour", occurredAt: OBSERVED, detail: "1500 ml" }],
          }],
        };
      },
    };
    const done = await runDemoTurn("Why are we short 3 bottles tonight?", {
      capabilities: ["can_view_catalog", "can_reconcile_pos"], variance: variancePort,
    }).result;
    expect(done.kind).toBe("answer");
    if (done.kind !== "answer") return;
    expect(done.grounded).toBe(true);
    expect(done.reads?.[0]?.tool).toBe("explain_variance");
    expect(done.text).toContain("2,250 ml short. Expected 5,250 ml, counted 3,000 ml.");
    expect(done.text).toContain("May be a pour with no matching sale: 1,500 ml.");
    expect(done.text).not.toContain(id(701));
  });

  it("routes receiving through catalog_search -> receive.commit, clarifies ambiguity, and refuses without can_receive", async () => {
    const baroloEntry = catalogEntry(1, { ...RESERVE, approvalId: id(801), packageKind: "bottle" });
    const blancEntry = catalogEntry(2, { ...BLANC, approvalId: id(802), packageKind: "bottle" });
    const ok = runDemoTurn("Receive 6 bottles of Reserve Barolo", { catalog: [baroloEntry, blancEntry] });
    expect((await ok.result).kind).toBe("proposal");
    expect(ok.ports.calls.some((call) => call.port === "catalogList")).toBe(true);
    expect(ok.receiveCalls[0].request).toMatchObject({
      kind: "receive.commit", agentRole: "receiving",
      payload: { approvalId: id(801), packageId: RESERVE.packageId, packageCount: "6" },
    });

    const ambiguous = runDemoTurn("Receive 6 bottles of Reserve", { catalog: [baroloEntry, blancEntry] });
    const ambDone = await ambiguous.result;
    expect(ambDone.kind === "answer" && ambDone.text.includes("More than one wine matches")).toBe(true);
    expect(ambiguous.receiveCalls).toHaveLength(0);

    const noPerm = runDemoTurn("Receive 6 bottles of Reserve Barolo", { capabilities: ["can_view_catalog"], catalog: [baroloEntry] });
    const noPermDone = await noPerm.result;
    expect(noPermDone.kind === "answer" && noPermDone.text.includes("Receiving is not assigned to you here")).toBe(true);
    expect(noPerm.receiveCalls).toHaveLength(0);
  });

  it("preserves Pomerol without PO-prefix mangling and clarifies on a sole partial catalog match", async () => {
    const pomerol = identity(3, { producerName: "Chateau Gazin", wineName: "Pomerol", vintageYear: 2019 });
    const pomerolEntry = catalogEntry(3, { ...pomerol, approvalId: id(803), packageKind: "bottle" });
    const ok = runDemoTurn("Received 6 bottles of Pomerol", { catalog: [pomerolEntry] });
    expect((await ok.result).kind).toBe("proposal");
    expect(ok.receiveCalls[0].request).toMatchObject({ kind: "receive.commit", payload: { approvalId: id(803), packageId: pomerol.packageId, packageCount: "6", sourceRef: "Ask Terroir" } });
    const partial = runDemoTurn("Received 6 bottles of Pomerol Reserve", { catalog: [pomerolEntry] });
    const partialDone = await partial.result;
    expect(partialDone.kind === "answer" && partialDone.text.includes("only partly matches")).toBe(true);
    expect(partial.receiveCalls).toHaveLength(0);
  });

  it("returns the keyless guided demo help message on fallback queries", async () => {
    const done = await runDemoTurn("What can you do?").result;
    expect(done.kind === "answer" && !done.grounded && done.text === GUIDED_DEMO_HELP_TEXT).toBe(true);
  });
});
