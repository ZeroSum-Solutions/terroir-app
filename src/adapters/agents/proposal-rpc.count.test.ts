import { describe, expect, it, vi } from "vitest";

import { COUNT_PROPOSAL_KIND, ProposalError, countProposalPort } from "@/domains/agents";
import {
  BOTTLE, BUSINESS, DIGEST, OPERATION, PROPOSAL, VENUE, countProposalSummary, countProposalView, proposalView,
} from "@/domains/agents/proposal-view.test-helper";

import { ProposalAdapterError, createAnyProposalDesk, createProposalWriter, mapProposalError } from "./proposal-rpc";

const scope = { businessId: BUSINESS, venueId: VENUE };
const client = (answer: { data: unknown; error: unknown }) => ({ rpc: vi.fn().mockResolvedValue(answer) });
const intent = { kind: COUNT_PROPOSAL_KIND, proposalId: PROPOSAL, operationKey: OPERATION,
  items: [{ kind: "bottle" as const, bottleId: BOTTLE, countedRemainingMl: 400 }] };

describe("count proposals over the RPCs", () => {
  it("proposes a count through pilot_agent_propose with only the operation key and items as payload", async () => {
    const db = client({ data: countProposalView(), error: null });
    const view = await createProposalWriter(db).proposeCount(scope, intent, "count_agent");
    expect(view.items).toHaveLength(2);
    expect(db.rpc).toHaveBeenCalledWith("pilot_agent_propose", { p_business_id: BUSINESS, p_venue_id: VENUE, p_id: PROPOSAL,
      p_kind: "count.commit", p_payload: { operationKey: OPERATION, items: intent.items }, p_proposer: "agent", p_agent_role: "count_agent" });
  });

  it("lists by an explicit kind filter and counts what it skipped", async () => {
    const db = client({ data: [countProposalSummary(), proposalView()], error: null });
    const answer = await createAnyProposalDesk(db).listByKind(scope, [COUNT_PROPOSAL_KIND]);
    expect(answer).toEqual({ proposals: [countProposalSummary()], skipped: 1 });
    expect(db.rpc).toHaveBeenCalledWith("pilot_agent_list_proposals_by_kind", { p_tenant_id: BUSINESS, p_venue_id: VENUE, p_kinds: ["count.commit"] });
  });

  it("treats a malformed row of an asked kind as unreadable, never as a refusal", async () => {
    const db = client({ data: [{ ...countProposalSummary(), cost: 1 }], error: null });
    await expect(createAnyProposalDesk(db).listByKind(scope, [COUNT_PROPOSAL_KIND])).rejects.toBeInstanceOf(ProposalAdapterError);
  });

  it("reads one proposal with its basis, and decides a count or a receipt by kind", async () => {
    const desk = createAnyProposalDesk(client({ data: countProposalView(), error: null }));
    expect((await desk.view(scope, PROPOSAL)).kind).toBe(COUNT_PROPOSAL_KIND);
    expect((await desk.confirm(scope, { proposalId: PROPOSAL, digest: DIGEST })).kind).toBe(COUNT_PROPOSAL_KIND);
    const receiving = createAnyProposalDesk(client({ data: proposalView(), error: null }));
    expect(await receiving.undo(scope, { proposalId: PROPOSAL, digest: DIGEST, undoKey: OPERATION, reason: "Miscount" })).toEqual(proposalView());
  });

  it.each(["AGENT_COUNT_ITEM_UNAVAILABLE", "AGENT_COUNT_UNDO_UNAVAILABLE", "AGENT_COUNT_BASIS_CHANGED", "PHYSICAL_COUNT_DELIVERY_REVERSED"])("keeps the count refusal %s", (message) => {
    expect(mapProposalError({ code: "22023", message })).toBeInstanceOf(ProposalError);
  });

  it("hands the tool an item-unavailable result and rethrows every other refusal", async () => {
    const refused = (message: string) => createProposalWriter(client({ data: null, error: { code: "22023", message } }));
    const request = { proposalId: PROPOSAL, operationKey: OPERATION, items: intent.items };
    expect(await countProposalPort(refused("AGENT_COUNT_ITEM_UNAVAILABLE")).propose(scope, request)).toEqual({ ok: false, reason: "item_unavailable" });
    await expect(countProposalPort(refused("STOCK_PERMISSION_DENIED")).propose(scope, request)).rejects.toBeInstanceOf(ProposalError);
    const ok = await countProposalPort(createProposalWriter(client({ data: countProposalView(), error: null }))).propose(scope, request);
    expect(ok).toEqual({ ok: true, proposal: { proposalId: PROPOSAL, status: "pending", itemCount: 2, undoRestoresWithNewBottles: true } });
  });
});
