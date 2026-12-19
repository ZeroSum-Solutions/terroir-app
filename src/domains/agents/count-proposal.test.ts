import { describe, expect, it } from "vitest";

import {
  COUNT_PROPOSAL_KIND,
  anyProposalViewSchema,
  countIntentSchema,
  countProposalSummarySchema,
  countProposalViewSchema,
  parseProposalList,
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
    expect(proposalFailureMessage("AGENT_COUNT_UNDO_UNAVAILABLE")).toMatch(/counted or moved/);
    expect(proposalFailureMessage("AGENT_COUNT_ITEM_UNAVAILABLE")).toMatch(/cannot be counted/);
  });
});
