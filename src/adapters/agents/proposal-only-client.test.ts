import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClientWithTransport: vi.fn() }));

import { ProposalOnlyTransportError, proposalOnlyFetch } from "./proposal-only-client";

const ORIGIN = "http://127.0.0.1:58321";

describe("proposal-only transport", () => {
  const base = vi.fn(async () => new Response("{}"));
  const guarded = proposalOnlyFetch(ORIGIN, base as unknown as typeof fetch);

  it("passes exactly one request: POST to the propose RPC", async () => {
    await guarded(`${ORIGIN}/rest/v1/rpc/pilot_agent_propose`, { method: "POST", body: "{}" });
    await guarded(new Request(`${ORIGIN}/rest/v1/rpc/pilot_agent_propose`, { method: "POST", body: "{}" }));
    expect(base).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a table read", `${ORIGIN}/rest/v1/agent_proposals?select=*`, "GET"],
    ["a table write", `${ORIGIN}/rest/v1/stock_operations`, "POST"],
    ["the confirm RPC", `${ORIGIN}/rest/v1/rpc/pilot_agent_confirm`, "POST"],
    ["the undo RPC", `${ORIGIN}/rest/v1/rpc/pilot_agent_undo`, "POST"],
    ["the receipt RPC", `${ORIGIN}/rest/v1/rpc/pilot_commit_receipt`, "POST"],
    ["the cost read", `${ORIGIN}/rest/v1/rpc/pilot_agent_read_proposal_cost`, "POST"],
    ["a GET of the propose RPC", `${ORIGIN}/rest/v1/rpc/pilot_agent_propose`, "GET"],
    ["a query on the propose RPC", `${ORIGIN}/rest/v1/rpc/pilot_agent_propose?select=id`, "POST"],
    ["Auth", `${ORIGIN}/auth/v1/user`, "GET"],
    ["a token refresh", `${ORIGIN}/auth/v1/token?grant_type=refresh_token`, "POST"],
    ["Storage", `${ORIGIN}/storage/v1/object/list/x`, "POST"],
    ["another origin", "http://127.0.0.1:9999/rest/v1/rpc/pilot_agent_propose", "POST"],
  ])("refuses %s before it leaves the process", async (_name, url, method) => {
    base.mockClear();
    await expect(guarded(url, { method })).rejects.toBeInstanceOf(ProposalOnlyTransportError);
    expect(base).not.toHaveBeenCalled();
  });

  it("reads the method from a Request object when init has none", async () => {
    base.mockClear();
    await expect(guarded(new Request(`${ORIGIN}/rest/v1/rpc/pilot_agent_propose`))).rejects.toBeInstanceOf(ProposalOnlyTransportError);
    expect(base).not.toHaveBeenCalled();
  });
});
