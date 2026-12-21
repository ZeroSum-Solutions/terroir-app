import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, DIGEST, PROPOSAL, VENUE, countProposalView, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { decideProposal, forgetConversation, loadProposalDetail, reloadConversation, sendAgentTurn } from "./assistant-api";

const SCOPE = { businessId: BUSINESS, venueId: VENUE };
const CONV = "c0000000-0000-0000-0000-000000000001";
const START_KEY = "d0000000-0000-0000-0000-000000000001";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("assistant-api error classification and endpoints", () => {
  it("classifies 401, 403, 409, and 503 accurately", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: "Sign in required." }, 401))
      .mockResolvedValueOnce(jsonResponse({ message: "Not allowed here." }, 403))
      .mockResolvedValueOnce(jsonResponse({ message: "Reload the conversation." }, 409))
      .mockResolvedValueOnce(jsonResponse({ message: "Service down." }, 503));

    const base = { scope: SCOPE, message: "Stock?", turn: 1, startKey: START_KEY, screen: { route: "/pilot/today" } };
    expect((await sendAgentTurn(base)).kind).toBe("signed-out");
    expect((await sendAgentTurn(base)).kind).toBe("denied");
    expect((await sendAgentTurn(base)).kind).toBe("conflict");
    expect((await sendAgentTurn(base)).kind).toBe("unavailable");
  });

  it("handles reject and reload/forget happy paths", async () => {
    const rejected = proposalView({ status: "rejected" });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ scope: SCOPE, proposal: rejected }))
      .mockResolvedValueOnce(jsonResponse({ scope: SCOPE, conversation: { id: CONV, lastTurn: 0 }, turns: [] }))
      .mockResolvedValueOnce(jsonResponse({ scope: SCOPE, conversation: { id: CONV }, forgotten: true }));

    const decision = await decideProposal({ scope: SCOPE, proposalId: PROPOSAL, digest: DIGEST, action: "reject" });
    expect(decision.kind).toBe("ok");
    if (decision.kind === "ok") expect(decision.data.proposal.status).toBe("rejected");
    const rejectBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(rejectBody.reason).toBe("Rejected from Ask Terroir");

    const reloaded = await reloadConversation({ scope: SCOPE, conversationId: CONV });
    expect(reloaded.kind).toBe("ok");

    const forgotten = await forgetConversation({ scope: SCOPE, conversationId: CONV });
    expect(forgotten.kind).toBe("ok");
  });

  it("loads full proposal details by proposalId, businessId, and venueId", async () => {
    const fullCount = countProposalView();
    fetchMock.mockResolvedValueOnce(jsonResponse({ scope: SCOPE, proposal: fullCount }));

    const loaded = await loadProposalDetail({ scope: SCOPE, proposalId: PROPOSAL });
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/pilot/agent/proposals?proposalId=${PROPOSAL}&businessId=${BUSINESS}&venueId=${VENUE}`,
    );
    expect(loaded.kind).toBe("ok");
    if (loaded.kind === "ok" && loaded.data.proposal.kind === "count.commit") {
      expect(loaded.data.proposal.items).toHaveLength(2);
    }
  });
});
