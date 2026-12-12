import { describe, expect, it, vi } from "vitest";

import { ProposalError } from "@/domains/agents";
import { BUSINESS, DIGEST, OPERATION, PROPOSAL, VENUE, proposalView } from "@/domains/agents/proposal-view.test-helper";

import { ProposalAdapterError, createProposalDesk, createProposalWriter, mapProposalError } from "./proposal-rpc";

const scope = { businessId: BUSINESS, venueId: VENUE };
const client = (answer: { data: unknown; error: unknown }) => ({ rpc: vi.fn().mockResolvedValue(answer) });

describe("mapProposalError", () => {
  it("keeps refusals the RPCs raise as their code", () => {
    const error = mapProposalError({ code: "22023", message: "AGENT_PROPOSAL_DIGEST_MISMATCH" });
    expect(error).toBeInstanceOf(ProposalError);
    expect((error as ProposalError).code).toBe("AGENT_PROPOSAL_DIGEST_MISMATCH");
  });

  it.each(["40001", "40P01", "55P03"])("treats retryable %s as a fault, never a refusal", (code) => {
    expect(mapProposalError({ code, message: "could not serialize access" })).toBeInstanceOf(ProposalAdapterError);
  });

  it.each(["STOCK_RECEIPT_UNAVAILABLE", "STOCK_LOCATION_UNAVAILABLE", "STOCK_ACCOUNT_UNAVAILABLE"])("keeps the writer's permanent refusal %s", (message) => {
    expect(mapProposalError({ code: "22023", message })).toBeInstanceOf(ProposalError);
  });

  it("treats an unknown message as a fault", () => {
    expect(mapProposalError({ code: "23505", message: "duplicate key value violates unique constraint" })).toBeInstanceOf(ProposalAdapterError);
  });
});

describe("writer and desk", () => {
  it("proposes as an agent with the role's name", async () => {
    const db = client({ data: proposalView(), error: null });
    await createProposalWriter(db).propose(scope, { kind: "receive.commit_prepared_cost", id: PROPOSAL, agentRole: "receiving",
      payload: { draftId: OPERATION, revision: 2 } });
    expect(db.rpc).toHaveBeenCalledWith("pilot_agent_propose", { p_business_id: BUSINESS, p_venue_id: VENUE, p_id: PROPOSAL,
      p_kind: "receive.commit_prepared_cost", p_payload: { draftId: OPERATION, revision: 2 }, p_proposer: "agent", p_agent_role: "receiving" });
  });

  it("sends the reviewed digest with each decision", async () => {
    const db = client({ data: proposalView(), error: null });
    const desk = createProposalDesk(db);
    await desk.confirm(scope, { proposalId: PROPOSAL, digest: DIGEST });
    await desk.reject(scope, { proposalId: PROPOSAL, digest: DIGEST, reason: "No" });
    await desk.undo(scope, { proposalId: PROPOSAL, digest: DIGEST, reason: "Miscount", undoKey: OPERATION });
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(["pilot_agent_confirm", "pilot_agent_reject", "pilot_agent_undo"]);
    expect(db.rpc.mock.calls[2][1]).toEqual({ p_business_id: BUSINESS, p_venue_id: VENUE, p_id: PROPOSAL, p_digest: DIGEST,
      p_undo_key: OPERATION, p_reason: "Miscount" });
  });

  it("refuses an answer it cannot read, and a list carrying cost", async () => {
    await expect(createProposalDesk(client({ data: { id: PROPOSAL }, error: null })).confirm(scope, { proposalId: PROPOSAL, digest: DIGEST }))
      .rejects.toBeInstanceOf(ProposalAdapterError);
    await expect(createProposalDesk(client({ data: [{ ...proposalView(), cost: {} }], error: null })).list(scope))
      .rejects.toBeInstanceOf(ProposalAdapterError);
  });

  it("turns a thrown transport into a fault", async () => {
    const db = { rpc: vi.fn().mockRejectedValue(new Error("proposal_only_transport_refused")) };
    await expect(createProposalDesk(db).list(scope)).rejects.toBeInstanceOf(ProposalAdapterError);
  });
});
