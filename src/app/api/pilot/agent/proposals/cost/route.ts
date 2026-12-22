import { createProposalDesk } from "@/adapters/agents/proposal-rpc";
import { agentId } from "@/domains/agents";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { pilotJson } from "@/lib/pilot/scope-context";

/** The cost-gated read: the proposal's creator, holding a private cost grant. */
export async function GET(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ client, scope }) => {
    const parsed = agentId.safeParse(new URL(request.url).searchParams.get("proposalId"));
    if (!parsed.success) return pilotJson("Something in this doesn’t fit. Check the details.", 400);
    return proposalJson({ scope, cost: await createProposalDesk(client).readCost(scope, parsed.data) });
  });
}
