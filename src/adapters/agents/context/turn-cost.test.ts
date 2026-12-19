import { describe, expect, it } from "vitest";

import { runTurn, snapshotTurnContext, type TurnResult } from "@/domains/agents/conversation";
import { scriptedModel } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { createReadToolRegistry } from "@/domains/agents/tools";
import { costRow, fakePorts, receiptLine, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";

import { businessGrant, grant, IDS, world, type FakeRow } from "./fake-client.test-helper";
import { contextIn } from "./resolve.test-helper";

/**
 * Cost visibility in a turn, end to end over the real pieces: slice 1's context
 * resolver and builder decide `canSeeCost` from the grants, and slice 2's
 * receiving tool shows or hides costs on that decision inside slice 3's turn.
 * Only the rows (fake client tables, in-memory tool ports) are synthetic.
 */
const here = { businessId: IDS.business, venueId: IDS.venue };
const data: FakeData = {
  receipts: [receiptLine(1, 1, 6, "2026-06-14T09:00:00.000Z", here)],
  costs: [costRow(1, 1, here)],
};
const noProposals = { propose: async () => { throw new Error("this turn only reads"); } };

async function receivingReply(grants: FakeRow[]) {
  const built = await contextIn(world(grants));
  const context = snapshotTurnContext(built);
  if (!context) throw new Error("the built context did not fit the turn");
  const model = scriptedModel([
    { kind: "tool", callId: "c1", name: "receiving_recent", input: {} },
    { kind: "say", text: "Here is what the records show." },
  ]);
  const result: TurnResult = await runTurn({
    context, message: "What came in?", history: [], model, tools: createReadToolRegistry(fakePorts(data).ports), writer: noProposals,
  });
  expect(result.kind).toBe("answer");
  const reply = model.seen.at(-1)!.find((message) => message.role === "tool")!;
  return { built, text: reply.text, data: (JSON.parse(reply.text) as { data: { costCoverage?: string; receipts: { costs?: unknown[] }[] } }).data };
}

const COST_FIELDS = /amountMinor|costCoverage|sourceRef|INV-1/;

describe("receipt costs in a turn follow the grant the context speaks for", () => {
  it("hides costs for a venue grant without view_cost", async () => {
    const { built, text } = await receivingReply([grant({ can_receive: true })]);
    expect(built.limits.canSeeCost).toBe(false);
    expect(text).not.toMatch(COST_FIELDS);
  });

  it("shows costs for a venue grant with view_cost", async () => {
    const { built, data: shown } = await receivingReply([grant({ can_receive: true, view_cost: true })]);
    expect(built.actor.capabilities).toContain("view_cost");
    expect(built.limits.canSeeCost).toBe(true);
    expect(shown.costCoverage).toBe("complete");
    expect(shown.receipts[0].costs).toEqual([expect.objectContaining({ amountMinor: "12345", currency: "EUR" })]);
  });

  it("hides costs when the venue grant withholds them, even under a business grant that allows them", async () => {
    const { built, text } = await receivingReply([
      grant({ can_receive: true }),
      businessGrant({ role_label: "owner", can_receive: true, view_cost: true }),
    ]);
    expect(built.actor.capabilities).not.toContain("view_cost");
    expect(built.limits.canSeeCost).toBe(false);
    expect(text).not.toMatch(COST_FIELDS);
  });

  it("shows costs through a business grant with view_cost when there is no venue grant", async () => {
    const { built, data: shown } = await receivingReply([businessGrant({ role_label: "owner", can_receive: true, view_cost: true })]);
    expect(built.limits.canSeeCost).toBe(true);
    expect(shown.costCoverage).toBe("complete");
  });
});
