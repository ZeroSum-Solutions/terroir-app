import { describe, expect, it, vi } from "vitest";

import { ToolRefusal } from "./contract";
import { COUNT_PROPOSAL_TOOL, countProposalTool, type CountProposalPort } from "./count-proposal";
import { BUSINESS, OBSERVED, VENUE, bottle, context, fakePorts, id, lot, OTHER_VENUE } from "./fixtures.test-helper";
import { createToolRegistry, type AnyAgentTool } from "./registry";

const PROPOSAL = id(700);
const OPERATION = id(701);
const COUNTER = ["can_count", "can_view_catalog"];

function setup(answer: Awaited<ReturnType<CountProposalPort["propose"]>> = {
  ok: true, proposal: { proposalId: PROPOSAL, status: "pending", itemCount: 2, undoRestoresWithNewBottles: true },
}) {
  const { ports, calls } = fakePorts({ stock: { lots: [lot(1, 1, 4)], bottles: [bottle(1, 1, 1, "open", 500), bottle(2, 1, 1, "sealed", 750)], observedAt: OBSERVED } });
  const writer = { propose: vi.fn<CountProposalPort["propose"]>().mockResolvedValue(answer) };
  const identity = vi.fn().mockResolvedValue({ proposalId: PROPOSAL, operationKey: OPERATION });
  const tool = countProposalTool({ stock: ports.stock, writer, identity });
  return { calls, writer, identity, tool };
}

const items = [
  { kind: "bottle" as const, bottleId: id(501), countedRemainingMl: 400 },
  { kind: "sealed" as const, lotId: id(301), locationId: id(401), countedPackages: 3 },
];

describe("count proposal tool", () => {
  it("proposes the counted items it read, under the turn's identity and the context's scope", async () => {
    const { writer, tool } = setup();
    const result = await tool.run(context({ capabilities: COUNTER }), { items });
    expect(writer.propose).toHaveBeenCalledWith({ businessId: BUSINESS, venueId: VENUE }, {
      proposalId: PROPOSAL, operationKey: OPERATION,
      items: [{ kind: "bottle", bottleId: id(501), countedRemainingMl: 400 }, { kind: "sealed", lotId: id(301), custodyLocationId: id(401), countedPackages: 3 }],
    });
    expect(result.data).toEqual({ proposalId: PROPOSAL, status: "pending", itemCount: 2, undoRestoresWithNewBottles: true });
    expect(result.evidence.map((ref) => ref.kind)).toEqual(["bottle", "stock_lot"]);
  });

  it("refuses without can_count, before any read", async () => {
    const { calls, writer, tool } = setup();
    await expect(tool.run(context(), { items })).rejects.toMatchObject({ code: "forbidden" });
    expect(calls).toEqual([]);
    expect(writer.propose).not.toHaveBeenCalled();
  });

  it("refuses an item the stock read did not return, a sealed bottle, and more than a bottle holds", async () => {
    const { writer, tool } = setup();
    const run = (list: unknown) => tool.run(context({ capabilities: COUNTER }), { items: list } as never);
    await expect(run([{ kind: "bottle", bottleId: id(599), countedRemainingMl: 1 }])).rejects.toMatchObject({ code: "invalid_input" });
    await expect(run([{ kind: "bottle", bottleId: id(502), countedRemainingMl: 1 }])).rejects.toMatchObject({ code: "invalid_input" });
    await expect(run([{ kind: "sealed", lotId: id(301), locationId: id(499), countedPackages: 1 }])).rejects.toMatchObject({ code: "invalid_input" });
    await expect(run([{ kind: "bottle", bottleId: id(501), countedRemainingMl: 751 }])).rejects.toMatchObject({ code: "invalid_input" });
    expect(writer.propose).not.toHaveBeenCalled();
  });

  it("never lets the model name the proposal, the operation or the place", async () => {
    const { tool } = setup();
    await expect(tool.run(context({ capabilities: COUNTER }), { items, proposalId: PROPOSAL } as never)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(tool.run(context({ capabilities: COUNTER }), { items, venueId: OTHER_VENUE } as never)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses a stock read that hands back another venue's row", async () => {
    const { ports } = fakePorts({ stock: { lots: [lot(1, 1, 4, undefined, { venueId: OTHER_VENUE })], bottles: [] } });
    const tool = countProposalTool({ stock: ports.stock, writer: { propose: vi.fn() }, identity: vi.fn() });
    await expect(tool.run(context({ capabilities: COUNTER }), { items: [items[1]] })).rejects.toMatchObject({ code: "scope_mismatch" });
  });

  it("says the stock changed when the database finds an item it cannot count", async () => {
    const { tool } = setup({ ok: false, reason: "item_unavailable" });
    const failure = await tool.run(context({ capabilities: COUNTER }), { items }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ToolRefusal);
    expect((failure as ToolRefusal).code).toBe("stock_changed");
  });

  it("is not a read tool, so the read registry refuses it", () => {
    const { tool } = setup();
    expect(tool.name).toBe(COUNT_PROPOSAL_TOOL);
    expect(tool.effect).toBe("propose");
    expect(() => createToolRegistry([tool as unknown as AnyAgentTool])).toThrow(/tool_effect_unsupported/);
  });
});
