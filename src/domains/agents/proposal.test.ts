import { describe, expect, it, vi } from "vitest";

import { decisionSchema, proposalViewSchema, rejectionSchema, undoSchema } from "./proposal";
import type { ProposalWriter } from "./ports";
import { proposeReceiving, receivingIntentSchema, RECEIVING_ROLE } from "./receiving-role";
import { APPROVAL, BUSINESS, DIGEST, OPERATION, PACKAGE, PROPOSAL, VENUE, executedResult, proposalView } from "./proposal-view.test-helper";

const scope = { businessId: BUSINESS, venueId: VENUE };

describe("proposal view", () => {
  it("reads the database view, including an executed result", () => {
    expect(proposalViewSchema.parse(proposalView())).toEqual(proposalView());
    const executed = proposalView({ status: "executed", result: executedResult() });
    expect(proposalViewSchema.parse(executed).result?.operation_id).toBe("70000000-0000-0000-0000-000000000001");
  });

  it("refuses a view carrying fields it does not know, such as cost", () => {
    expect(proposalViewSchema.safeParse({ ...proposalView(), cost: { costMinor: "100" } }).success).toBe(false);
    expect(proposalViewSchema.safeParse({ ...proposalView(), summary: { ...proposalView().summary, cost: "1" } }).success).toBe(false);
  });
});

describe("decisions", () => {
  it("pins the reviewed digest", () => {
    expect(decisionSchema.safeParse({ proposalId: PROPOSAL, digest: DIGEST }).success).toBe(true);
    expect(decisionSchema.safeParse({ proposalId: PROPOSAL, digest: "abc" }).success).toBe(false);
    expect(decisionSchema.safeParse({ proposalId: PROPOSAL }).success).toBe(false);
  });

  it("needs a plain reason to reject or undo, and a retained undo key", () => {
    expect(rejectionSchema.safeParse({ proposalId: PROPOSAL, digest: DIGEST, reason: "Wrong delivery" }).success).toBe(true);
    expect(rejectionSchema.safeParse({ proposalId: PROPOSAL, digest: DIGEST, reason: " padded " }).success).toBe(false);
    expect(rejectionSchema.safeParse({ proposalId: PROPOSAL, digest: DIGEST, reason: "line\nbreak" }).success).toBe(false);
    expect(undoSchema.safeParse({ proposalId: PROPOSAL, digest: DIGEST, reason: "Miscount" }).success).toBe(false);
    expect(undoSchema.safeParse({ proposalId: PROPOSAL, digest: DIGEST, reason: "Miscount", undoKey: OPERATION }).success).toBe(true);
  });
});

describe("receiving role", () => {
  const intent = { kind: "receive.commit" as const, proposalId: PROPOSAL, operationKey: OPERATION, approvalId: APPROVAL,
    packageId: PACKAGE, packageCount: "2", sourceRef: "DEL-1" };

  it("turns a receiving intent into exactly one costless proposal", async () => {
    const writer: ProposalWriter = { propose: vi.fn().mockResolvedValue(proposalView()) };
    await proposeReceiving(writer, scope, receivingIntentSchema.parse(intent));
    expect(writer.propose).toHaveBeenCalledTimes(1);
    expect(writer.propose).toHaveBeenCalledWith(scope, { kind: "receive.commit", id: PROPOSAL, agentRole: RECEIVING_ROLE,
      payload: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: "2", sourceRef: "DEL-1", operationKey: OPERATION } });
  });

  it("binds a prepared cost proposal to a draft and revision, never to a cost value", async () => {
    const writer: ProposalWriter = { propose: vi.fn().mockResolvedValue(proposalView({ kind: "receive.commit_prepared_cost" })) };
    const prepared = receivingIntentSchema.parse({ kind: "receive.commit_prepared_cost", proposalId: PROPOSAL, draftId: OPERATION, revision: 3 });
    await proposeReceiving(writer, scope, prepared);
    expect(writer.propose).toHaveBeenCalledWith(scope, { kind: "receive.commit_prepared_cost", id: PROPOSAL,
      agentRole: RECEIVING_ROLE, payload: { draftId: OPERATION, revision: 3 } });
    expect(receivingIntentSchema.safeParse({ kind: "receive.commit_prepared_cost", proposalId: PROPOSAL, draftId: OPERATION,
      revision: 3, cost: { costMinor: "100" } }).success).toBe(false);
  });

  it("refuses counts and references the ledger would refuse", () => {
    for (const bad of [{ packageCount: "0" }, { packageCount: "2.5" }, { packageCount: "3000000000" }, { sourceRef: "" },
      { sourceRef: " x" }, { cost: null }]) {
      expect(receivingIntentSchema.safeParse({ ...intent, ...bad }).success).toBe(false);
    }
  });
});
