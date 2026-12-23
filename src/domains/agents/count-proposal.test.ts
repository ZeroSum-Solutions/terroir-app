import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  COUNT_PROPOSAL_KIND,
  anyProposalViewSchema,
  countIntentSchema,
  countProposalSummarySchema,
  countProposalViewSchema,
  parseProposalList,
  parseReceivingList,
  proposalFailureMessage,
  proposalListSchema,
} from "./proposal";
import { BOTTLE, LOT, OPERATION, PLACE, PROPOSAL, countProposalSummary, countProposalView, countResult, proposalView } from "./proposal-view.test-helper";

describe("proposal list", () => {
  it("skips a proposal kind it does not know instead of failing the whole list", () => {
    const parsed = proposalListSchema.parse([proposalView(), countProposalSummary(), { kind: "stock.future", id: PROPOSAL }]);
    expect(parsed).toEqual([proposalView()]);
  });

  it("still refuses a malformed receiving proposal", () => {
    expect(proposalListSchema.safeParse([{ ...proposalView(), cost: "1" }]).success).toBe(false);
  });

  it("reports how many proposals it skipped", () => {
    const counts = parseProposalList([proposalView(), countProposalSummary(), { kind: "stock.future" }], [COUNT_PROPOSAL_KIND]);
    expect(counts.proposals).toEqual([countProposalSummary()]);
    expect(counts.skipped).toBe(2);
  });

  it("counts the rows the receiving list skips", () => {
    const parsed = parseReceivingList([proposalView(), countProposalSummary(), { kind: "stock.future", id: PROPOSAL }, null]);
    expect(parsed.proposals).toEqual([proposalView()]);
    expect(parsed.skipped).toBe(3);
    expect(() => parseReceivingList([{ ...proposalView(), cost: "1" }])).toThrow();
  });
});

describe("count proposal view", () => {
  it("reads a summary without basis items and a view with them", () => {
    expect(countProposalSummarySchema.parse(countProposalSummary())).toEqual(countProposalSummary());
    expect(countProposalSummarySchema.safeParse(countProposalView()).success).toBe(false);
    expect(countProposalViewSchema.parse(countProposalView()).items).toHaveLength(2);
  });

  it("reads an executed and undone count result", () => {
    const undone = countProposalView({ status: "executed", undoState: "undone", result: countResult(), undoResult: countResult() });
    expect(countProposalViewSchema.parse(undone).undoResult?.commitOperationKey).toBe(OPERATION);
  });

  it("reads why an undo is blocked, and accepts a view without it", () => {
    expect(countProposalViewSchema.parse({ ...countProposalView(), undoBlock: "delivery_reversed" }).undoBlock).toBe("delivery_reversed");
    expect(countProposalViewSchema.safeParse({ ...countProposalView(), undoBlock: "other" }).success).toBe(false);
    expect(countProposalViewSchema.parse(countProposalView()).undoBlock).toBeUndefined();
  });
  it("says when an undo restores sealed bottles as new rows", () => {
    expect(countProposalViewSchema.parse(countProposalView()).summary.undoRestoresWithNewBottles).toBe(true);
  });

  it("refuses a cost field anywhere", () => {
    expect(countProposalViewSchema.safeParse({ ...countProposalView(), cost: 1 }).success).toBe(false);
    expect(countProposalViewSchema.safeParse({ ...countProposalView(), summary: { ...countProposalView().summary, cost: 1 } }).success).toBe(false);
  });

  it("decides a receiving or count view by kind", () => {
    expect(anyProposalViewSchema.parse(proposalView()).kind).toBe("receive.commit");
    expect(anyProposalViewSchema.parse(countProposalView()).kind).toBe(COUNT_PROPOSAL_KIND);
  });
});

describe("count intent", () => {
  const intent = {
    kind: COUNT_PROPOSAL_KIND, proposalId: PROPOSAL, operationKey: OPERATION,
    items: [{ kind: "bottle", bottleId: BOTTLE, countedRemainingMl: 400 }, { kind: "sealed", lotId: LOT, custodyLocationId: PLACE, countedPackages: 3 }],
  };

  it("accepts one to a hundred distinct items", () => {
    expect(countIntentSchema.safeParse(intent).success).toBe(true);
    expect(countIntentSchema.safeParse({ ...intent, items: [] }).success).toBe(false);
    expect(countIntentSchema.safeParse({ ...intent, items: [intent.items[0], intent.items[0]] }).success).toBe(false);
  });

  it("refuses negative, fractional or oversized counts", () => {
    expect(countIntentSchema.safeParse({ ...intent, items: [{ ...intent.items[0], countedRemainingMl: -1 }] }).success).toBe(false);
    expect(countIntentSchema.safeParse({ ...intent, items: [{ ...intent.items[1], countedPackages: 1.5 }] }).success).toBe(false);
    expect(countIntentSchema.safeParse({ ...intent, items: [{ ...intent.items[1], countedPackages: 1001 }] }).success).toBe(false);
  });

  it("names the count refusals in plain words", () => {
    expect(proposalFailureMessage("AGENT_COUNT_UNDO_UNAVAILABLE")).toMatch(/stock changed after the count/);
    expect(proposalFailureMessage("AGENT_COUNT_ITEM_UNAVAILABLE")).toMatch(/can’t be counted/);
    expect(proposalFailureMessage("PHYSICAL_COUNT_DELIVERY_REVERSED")).toBe("A delivery in this count was taken back or replaced, so nothing can be added to it. Other parts of a larger count may have been recorded; reload before planning again. Check what stock shows now, including a delivery that replaced this one, and receive only bottles that stock doesn’t show.");
    expect(proposalFailureMessage("AGENT_COUNT_NOT_EXECUTED")).toBe("Only a confirmed count can be undone.");
    expect(proposalFailureMessage("AGENT_PROPOSAL_NOT_EXECUTED")).toBe("Only a confirmed delivery can be undone.");
  });
});

describe("migration 0172 on a used stack", () => {
  const up = readFileSync("supabase/migrations/0172_agent_count_proposals.sql", "utf8");
  const down = readFileSync("supabase/migrations/down/0172_agent_count_proposals.down.sql", "utf8");

  it("drops each table constraint it adds first, so it applies again after a down that kept them", () => {
    const added = [...up.matchAll(/add constraint (\w+)/g)].map((m) => ({ name: m[1], at: m.index }));
    expect(added.map((a) => a.name)).toEqual(["agent_proposals_kind_check", "agent_proposals_count_shape_check"]);
    for (const { name, at } of added) {
      const dropped = up.indexOf(`drop constraint if exists ${name};`);
      expect(dropped, name).toBeGreaterThanOrEqual(0);
      expect(dropped, name).toBeLessThan(at);
    }
  });

  it("keeps the count constraints when count rows exist, and says so in a notice", () => {
    const guard = down.slice(down.indexOf("if not exists(select 1 from public.agent_proposals where kind='count.commit')"));
    expect(guard.length).toBeLessThan(down.length);
    expect(guard).toMatch(/^if not exists[\s\S]*?drop constraint agent_proposals_count_shape_check;[\s\S]*?\n else\n  raise notice '[^']*count[^']*';\n end if;/);
  });
});
